// The conversations between the person on this Mac and their agents. A task has one folder and one thread;
// each agent on it has a chat of its own behind that thread. Only this window can talk to these agents.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { agentTool, introduction } from './agents.js';
import { driverFor } from './drivers.js';
import { handleRpc } from '../src/mcp.js';

const BEAT_MS = 60_000;
const PATIENCE_MS = 24 * 3600_000; // how long a permission question may wait. Claude Code gives up after 5 minutes otherwise.
const MAX_POST = 8000; // what the team's server accepts from an agent in one message
const HIDDEN = new Set(['node_modules', '__pycache__', 'venv']);

const folderName = (title) => title.normalize('NFC').replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 60) || 'Task';
const exists = (p) => fs.existsSync(p);
/** A name that is not taken yet: "Plan.pdf", "Plan 2.pdf", … */
export function free(dir, name) {
  const { name: base, ext } = path.parse(name);
  for (let n = 1; ; n += 1) { const at = path.join(dir, n === 1 ? name : `${base} ${n}${ext}`); if (!exists(at)) return at; }
}

export class Chats extends EventEmitter {
  /** `team()` is the team on screen: { key, url, token, name }. `memory` keeps folders, chats and agent names. */
  constructor({ dir, setup, team, memory, version, home = path.join(os.homedir(), 'AIteam') }) {
    super();
    Object.assign(this, { dir, setup, team, memory, version, home });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.all = new Map();
    for (const c of memory.load().chats ?? []) this.all.set(c.id, this.wake({ ...c, state: 'idle', items: this.read(c.id), queue: [] }));
    this.reserved = new Set();
    this.relays = new Map(); // task key → a group that works one after another
    this.timer = setInterval(() => { for (const c of this.all.values()) if (c.driver && Date.now() - (c.beatAt ?? 0) > BEAT_MS) this.beat(c); }, 10_000);
    this.timer.unref();
    setup.on('job', (job) => { if (job.kind === 'signin' && job.state === 'done') this.signedIn(job.tool); });
    setup.on('method', (id) => this.signInByChat(id));
  }

  // ---- keeping things ------------------------------------------------------

  /** Picks up where things stood when AIteam was closed. */
  wake(c) {
    for (const i of c.items) {
      if (i.type === 'ask' && !i.answer) i.answer = 'gone';
      if (i.type === 'steps') for (const s of i.list) if (s.status === 'working') s.status = 'done';
    }
    if (!c.current) return c;
    if (c.items.at(-1)?.type === 'problem' && c.items.at(-1).signIn) c.state = 'signin';
    else if (c.items.at(-1)?.type !== 'problem') c.items.push({ id: `p${Date.now()}`, type: 'problem', at: Date.now(), text: 'AIteam was closed before this was finished.', signIn: false });
    return c;
  }

  file(id) { return path.join(this.dir, `${id}.json`); }
  read(id) { try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return []; } }
  save(c) {
    clearTimeout(c.saving);
    c.saving = setTimeout(() => { if (this.all.has(c.id)) fs.writeFileSync(this.file(c.id), JSON.stringify(c.items), { mode: 0o600 }); }, 400);
  }
  remember() { this.memory.save({ chats: [...this.all.values()].map(({ id, team, task, tool, agent, token, name, session, role, careful, owner, title, current, relay }) => ({ id, team, task, tool, agent, token, name, session, role, careful, owner, title, current: current ?? undefined, relay })) }); }

  view({ id, team, task, tool, agent, name, state, since, role, careful, items }) { return { id, team, task, tool, agent, name, state, since, role, careful, items }; }
  list() { return [...this.all.values()].map((c) => this.view(c)); }
  /** Sends the window what changed. Text arrives in many small pieces, so they are bundled. */
  changed(c) {
    c.showing ??= setTimeout(() => { c.showing = null; if (this.all.has(c.id)) this.emit('chat', this.view(c)); }, 50);
    this.save(c);
  }
  set(c, state) {
    if (c.state !== state) { c.state = state; c.since = Date.now(); this.beat(c); if (state === 'asking' || state === 'signin') this.emit('needs', c.id); }
    this.changed(c);
  }

  // ---- the team's side -----------------------------------------------------

  async call(team, side, action, body, token = team.token) {
    const res = await fetch(`${team.url}/api/${side}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    const out = await res.json();
    if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
    return out;
  }
  beat(c) {
    c.beatAt = Date.now();
    const state = { starting: 'starting', working: 'working', asking: 'your_turn', signin: 'your_turn' }[c.state] ?? 'stopped';
    this.call(this.server(c), 'agent', 'beat', { state }, c.token).catch(() => {}); // the team page only loses a detail
  }
  /** The team's address can change between starts; the agent's token cannot. */
  server(c) { try { const now = this.team(); if (now.key === c.team) this.urls = { ...this.urls, [c.team]: now.url }; } catch { /* no team on screen */ } return { url: this.urls?.[c.team] ?? this.memory.load().urls?.[c.team] }; }

  /** A name of its own for each agent on a task, reused when it is free. */
  async identity(team, tool, owner, task) {
    const known = this.memory.load().identities?.[team.key] ?? [];
    const busy = new Set([...this.all.values()].filter((c) => c.team === team.key).map((c) => c.agent));
    for (const who of known.filter((k) => k.tool === tool.id && !busy.has(k.id) && !this.reserved.has(k.id))) {
      this.reserved.add(who.id);
      try { await this.call(team, 'agent', 'beat', { state: 'starting' }, who.token); return who; } catch (err) { this.reserved.delete(who.id); if (err.status !== 401) throw err; }
    }
    const base = `${owner.split(' ')[0]}’s ${tool.name}`;
    for (let n = 1; n < 100; n += 1) {
      try {
        const { id, token } = await this.call(team, 'human', 'connect', { name: n === 1 ? base : `${base} ${n}`, client: tool.product, reuse: true });
        const who = { id, token, tool: tool.id, name: n === 1 ? base : `${base} ${n}` };
        this.reserved.add(id);
        const now = this.memory.load().identities ?? {};
        this.memory.save({ identities: { ...now, [team.key]: [...(now[team.key] ?? []), who] } });
        return who;
      } catch (err) { if (err.status !== 409) throw err; }
    }
    throw new Error(`Too many ${tool.name} agents are at work already.`);
  }

  // ---- the task's folder ---------------------------------------------------

  key(task) { return `${this.team().key}/${task}`; }
  /** Every task gets a folder in ~/AIteam, unless the person chose one of their own. */
  folder(task, title) {
    const { folders = {} } = this.memory.load();
    const key = this.key(task);
    if (folders[key] && exists(folders[key])) return folders[key];
    if (!title) return null;
    fs.mkdirSync(this.home, { recursive: true });
    const at = free(this.home, folderName(title));
    fs.mkdirSync(at);
    this.memory.save({ folders: { ...folders, [key]: at } });
    return at;
  }
  useFolder(task, at) { this.memory.save({ folders: { ...this.memory.load().folders, [this.key(task)]: at } }); }

  /** Copies what the person adds into the task's "Materials" folder. The originals are never touched. */
  async add(task, title, files) {
    const at = path.join(this.folder(task, title), 'Materials');
    fs.mkdirSync(at, { recursive: true });
    const added = [];
    for (const f of files) {
      const to = free(at, path.basename(f));
      await fs.promises.cp(f, to, { recursive: true });
      added.push(to);
    }
    return added;
  }

  /** The files a person cares about, newest first. */
  async files(task) {
    const root = this.folder(task);
    if (!root) return { folder: null, files: [] };
    const found = [];
    const walk = async (dir, depth) => {
      if (depth > 4 || found.length > 400) return;
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || HIDDEN.has(e.name)) continue;
        const at = path.join(dir, e.name);
        if (e.isDirectory()) await walk(at, depth + 1);
        else if (e.isFile()) { const s = await fs.promises.stat(at).catch(() => null); if (s) found.push({ path: path.relative(root, at), size: s.size, at: s.mtimeMs, material: path.relative(root, at).startsWith(`Materials${path.sep}`) }); }
      }
    };
    await walk(root, 0);
    return { folder: root, files: found.sort((a, b) => b.at - a.at).slice(0, 200) };
  }
  /** Turns a name from the window into a path, refusing anything outside the task's folder. */
  inside(task, name) {
    const root = this.folder(task);
    const at = root && path.resolve(root, String(name));
    if (!at || !at.startsWith(root + path.sep) || !exists(at) || !fs.realpathSync(at).startsWith(fs.realpathSync(root) + path.sep)) throw new Error('This file is no longer there.');
    return at;
  }

  // ---- talking -------------------------------------------------------------

  get(id) { const c = this.all.get(id); if (!c) throw new Error('This agent is no longer on the task.'); return c; }

  /** Puts agents on a task. `members` are [{ tool, role }]. */
  async join({ task, title, owner, members, careful = false }) {
    const team = this.team();
    this.folder(task, title);
    const made = [];
    for (const { tool: id, role } of members) {
      const tool = agentTool(id);
      const who = await this.identity(team, tool, owner, task);
      const c = { id: `c${randomUUID().slice(0, 8)}`, team: team.key, task, tool: id, agent: who.id, token: who.token, name: who.name, role: role || undefined, careful, owner, teamName: team.name, title, state: 'idle', since: Date.now(), items: [], queue: [] };
      this.all.set(c.id, c);
      this.reserved.delete(who.id);
      made.push(c);
    }
    this.memory.save({ urls: { ...this.memory.load().urls, [team.key]: team.url } });
    this.remember();
    this.emit('list', this.list());
    return made.map((c) => c.id);
  }

  /** Says something to one or more agents on a task. With `relay`, they work one after another. */
  say({ task, to, text, files = [], relay = false, owner, title }) {
    const chats = to.map((id) => this.get(id));
    for (const c of chats) Object.assign(c, { owner, title, ...(relay && { relay: true }) });
    // A group that works one after another keeps doing so when the person asks for changes.
    const inTurn = chats.length > 1 && chats.every((c) => c.relay);
    const key = this.key(task);
    // An agent in the middle of a group's work asked something: this is the answer, and the group goes on after it.
    const running = this.relays.get(key);
    const asked = running && this.all.get(running.order[running.at]);
    if (asked?.state === 'idle' && to.includes(asked.id)) { Object.assign(asked, { owner, title }); this.tell(asked, text, files); return; }
    if (inTurn) {
      this.relays.set(key, { order: chats.map((c) => c.id), at: 0, back: true, heard: [] });
      this.tell(chats[0], text, files);
    } else {
      this.relays.delete(key);
      for (const c of chats) this.tell(c, text, files);
    }
  }

  tell(c, text, files = []) {
    if (['starting', 'working', 'asking', 'signin'].includes(c.state)) { c.queue.push({ text, files }); this.changed(c); return; }
    this.deliver(c, text, files);
  }
  async deliver(c, text, files) {
    c.current = { text, files };
    this.remember();
    c.stopped = false;
    c.turnAt = Date.now();
    const attached = files.length ? `\n\nNew in the Materials folder: ${files.map((f) => path.basename(f)).join(', ')}` : '';
    try {
      this.set(c, c.driver?.running ? 'working' : 'starting');
      if (!c.driver?.running) await this.launch(c);
      this.set(c, 'working');
      c.driver.send(text + attached, files);
    } catch (err) { this.problem(c, { text: err.message, signIn: Boolean(err.signIn) }); }
  }

  async launch(c) {
    const tool = agentTool(c.tool);
    const bin = await this.setup.bin(c.tool);
    if (!bin) throw Object.assign(new Error(`${tool.product} is not installed on this Mac yet.`), { signIn: true });
    const cwd = this.folder(c.task, c.title);
    const { url } = this.server(c);
    const team = (() => { try { return this.team().name; } catch { return ''; } })();
    const others = [...this.all.values()].filter((x) => x !== c && x.team === c.team && x.task === c.task).map((x) => x.name);
    const env = { ...await this.setup.env(), AITEAM_TOKEN: c.token };
    const Driver = driverFor(tool);
    const driver = new Driver({ bin, args: Array.isArray(tool.talk) ? tool.talk : [], cwd, env, version: this.version, resume: c.session, careful: c.careful, mcp: { url: `${url}/mcp`, token: c.token },
      introduction: introduction({ me: c.name, owner: c.owner, team, brief: c.task, others, role: c.role }), config: await this.config(c, `${url}/mcp`) });
    c.driver = driver;
    const now = (handler) => (event) => { if (c.driver === driver) handler(event); };
    driver.on('session', now(({ id }) => { c.session = id; this.remember(); }));
    driver.on('text', now((e) => this.text(c, e)));
    driver.on('step', now((e) => this.step(c, e)));
    driver.on('ask', now((e) => { c.items.push({ id: e.id, type: 'ask', at: Date.now(), kind: e.kind, title: e.title, detail: e.detail?.slice(0, 4000), always: e.always }); this.set(c, 'asking'); }));
    driver.on('done', now(() => this.done(c)));
    driver.on('problem', now((e) => { if (c.stopped) this.done(c); else this.problem(c, e); }));
    driver.on('end', now((reason) => { c.driver = null; if (c.stopped) this.done(c); else if (['working', 'asking'].includes(c.state)) this.problem(c, { text: reason || 'The agent stopped unexpectedly.', signIn: false }); }));
    try { await driver.start(); } catch (err) {
      if (c.session && !err.signIn) { // the tool forgot the old conversation: begin a new one, which still knows the task
        driver.close();
        c.driver = null;
        c.session = undefined;
        return this.launch(c);
      }
      driver.close();
      c.driver = null;
      throw err;
    }
    return undefined;
  }

  text(c, { id, delta }) {
    let last = c.items.at(-1);
    if (last?.type !== 'said' || last.id !== id) { last = { id, type: 'said', at: Date.now(), text: '' }; c.items.push(last); }
    last.text += delta;
    this.changed(c);
  }
  step(c, { id, ...change }) {
    for (let i = c.items.length - 1; i >= 0; i -= 1) {
      const found = c.items[i].type === 'steps' && c.items[i].list.find((s) => s.id === id);
      if (found) {
        if (change.status === 'failed' && c.items.some((x) => x.type === 'ask' && x.id === id && x.answer === 'no')) change.status = 'declined';
        Object.assign(found, change);
        this.changed(c);
        return;
      }
    }
    if (!change.title) return;
    let last = c.items.at(-1);
    if (last?.type !== 'steps') { last = { id: `w${id}`, type: 'steps', at: Date.now(), list: [] }; c.items.push(last); }
    last.list.push({ id, ...change, detail: change.detail?.slice(0, 4000) });
    this.changed(c);
  }

  /** The end of a turn: the last message goes to the team, then whatever waits is dealt with. */
  done(c) {
    if (c.state === 'idle') return;
    for (const i of c.items) if (i.type === 'steps') for (const s of i.list) if (s.status === 'working') s.status = 'done';
    const from = c.items.findLastIndex((i) => i.posted || i.type === 'turn');
    const said = c.items.slice(from + 1).filter((i) => i.type === 'said' && i.text.trim());
    const last = said.at(-1);
    const turn = { id: `t${Date.now()}`, type: 'turn', at: Date.now(), stopped: c.stopped || undefined };
    c.items.push(turn);
    this.files(c.task).then(({ files }) => { const made = files.filter((f) => !f.material && f.at >= c.turnAt).map((f) => f.path).slice(0, 12); if (made.length) { turn.files = made; this.changed(c); } }, () => {});
    if (last) { last.posted = true; this.call(this.server(c), 'agent', 'comment', { brief: c.task, text: last.text.trim().slice(0, MAX_POST) }, c.token).then(({ id }) => { last.comment = id; this.changed(c); }, () => {}); }
    c.current = null;
    this.remember();
    this.set(c, 'idle');
    this.emit('finished', { id: c.id, text: last?.text ?? '' });
    const next = c.queue.shift();
    if (next) this.deliver(c, next.text, next.files);
    else if (!c.stopped) this.pass(c, last?.text ?? '');
  }

  /** In a group that works one after another, hands the result to the next agent, and at the end back to the first. */
  pass(c, reply) {
    const key = `${c.team}/${c.task}`;
    const r = this.relays.get(key);
    if (!r || r.order[r.at] !== c.id) return;
    // A question is for the person. The group goes on once it has been answered.
    if (/[?？]\s*$/.test(reply.trim())) return;
    if (r.closing) { this.relays.delete(key); return; }
    r.heard.push(`${c.name} wrote:\n${reply.trim() || '(nothing)'}`);
    r.at += 1;
    const next = this.all.get(r.order[r.at]);
    if (next) { this.tell(next, `${r.heard.at(-1)}\n\nIt is your turn now. Do your part, using the files in the folder, and say what you did or found.`); return; }
    const first = this.all.get(r.order[0]);
    this.relays.set(key, { order: [r.order[0]], at: 0, closing: true, heard: [] });
    if (first) this.tell(first, `${r.heard.slice(1).join('\n\n')}\n\nUse what is useful in this to improve the result, then tell the person briefly what they have now.`);
  }

  problem(c, { text, signIn }) {
    c.items.push({ id: `p${Date.now()}`, type: 'problem', at: Date.now(), text, signIn });
    c.driver?.close();
    c.driver = null;
    this.set(c, signIn ? 'signin' : 'idle');
    if (!signIn) { this.emit('finished', { id: c.id, text }); }
  }

  answer(id, ask, answer) {
    const c = this.get(id);
    const item = c.items.find((i) => i.type === 'ask' && i.id === ask && !i.answer);
    if (!item || !['yes', 'always', 'no'].includes(answer)) return;
    item.answer = answer;
    c.driver?.respond(ask, answer);
    if (!c.items.some((i) => i.type === 'ask' && !i.answer)) this.set(c, 'working'); else this.changed(c);
  }

  stop(id) {
    const c = this.get(id);
    c.stopped = true;
    c.queue = [];
    this.relays.delete(`${c.team}/${c.task}`);
    for (const i of c.items) if (i.type === 'ask' && !i.answer) i.answer = 'no';
    if (c.state === 'signin') { c.current = null; this.remember(); this.set(c, 'idle'); return; }
    if (!c.driver) return;
    c.driver.stop();
    const { driver } = c;
    setTimeout(() => { if (c.driver === driver && ['working', 'asking', 'starting'].includes(c.state)) driver.close(); }, 5000).unref();
  }

  /** Tries the message again that could not be answered. */
  retry(id) {
    const c = this.get(id);
    const again = c.current ?? c.queue.shift();
    if (again && !c.driver) { c.state = 'idle'; this.deliver(c, again.text, again.files); }
  }
  signedIn(tool) { for (const c of this.all.values()) if (c.tool === tool && c.state === 'signin') this.retry(c.id); }

  /** Some tools sign in through the conversation itself: they open their page, and we wait for them. */
  async signInByChat(id) {
    const tool = agentTool(id);
    const tell = (state, message) => { this.setup.jobs.set(id, { kind: 'signin', state, message, screen: '' }); this.setup.report(id); };
    tell('running');
    const Driver = driverFor(tool);
    const driver = new Driver({ bin: await this.setup.bin(id), args: tool.talk, cwd: os.homedir(), env: await this.setup.env(), version: this.version, mcp: { url: '', token: '' }, introduction: '' });
    driver.on('end', () => {});
    try {
      driver.run(tool.talk);
      await driver.program.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'aiteam', version: this.version } });
      await driver.signIn(tool.method);
      tell('done');
    } catch (err) { tell('failed', err.message); } finally { driver.close(); }
  }

  /** Takes an agent off a task. Its files and what it said to the team stay. */
  leave(id) {
    const c = this.get(id);
    this.all.delete(id);
    c.state = 'idle';
    this.beat(c);
    c.driver?.close();
    fs.rmSync(this.file(id), { force: true });
    this.relays.delete(`${c.team}/${c.task}`);
    this.remember();
    this.emit('list', this.list());
  }
  setCareful(id, careful) {
    const c = this.get(id);
    c.careful = careful;
    if (c.state === 'idle') { c.driver?.close(); c.driver = null; } // takes effect with the next message
    this.remember();
    this.changed(c);
  }

  // ---- Claude Code's permission questions ----------------------------------

  /** Claude Code asks a tool of ours before it does something it may not. It is only reachable from this Mac, with a key. */
  async config(c, url) {
    if (c.tool !== 'claude') return null;
    if (!this.guard) {
      this.guardKey = randomUUID() + randomUUID();
      this.guard = http.createServer((req, res) => this.permission(req, res));
      await new Promise((resolve) => { this.guard.listen(0, '127.0.0.1', resolve); });
      this.guard.unref();
    }
    const at = path.join(this.dir, `${c.id}.mcp`);
    fs.writeFileSync(at, JSON.stringify({ mcpServers: {
      aiteam: { type: 'http', url, headers: { Authorization: `Bearer ${c.token}` } },
      aiteam_permission: { type: 'http', url: `http://127.0.0.1:${this.guard.address().port}/${c.id}`, headers: { Authorization: `Bearer ${this.guardKey}` }, timeout: PATIENCE_MS } } }), { mode: 0o600 });
    return at;
  }
  async permission(req, res) {
    const c = this.all.get(req.url.slice(1));
    if (req.headers.authorization !== `Bearer ${this.guardKey}` || req.method !== 'POST' || !c?.driver?.permission) { res.writeHead(req.method === 'POST' ? 401 : 405); res.end(); return; }
    let body = '';
    for await (const part of req) body += part;
    const message = JSON.parse(body);
    const tool = { name: 'ask', description: 'Asks the person for permission.', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } };
    if (message.method !== 'tools/call') { const reply = await handleRpc(message, null, [tool]); if (reply) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply)); } else { res.writeHead(202); res.end(); } return; }
    // People take their time, so the line is kept open until they answer.
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const alive = setInterval(() => res.write(': waiting\n\n'), 10_000);
    const always = c.allowed ??= new Set();
    const args = message.params.arguments;
    res.on('close', () => {
      clearInterval(alive);
      const open = !res.writableEnded && c.items.find((i) => i.type === 'ask' && i.id === args.tool_use_id && !i.answer);
      if (!open) return;
      open.answer = 'gone'; // nobody listens for the answer any more
      if (c.state === 'asking' && !c.items.some((i) => i.type === 'ask' && !i.answer)) this.set(c, 'working'); else this.changed(c);
    });
    const same = args.tool_name === 'Bash' ? `Bash ${args.input.command}` : args.tool_name;
    const result = always.has(same) ? { behavior: 'allow', updatedInput: args.input } : await c.driver.permission(args);
    if (result.behavior === 'allow' && c.items.findLast((i) => i.type === 'ask' && i.id === args.tool_use_id)?.answer === 'always') always.add(same);
    clearInterval(alive);
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })}\n\n`);
  }

  working() { return [...this.all.values()].filter((c) => ['starting', 'working', 'asking'].includes(c.state)); }
  end() {
    clearInterval(this.timer);
    for (const c of this.all.values()) { clearTimeout(c.saving); fs.writeFileSync(this.file(c.id), JSON.stringify(c.items), { mode: 0o600 }); if (c.driver) { c.state = 'idle'; this.beat(c); c.driver.close(); } }
    this.guard?.close();
  }
}
