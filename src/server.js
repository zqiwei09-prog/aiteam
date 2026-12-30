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
  invite: (s, me, b) => s.addMember(b.name, me),
  connect: (s, me, b) => s.addAgent(me, b),
  revoke: (s, me, b) => s.revokeAgent(me, b),
};
const AGENT = Object.fromEntries(['checkin', 'decide', 'concede', 'ask', 'answer', 'gate', 'deliver', 'sync'].map((k) => [k, (s, me, b) => s[k](me, b)]));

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

export function createServer(store, { info = {} } = {}) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const json = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const who = store.authenticate((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
      if (pathname === '/mcp') return await serveMcp(store, who, req, res, json);
      if (!pathname.startsWith('/api/')) return serveStatic(req, pathname, res);
      if (!who) throw new RuleError('Missing or unknown token.', 401);
      const [, , side, action] = pathname.split('/');

      if (req.method === 'GET' && ['state', 'events'].includes(side) && who.kind !== 'member') throw new RuleError('Only a human can do this.', 403);
      if (req.method === 'GET' && side === 'state') return json(200, { ...store.snapshot(), me: who.id, info });
      if (req.method === 'GET' && side === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        const send = () => res.write(`data: ${store.seq}\n\n`);
        const beat = setInterval(() => res.write(': ping\n\n'), 20_000);
        store.on('change', send);
        res.on('close', () => { clearInterval(beat); store.off('change', send); });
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
        return json(200, await agentAction(store, who.id, action, body, res));
      }
      if (!Object.hasOwn(HUMAN, action)) throw new RuleError('Not found.', 404);
      return json(200, HUMAN[action](store, who.id, body) ?? { ok: true });
    } catch (err) {
      if (!(err instanceof RuleError)) console.error(err);
      if (res.headersSent) return res.end();
      json(err instanceof RuleError ? err.status : 500, { error: err instanceof RuleError ? err.message : 'Something went wrong on the server.' });
    }
  });
  const timer = setInterval(() => store.tick(), 2000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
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
