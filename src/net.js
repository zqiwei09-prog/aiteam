// Connects teams with iroh, always encrypted from end to end: straight from computer to computer when possible, first of
// all inside one network, and otherwise through a public relay, which cannot read the traffic.
import { createHash } from 'node:crypto';
import { Duplex } from 'node:stream';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { proxyFromEnv, relaysThrough } from './proxy.js';
import { serveInterface } from './server.js';

const PROTOCOL = new TextEncoder().encode('aiteam/1');
const CHUNK = 64 * 1024;
const CONNECT_MS = 55_000;
// Reaching a far-away relay can take over 3 seconds. iroh drops what it could not send by then and waits
// longer each time before it sends again, so one attempt alone can stall. A fresh one gets through at once.
const RETRY_MS = 3_000;
const TRIES_PER_ENDPOINT = 5; // now and then an endpoint never reaches any relay; a new one usually does
const PROXY_AFTER_MS = 2_500; // the straight way is better, so it gets a head start
const RESTART_MS = 13_000; // the same for a host. Doubles each time, so a slow network still gets its chance
const PATIENCE_MS = 10_000; // how long a request waits for a broken connection to come back
const LEARN_MS = 8_000; // by then both computers know all their addresses
export const NO_ANSWER = 'The computer that hosts this team did not answer. Ask your teammate to open AIteam, then try again.';
export const NO_WAY = 'This network does not let AIteam through to your team. Use the same Wi-Fi as the teammate who invited you, or another network such as your phone’s hotspot, then try again.';

const within = (promise, ms, message) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
};

// ---- invitation links ------------------------------------------------------

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const isLocal = (address) => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(address); return Boolean(m) && m.slice(1, 5).every((n) => n < 256) && m[5] > 0 && m[5] < 65536 && PRIVATE.test(address); };

/**
 * A link holds the host's public key (32 bytes) and the invitation secret (16 bytes). After a dot follows where to find
 * the host first: its addresses inside its own network and its relay. Versions before 0.6.2 ignore that part.
 */
export function remoteLink(nodeId, secret, { relay, addresses = [] } = {}) {
  const link = `aiteam://join/${Buffer.concat([Buffer.from(nodeId, 'hex'), Buffer.from(secret, 'hex')]).toString('base64url')}`;
  const near = addresses.filter(isLocal).slice(0, 4);
  if (!relay && !near.length) return link;
  const spots = near.map((a) => { const [ip, port] = a.split(':'); return Buffer.from([...ip.split('.').map(Number), port >> 8, port & 255]); });
  return `${link}.${Buffer.concat([Buffer.from([near.length]), ...spots, Buffer.from(relay ? new URL(relay).host : '')]).toString('base64url')}`;
}
/** Only what an invitation may say: addresses inside a private network, and the name of a relay. */
function readHint(code) {
  const b = Buffer.from(code, 'base64url'), count = b[0], from = 1 + count * 6;
  if (!b.length || count > 4 || b.length < from) return null;
  const addresses = Array.from({ length: count }, (_, n) => { const a = b.subarray(1 + n * 6, 7 + n * 6); return `${[...a.subarray(0, 4)].join('.')}:${a.readUInt16BE(4)}`; }).filter(isLocal);
  const host = b.subarray(from).toString();
  return { addresses, ...(/^[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/i.test(host) && { relay: `https://${host}/` }) };
}

/** Reads an invitation: an aiteam:// link, its bare code, or an http(s) link to a server. Finds it inside a longer message too. */
export function parseInvite(input) {
  const words = String(input ?? '').trim();
  const [, code, more] = /(?:aiteam:\/\/join\/|^)([A-Za-z0-9_-]{64})(?:\.([A-Za-z0-9_-]{2,}))?(?![A-Za-z0-9_-])/.exec(words) ?? [];
  if (code) {
    const bytes = Buffer.from(code, 'base64url');
    const hint = more && readHint(more);
    return { node: bytes.subarray(0, 32).toString('hex'), secret: bytes.subarray(32).toString('hex'), ...(hint && { hint }) };
  }
  const link = /https?:\/\/[^\s]+/.exec(words)?.[0];
  if (!link || !URL.canParse(link)) return null;
  const url = new URL(link);
  const secret = new URLSearchParams(url.hash.slice(1)).get('join');
  if (url.username || url.password || !/^[0-9a-f]{32}$/.test(secret ?? '')) return null;
  return { url: url.origin, secret };
}

/** Every link in a message. The one for another computer has a link for each team. */
export function parseInvites(input) {
  const found = String(input ?? '').match(/aiteam:\/\/join\/[A-Za-z0-9_.-]+|https?:\/\/[^\s]+/g) ?? [];
  const all = (found.length ? found : [input]).map(parseInvite).filter(Boolean);
  return all.filter((x, n) => all.findIndex((y) => y.secret === x.secret) === n);
}

// ---- encrypted connections -------------------------------------------------

async function library() {
  try { return (await import('@number0/iroh')).default; } catch { throw new Error('Remote connections are not available on this computer.'); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The ways out of this network: the straight one, and one through the proxy if there is one. */
async function waysOut(iroh, proxy, relay) {
  const relays = [...new Set([...iroh.RelayMode.defaultMode().relayMap().urls(), ...(relay ? [relay] : [])])];
  const plain = { relays, name: (url) => url, real: (url) => url, open: (o) => iroh.Endpoint.bind(o), close() {} };
  if (!proxy) return [plain];
  const via = await relaysThrough(proxy, relays);
  return [plain, { proxied: true, relays, name: (url) => via.urls.get(url), real: (url) => relays.find((r) => via.urls.get(r) === url) ?? null, open: (o) => iroh.Endpoint.bind(o, iroh.RelayMode.customFromUrls([...via.urls.values()])), close: via.close }];
}
const reaches = (end) => { try { return end.homeRelayStatus().some((r) => r.isConnected); } catch { return false; } };

/** Makes one encrypted stream look like a normal network socket, so Node's HTTP code can use it. */
class Socket extends Duplex {
  constructor({ send, recv }) {
    super({ allowHalfOpen: true });
    this.send = send;
    this.recv = recv;
  }
  async _read() {
    try {
      const bytes = await this.recv.read(CHUNK);
      this.push(bytes?.length ? Buffer.from(bytes) : null);
    } catch { this.destroy(); }
  }
  _write(chunk, _, done) { this.send.writeAll(new Uint8Array(chunk)).then(() => done(), done); }
  _final(done) { this.send.finish().then(() => done(), () => done()); }
  _destroy(err, done) {
    this.send.reset(0n).catch(() => {});
    this.recv.stop(0n).catch(() => {});
    done(err);
  }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { return this; }
  unref() { return this; }
}

/** This computer's addresses inside its own network. Those of tunnels and virtual machines lead nowhere for others. */
const ownAddresses = () => Object.entries(os.networkInterfaces()).filter(([name]) => !/^(utun|tun|tap|bridge|vmnet|docker|br-|veth|llw|awdl)/.test(name)).flatMap(([, list]) => list).filter((a) => a.family === 'IPv4' && !a.internal && PRIVATE.test(a.address)).map((a) => a.address);
/** The same port at every start, so an invitation still leads here after a restart. */
const portFor = (key) => 40_000 + (createHash('sha256').update(key).digest().readUInt16BE(0) % 20_000);

/**
 * Lets teammates anywhere reach this team's server. `key` is 32 secret bytes that keep the address stable.
 * Keeps itself reachable: when the relay stays out of reach, it starts over, by turns through the proxy if there is one.
 * `onChange` hears about both. `proxy` finds out which proxy this computer uses at the moment.
 */
export async function openToTeam(server, key, onChange = () => {}, { proxy = async () => proxyFromEnv() } = {}) {
  const iroh = await library();
  let end, ways = [], way, turn = 0, reachable = false, closed = false, downSince = Date.now(), patience = RESTART_MS;

  async function serve(incoming) {
    const connection = await (await incoming.accept()).connect();
    for (;;) {
      const socket = new Socket(await connection.acceptBi());
      socket.on('error', () => {});
      server.emit('connection', socket);
    }
  }
  async function open() {
    // The old one lets go of the port first.
    if (end) await within(end.close(), 3000, 'slow').catch(() => {});
    for (const w of ways) w.close();
    ways = await waysOut(iroh, await proxy().catch(() => null));
    way = ways[turn % ways.length];
    turn += 1;
    const options = { secretKey: new Uint8Array(key), alpns: [PROTOCOL] };
    const mine = await way.open({ ...options, bindAddr: `0.0.0.0:${portFor(key)}` }).catch(() => way.open(options));
    end = mine;
    downSince = Date.now();
    (async () => {
      for (;;) {
        const incoming = await mine.acceptNext();
        if (!incoming) return;
        serve(incoming).catch(() => {}); // stray packets and callers that hang up are not our problem
      }
    })().catch(() => {});
  }
  async function look() {
    const now = reaches(end);
    if (now !== reachable) { reachable = now; onChange(reachable); }
    if (now) { downSince = Date.now(); patience = RESTART_MS; } else if (Date.now() - downSince > patience) {
      patience = Math.min(patience * 2, 120_000);
      await open();
    }
  }

  await open();
  const id = end.id().toString();
  let looking = false;
  const timer = setInterval(() => {
    if (looking || closed) return;
    looking = true;
    look().catch(() => {}).finally(() => { looking = false; });
  }, 1000);
  timer.unref();
  return {
    id,
    get reachable() { return reachable; },
    /** Where teammates should look first. */
    hint() {
      const port = /:(\d+)$/.exec(end.boundSockets().find((s) => !s.startsWith('[')) ?? '')?.[1];
      return { relay: way.real(end.addr().relayUrl()) ?? undefined, addresses: port ? ownAddresses().map((ip) => `${ip}:${port}`) : [] };
    },
    networkChange: () => end.networkChange(),
    close: async () => { closed = true; clearInterval(timer); await end.close(); for (const w of ways) w.close(); },
  };
}

/**
 * Opens sockets to a team hosted elsewhere, reconnecting when needed. `hint` says where the host was found before, and
 * `onHint` hears when that changed.
 */
export class Dialer {
  constructor(node, { hint, proxy = async () => proxyFromEnv(), onHint = () => {} } = {}) {
    Object.assign(this, { node, hint: { addresses: [], ...hint }, proxy, onHint, connection: null, pending: null, ways: [], through: undefined });
  }

  async connect() {
    if (this.connection) return this.connection;
    this.pending ??= this.dial().finally(() => { this.pending = null; });
    return this.pending;
  }

  /** Tries every way at the same time, again and again. The first one that gets through wins. */
  async dial() {
    this.iroh ??= await library();
    const { iroh } = this;
    const proxy = await this.proxy().catch(() => null);
    if (!this.ways.length || !same(proxy, this.through)) {
      await this.drop();
      this.ways = await waysOut(iroh, proxy, this.hint.relay);
      this.through = proxy;
    }
    const id = iroh.EndpointId.fromString(this.node);
    const retired = [], timers = [];
    let connection = null, metRelay = false, over = false;

    const call = async (way, end, relay) => {
      const made = await end.connect(new iroh.EndpointAddr(id, relay && way.name(relay), way.proxied ? undefined : this.hint.addresses), PROTOCOL);
      if (connection || over) { made.close(0n, new Uint8Array()); return null; } // another one was faster
      connection = made;
      return { way, end };
    };
    const round = async (way, n, won) => {
      if (n > 0 && n % TRIES_PER_ENDPOINT === 0 && way.end) { retired.push(way.end); way.end = null; }
      const end = way.end ?? await (way.opening ??= way.open({}).then((e) => { way.end = e; return e; }).finally(() => { way.opening = null; }));
      if (over) return;
      // Normally the invitation or iroh's directory says which relay the host uses. Either can be out of date or
      // blocked, so the second round also knocks at each of the few public relays.
      const first = this.hint.relay;
      const targets = n % TRIES_PER_ENDPOINT === 1 ? [undefined, ...way.relays] : [first];
      for (const relay of targets) call(way, end, relay).then((r) => r && won(r), () => {});
    };
    try {
      const winner = await within(new Promise((resolve) => {
        const order = [...this.ways].sort((a, b) => Boolean(b.last) - Boolean(a.last));
        order.forEach((way, i) => {
          let n = 0;
          const go = () => { round(way, n, resolve).catch(() => {}); n += 1; };
          timers.push(setTimeout(() => { go(); timers.push(setInterval(go, RETRY_MS)); }, i * PROXY_AFTER_MS));
        });
        timers.push(setInterval(() => { metRelay ||= this.ways.some((w) => w.end && reaches(w.end)); }, 500));
      }), CONNECT_MS, NO_ANSWER);
      for (const way of this.ways) { way.last = way === winner.way; if (way.end && way.end !== winner.end) { retired.push(way.end); way.end = null; } }
      if (winner.way.end !== winner.end) { winner.way.end = winner.end; }
      for (const end of retired) if (end !== winner.end) end.close().catch(() => {});
      this.learn(winner, connection, id);
    } catch (err) {
      for (const end of retired) end.close().catch(() => {});
      // Whose fault it is makes a difference: only one of the two can do something about it.
      throw err.message === NO_ANSWER && !metRelay ? new Error(NO_WAY) : err;
    } finally { over = true; for (const t of timers) { clearTimeout(t); clearInterval(t); } }
    this.connection = connection;
    connection.closed().catch(() => {}).then(() => { if (this.connection === connection) this.connection = null; });
    return connection;
  }

  /** Remembers where the host is, for the next time. */
  learn({ way, end }, connection, id) {
    setTimeout(async () => {
      if (this.connection !== connection) return;
      const now = await end.remoteAddr(id).catch(() => null);
      const near = (now?.directAddresses() ?? []).filter(isLocal).slice(0, 4);
      const next = { relay: way.real(now?.relayUrl()) || this.hint.relay, addresses: near.length ? near : this.hint.addresses };
      if (!same(next, { relay: this.hint.relay, addresses: this.hint.addresses })) { this.hint = next; this.onHint(next); }
    }, LEARN_MS).unref();
  }

  async socket() {
    const connection = await within(this.connect(), PATIENCE_MS, NO_ANSWER);
    try { return new Socket(await connection.openBi()); } catch (err) {
      if (this.connection === connection) this.connection = null;
      throw err;
    }
  }

  /** "direct", "relay" or null when not connected. */
  route() {
    const path = this.connection?.paths().find((p) => p.isSelected);
    return path ? (path.isRelay ? 'relay' : 'direct') : null;
  }

  networkChange() { for (const w of this.ways) w.end?.networkChange().catch(() => {}); }
  async drop() { for (const w of this.ways) { await w.end?.close().catch(() => {}); w.close(); } this.ways = []; }
  async close() { await this.drop(); }
}

// ---- the local address of a team hosted elsewhere --------------------------

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host']);
const clean = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k)));

/** Sends one request to the team. `team` is { node } or { url }. */
async function forward(team, dialer, { method, path, headers }) {
  if (team.url) return (team.url.startsWith('https:') ? https : http).request(new URL(path, team.url), { method, headers });
  const socket = await dialer.socket();
  return http.request({ method, path, headers: { ...headers, host: 'aiteam' }, createConnection: () => socket });
}

/**
 * Serves AIteam on this computer for a team hosted elsewhere. The window and this computer's agents
 * both use this address, so it stays the same wherever the host moves.
 */
export function createGateway(team, dialer = team.node ? new Dialer(team.node, { hint: team.hint }) : null) {
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== '/mcp' && !pathname.startsWith('/api/')) return serveInterface(req, res);
    const { origin, host } = req.headers;
    const fail = (status, error) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error }));
    };
    // The team's server cannot check this itself, because it sees a different host name.
    if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) return fail(403, 'Requests from other websites are not allowed.');
    try {
      const headers = clean(req.headers);
      delete headers.origin;
      const out = await forward(team, dialer, { method: req.method, path: req.url, headers });
      out.on('response', (reply) => {
        res.writeHead(reply.statusCode, clean(reply.headers));
        reply.pipe(res);
        reply.on('error', () => res.destroy());
        reply.on('aborted', () => res.destroy());
      });
      out.on('error', () => fail(503, 'Cannot reach your team right now. Carry on, but do not take any action that needs approval.'));
      res.on('close', () => out.destroy());
      req.pipe(out);
    } catch (err) { fail(503, err.message); }
  });
  server.on('close', () => dialer?.close().catch(() => {}));
  return Object.assign(server, { dialer });
}

/**
 * Accepts an invitation, or signs a person in on one more computer when `mine` is set. `computer` is { name, platform }.
 * Returns the member's token, the team's name and the open connection, for createGateway to keep using.
 */
export async function joinTeam(invite, name, { computer, mine, ...options } = {}) {
  const team = invite.node ? { node: invite.node, ...(invite.hint && { hint: invite.hint }) } : { url: invite.url };
  const dialer = team.node ? new Dialer(team.node, { ...options, hint: invite.hint }) : null;
  try {
    await dialer?.connect();
    const body = JSON.stringify({ secret: invite.secret, name, computer, mine });
    const req = await forward(team, dialer, { method: 'POST', path: '/api/join', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
    const reply = await within(new Promise((resolve, reject) => {
      req.on('error', () => reject(new Error(NO_ANSWER)));
      req.on('response', async (res) => {
        const chunks = [];
        try { for await (const c of res) chunks.push(c); resolve({ ok: res.statusCode === 200, body: JSON.parse(Buffer.concat(chunks).toString()) }); } catch (err) { reject(err); }
      });
      req.end(body);
    }), CONNECT_MS, NO_ANSWER);
    if (!reply.ok) throw new Error(reply.body.error);
    return { team: { ...team, name: reply.body.team, me: reply.body.id, token: reply.body.token }, dialer: dialer ?? undefined };
  } catch (err) {
    dialer?.close().catch(() => {});
    throw err;
  }
}
