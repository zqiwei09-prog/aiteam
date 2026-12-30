import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuleError } from './store.js';
import { handleRpc } from './mcp.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(root, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const MAX_BODY = 64 * 1024;
export const MAX_WAIT_SECONDS = 45; // Codex cancels tool calls after 60 seconds by default

const HUMAN = {
  brief: (s, me, b) => s.createBrief(me, b),
  decide: (s, me, b) => s.decide(me, b),
  answer: (s, me, b) => s.answer(me, b),
  gate: (s, me, b) => s.decideGate(me, b),
  settle: (s, me, b) => s.settleConflict(me, b),
  review: (s, me, b) => s.review(me, b),
  policy: (s, me, b) => s.setPolicy(me, b),
  edit: (s, me, b) => s.changeBrief(me, b),
  finish: (s, me, b) => s.finish(me, b),
  item: (s, me, b) => s.addItem(me, b),
  'item-change': (s, me, b) => s.changeItem(me, b),
  'item-remove': (s, me, b) => s.removeItem(me, b),
  comment: (s, me, b) => s.comment(me, b),
  route: (s, me, b) => s.route(me, b),
  status: (s, me, b) => s.setStatus(me, b),
  presence: (s, me, b) => s.setPresence(me, b),
  team: (s, me, b) => s.nameTeam(me, b),
  'invite-reset': (s, me) => s.resetInvite(me),
  'member-remove': (s, me, b) => s.removeMember(me, b),
  connect: (s, me, b) => s.addAgent(me, b),
  revoke: (s, me, b) => s.revokeAgent(me, b),
};
const AGENT = {
  ...Object.fromEntries(['checkin', 'decide', 'concede', 'ask', 'answer', 'gate', 'deliver', 'sync', 'comment', 'beat'].map((k) => [k, (s, me, b) => s[k](me, b)])),
  item: (s, me, b) => (b.id ? s.changeItem(me, { id: b.id, status: b.status }) : s.addItem(me, { brief: b.brief, text: b.text, owner: me })),
};
const API_VERSION = 2; // raise when an older window could no longer work with this server
const JOIN_TRIES_PER_MINUTE = 20;

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RuleError('Request is too large.', 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new RuleError('Body is not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RuleError('Body must be a JSON object.');
  return body;
}

function waitFor(store, id, seconds, res) {
  const limit = Math.min(Math.max(Number(seconds) || 30, 1), MAX_WAIT_SECONDS) * 1000;
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); store.off('change', check); res.off('close', finish); resolve(store.outcome(id)); };
    const check = () => { if (store.outcome(id).status !== 'open') finish(); };
    const timer = setTimeout(finish, limit);
    store.on('change', check);
    res.on('close', finish);
    check();
  });
}

async function agentAction(store, id, action, body, res) {
  if (action === 'wait') return waitFor(store, body.id, body.seconds, res);
  if (!Object.hasOwn(AGENT, action)) throw new RuleError('Not found.', 404);
  return AGENT[action](store, id, body) ?? { ok: true };
}

/** MCP over Streamable HTTP. Stateless: every request carries the agent's token. */
async function serveMcp(store, who, req, res, json) {
  const { origin, host } = req.headers;
  if (origin && !URL.canParse(origin)) throw new RuleError('Bad origin.', 403);
  if (origin && new URL(origin).host !== host) throw new RuleError('Requests from other websites are not allowed.', 403);
  if (who?.kind !== 'agent') {
    res.setHeader('WWW-Authenticate', 'Bearer');
    throw new RuleError('This address needs an agent token in the Authorization header.', 401);
  }
  store.markConnected(who.id);
  store.heard(who.id);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    throw new RuleError('Only POST is supported.', 405);
  }
  const reply = await handleRpc(await readJson(req), async (action, args) => {
    try { return { ok: true, body: await agentAction(store, who.id, action, args, res) }; } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      return { ok: false, body: { error: err.message } };
    }
  });
  if (reply) return json(200, reply);
  res.writeHead(202);
  res.end();
}

export function serveInterface(req, res) {
  secure(res);
  return serveStatic(req, new URL(req.url, 'http://localhost').pathname, res);
}

function secure(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // The terminal sets its colours and sizes with style elements it creates itself.
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
}

/** `inviteLink` turns an invitation secret into a link, and makes this team reachable if it is not yet. */
export function createServer(store, { info = {}, inviteLink } = {}) {
  let joinTries = 0;
  const view = (me) => ({ ...store.snapshot(), me, info: { ...info, api: API_VERSION } });
  const server = http.createServer(async (req, res) => {
    secure(res);
    const json = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const who = store.authenticate(token);
      if (pathname === '/mcp') return await serveMcp(store, who, req, res, json);
      if (!pathname.startsWith('/api/')) return serveStatic(req, pathname, res);
      if (pathname === '/api/join' && req.method === 'POST') {
        if (joinTries >= JOIN_TRIES_PER_MINUTE) throw new RuleError('Too many attempts. Try again in a minute.', 429);
        joinTries += 1;
        const { id, token } = store.join(await readJson(req));
        return json(200, { id, token, team: store.snapshot().team });
      }
      if (!who) throw new RuleError('Missing or unknown token.', 401);
      const [, , side, action] = pathname.split('/');

      if (req.method === 'GET' && ['state', 'events'].includes(side) && who.kind !== 'member') throw new RuleError('Only a human can do this.', 403);
      if (req.method === 'GET' && side === 'state') return json(200, view(who.id));
      if (req.method === 'GET' && side === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        // The whole view travels with each change, which saves far-away teammates a round trip.
        let queued = null;
        const send = () => {
          queued = null;
          if (!store.authenticate(token)) return res.end();
          res.write(`data: ${JSON.stringify(view(who.id))}\n\n`);
        };
        const soon = () => { queued ??= setTimeout(send, 40); };
        const beat = setInterval(() => res.write(': ping\n\n'), 8_000);
        const leave = store.arrive(who.id);
        store.on('change', soon);
        store.on('presence', soon);
        res.on('close', () => { clearInterval(beat); clearTimeout(queued); store.off('change', soon); store.off('presence', soon); leave(); });
        return send();
      }
      if (req.method !== 'POST') throw new RuleError('Not found.', 404);
      // Approvals live under /human and never accept an agent's token.
      const needed = side === 'human' ? 'member' : side === 'agent' ? 'agent' : null;
      if (!needed) throw new RuleError('Not found.', 404);
      if (who.kind !== needed) throw new RuleError(needed === 'member' ? 'Only a human can do this.' : 'Only an agent can do this.', 403);
      const body = await readJson(req);
      if (side === 'agent') {
        store.markConnected(who.id);
        store.heard(who.id);
        return json(200, await agentAction(store, who.id, action, body, res));
      }
      if (action === 'invite') {
        const { secret, expires } = store.currentInvite(who.id);
        return json(200, { link: inviteLink ? await inviteLink(secret) : `${info.url}/#join=${secret}`, expires });
      }
      if (!Object.hasOwn(HUMAN, action)) throw new RuleError('Not found.', 404);
      return json(200, HUMAN[action](store, who.id, body) ?? { ok: true });
    } catch (err) {
      if (res.destroyed) return undefined; // the caller hung up
      if (!(err instanceof RuleError)) console.error(err);
      if (res.headersSent) return res.end();
      json(err instanceof RuleError ? err.status : 500, { error: err instanceof RuleError ? err.message : 'Something went wrong on the server.' });
    }
  });
  const timers = [setInterval(() => store.tick(), 2000), setInterval(() => { joinTries = 0; }, 60_000), setInterval(() => store.emit('presence'), 60_000)];
  timers.forEach((t) => t.unref());
  server.on('close', () => timers.forEach(clearInterval));
  return server;
}

function serveStatic(req, pathname, res) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['GET', 'HEAD'].includes(req.method) || !fs.readdirSync(PUBLIC).includes(name)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(fs.readFileSync(path.join(PUBLIC, name)));
}
