// The conversations between the person on this Mac and their agents. A task has one folder and one thread;
// each agent on it has a chat of its own behind that thread. Only this window can talk to these agents.
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { agentTool, introduction } from './agents.js';
import { driverFor, real } from './drivers.js';
import { localName, slashes } from './platform.js';
import { call, download, upload } from './team.js';
import { handleRpc } from '../src/mcp.js';

const BEAT_MS = 60_000;
const PATIENCE_MS = 24 * 3600_000; // how long a permission question may wait. Claude Code gives up after 5 minutes otherwise.
const MAX_POST = 8000; // what the team's server accepts from an agent in one message
const HIDDEN = new Set(['node_modules', '__pycache__', 'venv']);
const MAX_SHARED = 100 * 1024 * 1024; // larger files stay on this Mac
const TELL_MS = 1500; // how often the team hears about new steps

const folderName = (title) => title.normalize('NFC').replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 60) || 'Task';
const exists = (p) => fs.existsSync(p);
/** Teammates see what an agent does, but not where things lie on this Mac or what the account is called. */
export function forTeam(title, root) {
  let out = title;
  // Some programs leave out the first slash of a path.
  const cut = (dir, to) => { for (const d of [dir, dir.replaceAll('\\', '/'), ...(dir[0] === '/' ? [dir.slice(1)] : [])]) out = out.replaceAll(d, to); };
  for (const dir of [root && fs.realpathSync(root), root].filter(Boolean)) { for (const end of new Set([path.sep, '/'])) cut(`${dir}${end}`, ''); cut(dir, 'the task folder'); }
  cut(os.homedir(), '~');
  return out.replace(/(?:\b[A-Za-z]:|\/[a-z](?=\/))[\\/]+Users[\\/]+[^\\/:*?"<>|\n]+/gi, '~').replace(/(^|[^\w~])\/?Users\/[^/\s]+/g, '$1~').replace(/\/?(?:private\/)?var\/folders\/\S+?\/T\//g, '');
}
const hashOf = async (at) => { const h = createHash('sha256'); for await (const part of fs.createReadStream(at)) h.update(part); return h.digest('hex'); };
/** A name that is not taken yet: "Plan.pdf", "Plan 2.pdf", … */
export function free(dir, name) {
  const { name: base, ext } = path.parse(name);
  for (let n = 1; ; n += 1) { const at = path.join(dir, n === 1 ? name : `${base} ${n}${ext}`); if (!exists(at)) return at; }
}

/**
 * What "always" covers when Claude Code asks again: the same command, the same website, or files in the same folder.
 * Hidden files and folders, such as ~/.ssh, hold settings and keys, so each of them is asked about by itself.
 */
export function sameAgain(name, input = {}, cwd = '/') {
  if (name === 'Bash') return `Bash ${input.command}`;
  if (name === 'WebFetch') return `WebFetch ${URL.canParse(input.url) ? new URL(input.url).host : input.url}`;
  const file = input.file_path ?? input.notebook_path ?? input.path;
  if (file) {
    const at = real(path.resolve(cwd, file));
    const change = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name);
    return `${change ? 'change' : name} ${input.path || at.split(path.sep).some((p) => p.startsWith('.')) ? at : path.dirname(at)}`;
  }
  return name === 'WebSearch' || name.startsWith('mcp__') ? name : `${name} ${JSON.stringify(input)}`;
}

export class Chats extends EventEmitter {
  /** `team()` is the team on screen: { key, url, token, name }. `memory` keeps folders, chats and agent names. */
  constructor({ dir, setup, team, teams, memory, version, library, home = path.join(os.homedir(), 'AIteam') }) {
    super();
    Object.assign(this, { dir, setup, team, teams, memory, version, library, home });
    this.given = []; // files people added, which are not an agent's results
    this.syncing = new Map(); // files are moved one task at a time
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.all = new Map();
    for (const c of memory.load().chats ?? []) this.all.set(c.id, this.wake({ ...c, state: 'idle', items: this.read(c.id), queue: [] }));
    this.reserved = new Set();
    this.relays = new Map(); // task key → a group that works one after another
    this.timer = setInterval(() => { for (const c of this.all.values()) if (c.driver && Date.now() - (c.beatAt ?? 0) > BEAT_MS) { this.beat(c); if (c.current) this.report(c); } }, 10_000);
    this.timer.unref();
    setup.on('job', (job) => { if (job.kind === 'signin' && job.state === 'done') this.signedIn(job.tool); });
    setup.on('method', (id) => this.signInByChat(id));
  }

  // ---- keeping things ------------------------------------------------------

  /** Picks up where things stood when AIteam was closed. */
  wake(c) {
    c.mode ??= c.careful ? 'ask' : 'folder'; // how 0.5 kept it
    for (const i of c.items) {
      if (i.type === 'ask' && !i.answer) i.answer = 'gone';
      if (i.type === 'steps') for (const s of i.list) if (s.status === 'working') s.status = 'done';
    }
    if (c.current?.job) c.current = null; // the request itself is answered by the runner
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
  remember() { this.memory.save({ chats: [...this.all.values()].map(({ id, team, task, tool, agent, token, name, session, role, mode, model, effort, owner, title, current, relay }) => ({ id, team, task, tool, agent, token, name, session, role, mode, model, effort, owner, title, current: current ?? undefined, relay })) }); }

  view({ id, team, task, tool, agent, name, state, since, role, mode, model, effort, answers, items, queue }) { return { id, team, task, tool, agent, name, state, since, role, mode, model, effort, answers, items, waiting: queue.map((q) => q.shown ?? q.text) }; }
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

  call(team, side, action, body, token) { return call(team, side, action, body, token); }
  beat(c) {
    c.beatAt = Date.now();
    // One agent can be on several tasks; the team sees the most important of them.
    const states = [...this.all.values()].filter((x) => x.team === c.team && x.agent === c.agent).map((x) => ({ starting: 'starting', working: 'working', asking: 'your_turn', signin: 'your_turn' }[x.state] ?? 'stopped'));
    const state = ['your_turn', 'working', 'starting'].find((x) => states.includes(x)) ?? 'stopped';
    this.call(this.server(c), 'agent', 'beat', { state }, c.token).catch(() => {}); // the team page only loses a detail
  }
  /** The team's address can change between starts; the agent's token cannot. */
  server(c) { return this.teamOf(c.team) ?? { url: this.memory.load().urls?.[c.team] }; }
  teamOf(key) { try { const now = this.team(); if (now.key === key) return now; } catch { /* no team on screen */ } return this.teams?.().find((t) => t.key === key); }

  /** Each kind of agent keeps one name for all tasks. Only a second one on the same task gets a number. */
  async identity(team, tool, owner, task) {
    const known = this.memory.load().identities?.[team.key] ?? [];
    const busy = new Set([...this.all.values()].filter((c) => c.team === team.key && c.task === task).map((c) => c.agent));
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

  key(task, team = this.team().key) { return `${team}/${task}`; }
  /** Every task gets a folder in ~/AIteam, unless the person chose one of their own. */
  folder(task, title, team) {
    const { folders = {} } = this.memory.load();
    const key = this.key(task, team);
    if (folders[key] && exists(folders[key])) return folders[key];
    if (!title) return null;
    fs.mkdirSync(this.home, { recursive: true });
    const at = free(this.home, folderName(title));
    fs.mkdirSync(at);
    this.memory.save({ folders: { ...folders, [key]: at } });
    return at;
  }
  useFolder(task, at) { this.memory.save({ folders: { ...this.memory.load().folders, [this.key(task)]: at } }); }

  // ---- more folders --------------------------------------------------------

  /** Folders on this Mac that the task's agents may look into. They stay here; only what agents write is shared. */
  sources(task, team) { return (this.memory.load().sources?.[this.key(task, team)] ?? []).filter((p) => exists(p.path)); }
  setSources(task, places) {
    this.memory.save({ sources: { ...this.memory.load().sources, [this.key(task)]: places.map((p) => ({ path: p.path, write: Boolean(p.write) })) } });
    for (const c of this.all.values()) if (c.task === task && c.team === this.team().key) this.restart(c);
  }

  /** Copies what the person adds into the task's "Materials" folder. The originals are never touched. */
  async add(task, title, files) {
    const at = path.join(this.folder(task, title), 'Materials');
    fs.mkdirSync(at, { recursive: true });
    const added = [];
    for (const f of files) {
      const to = free(at, path.basename(f));
      await fs.promises.cp(f, to, { recursive: true });
      added.push(to);
      this.given.push(to);
    }
    return added;
  }

  /** The files a person cares about, newest first. */
  async files(task, team) {
    const root = this.folder(task, null, team);
    if (!root) return { folder: null, files: [] };
    const found = [];
    const walk = async (dir, depth) => {
      if (depth > 4 || found.length > 400) return;
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || HIDDEN.has(e.name)) continue;
        const at = path.join(dir, e.name);
        if (e.isDirectory()) await walk(at, depth + 1);
        else if (e.isFile()) { const s = await fs.promises.stat(at).catch(() => null); if (s) found.push({ path: slashes(path.relative(root, at)), size: s.size, at: s.mtimeMs, material: slashes(path.relative(root, at)).startsWith('Materials/') }); }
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

  // ---- sharing files with the team -----------------------------------------

  /** Moving files for a task is done one after another, so two agents never write the same file at once. */
  inOrder(key, work) {
    const next = (this.syncing.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    this.syncing.set(key, next);
    return next;
  }
  known(key) { return this.memory.load().synced?.[key] ?? {}; }
  learn(key, name, hash) { const all = this.memory.load().synced ?? {}; this.memory.save({ synced: { ...all, [key]: { ...all[key], [name]: hash } } }); }
  get private() { return Boolean(this.memory.load().keepPrivate); }

  /** Sends files from a task's folder to the team. Returns their ids there. */
  push(team, task, names, { token, run } = {}) {
    const key = this.key(task, team.key);
    if (this.private) return Promise.resolve([]);
    return this.inOrder(key, async () => {
      const root = this.folder(task, null, team.key);
      const ids = [];
      for (const name of names) {
        const at = path.join(root, name);
        try {
          if (fs.statSync(at).size > MAX_SHARED) continue;
          const material = name.startsWith('Materials/');
          const { id, hash } = await upload(team, at, { brief: task, name: material ? name.slice(10) : name, kind: material ? 'material' : 'result', run }, token);
          this.learn(key, name, hash);
          ids.push(id);
        } catch (err) { console.error(`Could not share ${name}:`, err.message); }
      }
      return ids;
    });
  }

  /** Shares what a person added and the team does not have yet. */
  async pushMaterial(team, task) {
    const { files } = await this.files(task, team.key);
    const known = this.known(this.key(task, team.key));
    return this.push(team, task, files.filter((f) => f.material && !known[f.path]).map((f) => f.path));
  }

  /** Brings the team's files for a task into its folder. Never overwrites something that was changed here. */
  pull(team, task, title, outputs) {
    const key = this.key(task, team.key);
    return this.inOrder(key, async () => {
      const root = this.folder(task, title, team.key);
      for (const o of outputs) {
        const name = localName(o.kind === 'material' ? `Materials/${o.name}` : o.name);
        const at = path.resolve(root, name);
        if (!at.startsWith(root + path.sep)) continue; // the name comes from another computer
        const mine = this.known(key)[name];
        if (mine === o.hash && exists(at)) continue;
        const here = exists(at) ? await hashOf(at) : null;
        if (here === o.hash) { this.learn(key, name, o.hash); continue; }
        const to = here && here !== mine ? free(path.dirname(at), path.basename(at)) : at;
        await download(team, o.id, to);
        if (to === at) this.learn(key, name, o.hash);
      }
    });
  }

  // ---- telling the team what an agent does ----------------------------------

  /** Steps since the message that is being answered. */
  doing(c) {
    const root = this.folder(c.task, null, c.team);
    return c.items.slice(c.from ?? 0).filter((i) => i.type === 'steps').flatMap((i) => i.list).map(({ title, kind, status }) => ({ title: forTeam(title, root), kind, status }));
  }
  record(c) {
    if (this.private) return;
    c.run = this.call(this.server(c), 'agent', 'run-start', { brief: c.task, job: c.current?.job, asked: c.current?.shown ?? c.current?.text, model: c.answers }, c.token).then(({ id }) => id, () => null);
  }
  report(c) {
    // The first step shows at once, the following ones in bundles.
    c.reporting ??= setTimeout(async () => {
      c.reporting = null;
      c.reportedAt = Date.now();
      const id = await c.run;
      if (id && c.current) this.call(this.server(c), 'agent', 'run-progress', { id, steps: this.doing(c), model: c.answers }, c.token).catch(() => {});
    }, Math.max(50, (c.reportedAt ?? 0) + TELL_MS - Date.now()));
  }
  /** Shares the results of a turn, then closes its record. Whoever asked for the work gets the answer last. */
  async close(c, { job, run, status, reply, steps, seconds, since }) {
    const { files } = await this.files(c.task, c.team);
    // Something new in Materials was put there by the agent, although it should not have been. The team needs it all the same.
    const known = this.known(this.key(c.task, c.team));
    const root = this.folder(c.task, null, c.team);
    const given = (name) => known[name] || this.given.some((g) => path.join(root, name) === g || path.join(root, name).startsWith(g + path.sep));
    const made = status === 'failed' ? [] : files.filter((f) => f.at >= since && !(f.material && given(f.path))).map((f) => f.path).slice(0, 40);
    const id = await run;
    const team = this.teamOf(c.team);
    const outputs = team && made.length ? await this.push(team, c.task, made, { token: c.token, run: id }) : [];
    if (id) await this.call(this.server(c), 'agent', 'run-end', { id, status, steps, reply, model: c.answers, seconds, outputs }, c.token).catch(() => {});
    if (job) this.waiters?.get(job)?.({ ok: status === 'done', text: reply, outputs });
    return made;
  }

  /** Does one piece of work and resolves with the answer. Uses an agent that is free on the task, or adds one. */
  async work({ team, task, title, owner, tool, text, job, shown, started }) {
    let c = [...this.all.values()].find((x) => x.team === team.key && x.task === task && x.tool === tool && x.state === 'idle' && !x.queue.length && !x.relay && !x.taken);
    if (c) c.taken = true; else c = this.get((await this.join({ team, task, title, owner, members: [{ tool }] }))[0]);
    c.taken = true;
    Object.assign(c, { owner, title });
    started?.(c.agent, () => { try { this.stop(c.id); } catch { /* it was taken off the task */ } });
    this.waiters ??= new Map();
    try {
      return await new Promise((resolve) => { this.waiters.set(job, resolve); this.deliver(c, text, [], { job, shown }); });
    } finally { this.waiters.delete(job); c.taken = false; }
  }
  byAgent(team, agent, task) { return [...this.all.values()].find((c) => c.team === team && c.agent === agent && c.task === task); }

  // ---- talking -------------------------------------------------------------

  get(id) { const c = this.all.get(id); if (!c) throw new Error('This agent is no longer on the task.'); return c; }

  /** Puts agents on a task. `members` are [{ tool, role }]. */
  async join({ task, title, owner, members, mode = this.memory.load().mode ?? 'folder', team = this.team() }) {
    this.folder(task, title, team.key);
    const made = [];
    for (const { tool: id, role, model, effort } of members) {
      const tool = agentTool(id);
      const who = await this.identity(team, tool, owner, task);
      const c = { id: `c${randomUUID().slice(0, 8)}`, team: team.key, task, tool: id, agent: who.id, token: who.token, name: who.name, role: role || undefined, mode, model: model || undefined, effort: effort || undefined, owner, teamName: team.name, title, state: 'idle', since: Date.now(), items: [], queue: [] };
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
  say({ task, to, text, files = [], relay = false, owner, title, shown }) {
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
      this.tell(chats[0], text, files, { shown });
    } else {
      this.relays.delete(key);
      for (const c of chats) this.tell(c, text, files, { shown });
    }
  }

  tell(c, text, files = [], more = {}) {
    if (['starting', 'working', 'asking', 'signin'].includes(c.state)) { c.queue.push({ text, files, ...more }); this.changed(c); return; }
    this.deliver(c, text, files, more);
  }
  /** `job` is the request this answers, `shown` what the team sees as the question. */
  async deliver(c, text, files, { job, shown } = {}) {
    c.current = { text, files, job, shown };
    c.reportedAt = 0;
    c.from = c.items.length;
    this.remember();
    c.stopped = false;
    c.turnAt = Date.now();
    const attached = files.length ? `\n\nNew in the Materials folder: ${files.map((f) => path.basename(f)).join(', ')}` : '';
    try {
      this.set(c, c.driver?.running ? 'working' : 'starting');
      if (!c.driver?.running) await this.launch(c);
      this.set(c, 'working');
      this.record(c);
      c.driver.send(text + attached, files);
    } catch (err) { this.problem(c, { text: err.message, signIn: Boolean(err.signIn) }); }
  }

  async launch(c) {
    const tool = agentTool(c.tool);
    const bin = await this.setup.bin(c.tool);
    if (!bin) throw Object.assign(new Error(`${tool.product} is not installed on this Mac yet.`), { signIn: true });
    const cwd = fs.realpathSync(this.folder(c.task, c.title, c.team)); // programs report the real path
    const { url } = this.server(c);
    const team = this.teamOf(c.team)?.name ?? '';
    const others = [...this.all.values()].filter((x) => x !== c && x.team === c.team && x.task === c.task).map((x) => x.name);
    const env = { ...await this.setup.env(), ...this.setup.keyFor?.(c.tool), AITEAM_TOKEN: c.token };
    const Driver = driverFor(tool);
    const extra = await this.library?.forAgent(this.teamOf(c.team) ?? { key: c.team }) ?? { skills: [], plugins: [], places: [] };
    const own = this.sources(c.task, c.team);
    const driver = new Driver({ bin, args: Array.isArray(tool.talk) ? tool.talk : [], cwd, env, version: this.version, resume: c.session, mode: c.mode, model: c.model, effort: c.effort, avoid: this.avoid(c.tool), places: [...own, ...extra.places], plugins: extra.plugins, mcp: { url: `${url}/mcp`, token: c.token },
      introduction: introduction({ me: c.name, owner: c.owner, team, brief: c.task, others, role: c.role, places: own, skills: extra.skills, mode: c.mode }), config: await this.config(c, `${url}/mcp`, extra.plugins) });
    c.driver = driver;
    const now = (handler) => (event) => { if (c.driver === driver) handler(event); };
    driver.on('session', now(({ id }) => { c.session = id; this.remember(); }));
    driver.on('model', now(({ name }) => { c.answers = name; this.report(c); this.changed(c); }));
    driver.on('options', (o) => this.keepOptions(c.tool, o));
    driver.on('refused', ({ model }) => { const all = this.memory.load().refused; this.memory.save({ refused: { ...all, [c.tool]: { ...all?.[c.tool], [model]: Date.now() } } }); });
    driver.on('usage', (e) => this.used(c.tool, e));
    driver.on('limits', (e) => this.keepLimits(c.tool, e));
    driver.on('text', now((e) => this.text(c, e)));
    driver.on('step', now((e) => this.step(c, e)));
    driver.on('ask', now((e) => { c.items.push({ id: e.id, type: 'ask', at: Date.now(), kind: e.kind, title: e.title, detail: e.detail?.slice(0, 4000), always: e.always }); this.set(c, 'asking'); }));
    driver.on('done', now(() => this.done(c)));
    driver.on('problem', now((e) => { if (c.stopped) this.done(c); else this.problem(c, e); }));
    driver.on('end', now((reason) => { c.driver = null; if (c.stopped) this.done(c); else if (['working', 'asking'].includes(c.state)) this.problem(c, { text: reason || 'The agent stopped unexpectedly.', signIn: false }); }));
    try { await this.oneByOne(c.tool, () => driver.start()); } catch (err) {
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

  /** Programs of one kind start one after another: on their first start they set up their own files, and two at once collide. */
  oneByOne(tool, start) {
    this.starts ??= new Map();
    const next = (this.starts.get(tool) ?? Promise.resolve()).catch(() => {}).then(start);
    this.starts.set(tool, next);
    return next;
  }

  text(c, { id, delta }) {
    let last = c.items.at(-1);
    if (last?.type !== 'said' || last.id !== id) { last = { id, type: 'said', at: Date.now(), text: '' }; c.items.push(last); }
    last.text += delta;
    this.changed(c);
  }
  step(c, { id, ...change }) {
    this.report(c);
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
    this.used(c.tool, { turns: 1 });
    for (const i of c.items) if (i.type === 'steps') for (const s of i.list) if (s.status === 'working') s.status = 'done';
    const from = c.items.findLastIndex((i) => i.posted || i.type === 'turn');
    const said = c.items.slice(from + 1).filter((i) => i.type === 'said' && i.text.trim());
    const last = said.at(-1);
    const turn = { id: `t${Date.now()}`, type: 'turn', at: Date.now(), stopped: c.stopped || undefined };
    c.items.push(turn);
    this.close(c, { job: c.current?.job, run: c.run, status: c.stopped ? 'stopped' : 'done', reply: last?.text.trim() ?? '', steps: this.doing(c), seconds: (Date.now() - c.turnAt) / 1000, since: c.turnAt })
      .then((made) => { if (made.length) { turn.files = made.slice(0, 12); this.changed(c); } }, (err) => console.error('Could not share the results:', err));
    if (last) { last.posted = true; this.call(this.server(c), 'agent', 'comment', { brief: c.task, text: last.text.trim().slice(0, MAX_POST) }, c.token).then(({ id }) => { last.comment = id; this.changed(c); }, () => {}); }
    c.current = null;
    this.remember();
    this.set(c, 'idle');
    if (c.stale) { c.stale = false; this.restart(c); }
    this.emit('finished', { id: c.id, text: last?.text ?? '' });
    const next = c.queue.shift();
    if (next) this.deliver(c, next.text, next.files, next);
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
    if (signIn) { // the message is sent again after signing in
      this.close(c, { run: c.run, status: 'stopped', reply: '', steps: [], seconds: 0, since: Infinity }).catch(() => {});
      c.run = null;
      return;
    }
    this.emit('finished', { id: c.id, text });
    this.close(c, { job: c.current?.job, run: c.run, status: 'failed', reply: text, steps: this.doing(c), seconds: (Date.now() - (c.turnAt ?? Date.now())) / 1000, since: Infinity }).catch(() => {});
    if (c.current?.job) c.current = null; // whoever asked decides whether to try again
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
    if (c.state === 'signin') { this.waiters?.get(c.current?.job)?.({ ok: false, text: `${agentTool(c.tool).name} still has to be set up.`, outputs: [] }); c.current = null; this.remember(); this.set(c, 'idle'); return; }
    if (!c.driver) return;
    c.driver.stop();
    const { driver } = c;
    setTimeout(() => { if (c.driver === driver && ['working', 'asking', 'starting'].includes(c.state)) driver.close(); }, 5000).unref();
  }

  /** Tries the message again that could not be answered. */
  retry(id) {
    const c = this.get(id);
    const again = c.current ?? c.queue.shift();
    if (again && !c.driver) { c.state = 'idle'; this.deliver(c, again.text, again.files, again); }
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
    this.waiters?.get(c.current?.job)?.({ ok: false, text: 'The agent was taken off the task.', outputs: [] });
    this.all.delete(id);
    c.state = 'idle';
    this.beat(c);
    c.driver?.close();
    fs.rmSync(this.file(id), { force: true });
    this.relays.delete(`${c.team}/${c.task}`);
    this.remember();
    this.emit('list', this.list());
  }
  /** A change of settings takes effect with the next message. The conversation itself goes on. */
  restart(c) { if (c.state === 'idle') { c.driver?.close(); c.driver = null; } else c.stale = true; }
  adjust(id, { mode, model, effort }) {
    const c = this.get(id);
    if (mode !== undefined) { if (!['ask', 'folder', 'read'].includes(mode)) throw new Error('Unknown choice.'); c.mode = mode; }
    if (model !== undefined) c.model = model || undefined;
    if (effort !== undefined) c.effort = effort || undefined;
    this.restart(c);
    this.remember();
    this.changed(c);
  }

  // ---- what a tool offers ---------------------------------------------------

  /** Models the person's account could not use today. They are tried again tomorrow, because makers open them step by step. */
  avoid(tool) { return Object.entries(this.memory.load().refused?.[tool] ?? {}).filter(([, at]) => Date.now() - at < 86_400_000).map(([model]) => model); }
  keepOptions(tool, o) { if (o.models?.length) this.memory.save({ toolOptions: { ...this.memory.load().toolOptions, [tool]: { ...o, at: Date.now() } } }); }
  /** Models and levels of effort, as the program itself lists them. Remembered for a day. */
  async options(id) {
    const known = this.memory.load().toolOptions?.[id];
    if (known && Date.now() - known.at < 86_400_000) return known;
    const tool = agentTool(id);
    const bin = await this.setup.bin(id);
    if (!bin) return known ?? { models: [], efforts: [] };
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-look-'));
    try {
      const o = await driverFor(tool).options({ bin, args: Array.isArray(tool.talk) ? tool.talk : [], cwd, env: { ...await this.setup.env(), ...this.setup.keyFor?.(id) }, version: this.version });
      this.keepOptions(id, o);
      return o;
    } catch { return known ?? { models: [], efforts: [] }; } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  }

  // ---- what the agents here use ----------------------------------------------

  /** Adds to today's count. It stays on this Mac: how much of a plan somebody uses is nobody else's business. */
  used(tool, more) {
    const all = this.memory.load().usage ?? {};
    const today = new Date().toLocaleDateString('sv');
    const days = Object.fromEntries(Object.entries(all[tool]?.days ?? {}).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 31));
    const { currency = days[today]?.currency, ...counts } = more;
    // Two currencies cannot be added up, so a cost in another one is left out.
    if (counts.cost && days[today]?.cost && days[today].currency !== currency) delete counts.cost;
    const sum = { ...days[today] };
    for (const [k, v] of Object.entries(counts)) sum[k] = (sum[k] ?? 0) + v;
    this.memory.save({ usage: { ...all, [tool]: { ...all[tool], days: { ...days, [today]: { ...sum, ...(sum.cost && { currency: days[today]?.cost ? days[today].currency : currency }) } } } } });
  }
  keepLimits(tool, limits) { const all = this.memory.load().usage ?? {}; this.memory.save({ usage: { ...all, [tool]: { ...all[tool], limits: { ...limits, at: Date.now() } } } }); }

  /**
   * For every agent that is ready: the last seven days, and how much of the plan is used if its program can tell.
   * `fresh` asks the programs again, which costs nothing, but takes a few seconds.
   */
  async usage({ tools, fresh }) {
    const ready = tools.filter((t) => !t.needs);
    if (fresh) await Promise.all(ready.map((t) => this.lookAtLimits(t)));
    const all = this.memory.load().usage ?? {};
    const from = (back) => new Date(Date.now() - back * 86_400_000).toLocaleDateString('sv');
    const add = (days) => {
      const { currency } = days.find((d) => d.cost) ?? {};
      return days.reduce((s, d) => ({ turns: s.turns + (d.turns ?? 0), in: s.in + (d.in ?? 0), cached: s.cached + (d.cached ?? 0), out: s.out + (d.out ?? 0), cost: s.cost + (d.currency === currency ? d.cost ?? 0 : 0), currency }), { turns: 0, in: 0, cached: 0, out: 0, cost: 0, currency });
    };
    return Object.fromEntries(ready.map((t) => {
      const { days = {}, limits } = all[t.id] ?? {};
      const windows = (limits?.windows ?? []).map((w) => (w.resets && w.resets < Date.now() ? { ...w, used: 0, resets: null } : w));
      return [t.id, { byKey: Boolean(t.byKey), tells: Boolean(driverFor(agentTool(t.id)).limits), limits: limits && !t.byKey ? { ...limits, windows } : null, today: add([days[from(0)] ?? {}]), week: add(Object.entries(days).filter(([d]) => d > from(7)).map(([, d]) => d)) }];
    }));
  }
  async lookAtLimits({ id, byKey }) {
    const tool = agentTool(id), Driver = driverFor(tool);
    if (byKey || !Driver.limits || Date.now() - (this.memory.load().usage?.[id]?.limits?.at ?? 0) < 120_000) return;
    this.looks ??= new Map();
    if (!this.looks.has(id)) {
      this.looks.set(id, (async () => {
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-look-'));
        try { this.keepLimits(id, await Driver.limits({ bin: await this.setup.bin(id), args: [], cwd, env: await this.setup.env(), version: this.version })); } catch { /* the last numbers stay, with their time */ } finally { this.looks.delete(id); fs.rmSync(cwd, { recursive: true, force: true }); }
      })());
    }
    await this.looks.get(id);
  }

  // ---- Claude Code's permission questions ----------------------------------

  /** Claude Code asks a tool of ours before it does something it may not. It is only reachable from this Mac, with a key. */
  async config(c, url, plugins = []) {
    if (c.tool !== 'claude') return null;
    if (!this.guard) {
      this.guardKey = randomUUID() + randomUUID();
      this.guard = http.createServer((req, res) => this.permission(req, res));
      await new Promise((resolve) => { this.guard.listen(0, '127.0.0.1', resolve); });
      this.guard.unref();
    }
    const at = path.join(this.dir, `${c.id}.mcp`);
    fs.writeFileSync(at, JSON.stringify({ mcpServers: {
      ...Object.fromEntries(plugins.map((p) => [p.name, p.url ? { type: 'http', url: p.url, headers: p.headers } : { command: p.command, args: p.args, env: p.env }])),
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
    const same = sameAgain(args.tool_name, args.input, c.driver.cwd);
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
