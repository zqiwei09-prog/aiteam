// Runs agent tools on this Mac, each in its own terminal. Only this window can start or type into them:
// neither the team's server nor teammates have a way in.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AGENTS, agentTool, firstMessage } from './agents.js';

const run = promisify(execFile);
const SCROLLBACK = 1_000_000; // characters kept so a reloaded window can show the terminal again
const QUIET_MS = 2_000; // tools redraw constantly while they work, and stop when it is the person's turn
const ECHO_MS = 400; // output right after a key press is the person's own typing
const BEAT_MS = 60_000;
const MAX_DIFF = 600_000;

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'task';
const shell = () => (/\/(zsh|bash)$/.test(process.env.SHELL ?? '') ? process.env.SHELL : '/bin/zsh');

/** Runs a program the way the person's own terminal would, so it finds the same tools and settings. */
const inShell = (args) => [shell(), ['-lic', 'exec "$@"', 'aiteam', ...args]];

export class Sessions extends EventEmitter {
  /**
   * `team()` returns { key, url, token, name } of the team on screen; `proxy()` the Mac's proxy variables;
   * `memory` loads and saves what survives a restart; `command` starts the `aiteam` command.
   */
  constructor({ dir, team, proxy, memory, command }) {
    super();
    Object.assign(this, { dir, team, proxy, memory, command });
    this.all = new Map();
    for (const s of memory.load().sessions ?? []) this.all.set(s.id, { ...s, state: 'ended', buffer: '' });
    this.timer = setInterval(() => this.watch(), 500);
    this.timer.unref();
  }

  // ---- finding tools -------------------------------------------------------

  async tools() {
    const probe = AGENTS.map((a) => `printf '%s\\n' "@@${a.id}=$(command -v ${a.bin} 2>/dev/null)"`).join('; ');
    let found = '';
    try { found = (await run(shell(), ['-lic', probe], { env: this.baseEnv(), timeout: 15_000 })).stdout; } catch (err) { found = err.stdout ?? ''; }
    this.paths = Object.fromEntries(AGENTS.map((a) => {
      const line = new RegExp(`^@@${a.id}=(/.+)$`, 'm').exec(found)?.[1];
      return [a.id, line ?? a.also.find((p) => fs.existsSync(p)) ?? null];
    }));
    return AGENTS.map((a) => ({ id: a.id, name: a.name, short: a.short, maker: a.maker, installed: Boolean(this.paths[a.id]), install: a.install, once: Boolean(a.once) }));
  }

  baseEnv() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_|CLAUDE|AITEAM_|NODE_OPTIONS$|__CF)/.test(k)));
    // Apps opened from the Finder have no language set, which breaks everything but plain English text.
    if (!/utf-?8/i.test(env.LC_ALL ?? env.LC_CTYPE ?? env.LANG ?? '')) env.LANG = 'en_US.UTF-8';
    return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'AIteam' };
  }

  // ---- the team's side -----------------------------------------------------

  async call(team, side, action, body, token = team.token) {
    const res = await fetch(`${team.url}/api/${side}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    const out = await res.json();
    if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
    return out;
  }

  /** Every session gets an agent of its own, so the team can tell two of the same tool apart. Free ones are reused. */
  async identity(team, tool, owner) {
    const { identities = {} } = this.memory.load();
    const known = identities[team.key] ?? [];
    const busy = new Set([...this.all.values()].filter((s) => s.state !== 'ended').map((s) => s.agent));
    for (const who of known.filter((k) => k.tool === tool.id && !busy.has(k.id) && !this.reserved.has(k.id))) {
      this.reserved.add(who.id);
      try { await this.call(team, 'agent', 'beat', { state: 'starting' }, who.token); return who; } catch (err) {
        this.reserved.delete(who.id);
        if (err.status === 404) return who; // the host runs an older AIteam that has no "beat"
        if (err.status !== 401) throw err;
      }
    }
    const base = `${owner.split(' ')[0]}’s ${tool.short}`;
    for (let n = 1; n < 30; n += 1) {
      const name = n === 1 ? base : `${base} ${n}`;
      try {
        const { id, token } = await this.call(team, 'human', 'connect', { name, client: tool.name });
        const who = { id, token, tool: tool.id, name };
        const now = this.memory.load().identities ?? {};
        this.memory.save({ identities: { ...now, [team.key]: [...(now[team.key] ?? []), who] } });
        this.reserved.add(id);
        return who;
      } catch (err) { if (err.status !== 409) throw err; }
    }
    throw new Error('Too many agents of this kind are connected already.');
  }
  reserved = new Set();

  beat(s, state) {
    if (!s.token) return;
    s.beatAt = Date.now();
    this.call(s.team, 'agent', 'beat', { state }, s.token).catch(() => {}); // the team page only loses a detail
  }

  // ---- folders and separate copies -----------------------------------------

  async git(folder, ...args) { return (await run('/usr/bin/git', ['-C', folder, ...args], { maxBuffer: 20_000_000, timeout: 30_000 })).stdout.trim(); }

  /** What AIteam knows about a folder before starting work in it. */
  async folder(p) {
    if (!p || !fs.existsSync(p)) return null;
    let git = false, dirty = false;
    try { await this.git(p, 'rev-parse', '--verify', 'HEAD'); git = true; dirty = Boolean(await this.git(p, 'status', '--porcelain')); } catch { /* not a repository, or an empty one */ }
    return { path: p, name: path.basename(p), git, dirty, busy: [...this.all.values()].some((s) => s.state !== 'ended' && s.folder === p && s.tool) };
  }

  async copy(folder, title, tool) {
    const top = await this.git(folder, 'rev-parse', '--show-toplevel');
    const base = await this.git(folder, 'rev-parse', 'HEAD');
    const root = path.join(os.homedir(), 'AIteam', 'copies');
    fs.mkdirSync(root, { recursive: true });
    const name = `${slug(title)}-${tool.id}`;
    for (let n = 1; n < 50; n += 1) {
      const tail = n === 1 ? name : `${name}-${n}`;
      const at = path.join(root, `${path.basename(top)}-${tail}`);
      const branch = `aiteam/${tail}`;
      if (fs.existsSync(at) || await this.git(top, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => '')) continue;
      await this.git(top, 'worktree', 'add', '-b', branch, at, base);
      return { folder: path.join(at, path.relative(top, fs.realpathSync(folder))), copy: { at, branch, base, of: top } };
    }
    throw new Error('Could not make a separate copy of this folder.');
  }

  /** Removes a separate copy only if nothing would be lost. Returns where it is if it was kept. */
  async dropCopy({ copy }) {
    if (!copy || !fs.existsSync(copy.at)) return null;
    const changed = await this.git(copy.at, 'status', '--porcelain');
    const commits = await this.git(copy.at, 'rev-list', '--count', `${copy.base}..HEAD`);
    if (changed || commits !== '0') return copy;
    await this.git(copy.of, 'worktree', 'remove', copy.at);
    await this.git(copy.of, 'branch', '-d', copy.branch).catch(() => {});
    return null;
  }

  /** What changed in the folder since the session started, as text. */
  async changes(id) {
    const s = this.get(id);
    try {
      const base = s.copy?.base ?? 'HEAD';
      const diff = await this.git(s.folder, 'diff', '--no-color', '--no-ext-diff', base, '--', '.');
      const fresh = (await this.git(s.folder, 'ls-files', '--others', '--exclude-standard', '-z')).split('\0').filter(Boolean);
      const added = fresh.slice(0, 200).map((f) => {
        const full = path.join(s.folder, f);
        const { size } = fs.lstatSync(full);
        const text = size < 100_000 && fs.lstatSync(full).isFile() ? fs.readFileSync(full) : null;
        return { file: f, lines: text && !text.includes(0) ? text.toString('utf8').replace(/\n$/, '').split('\n') : null };
      });
      return { git: true, diff: diff.slice(0, MAX_DIFF), cut: diff.length > MAX_DIFF, added, branch: s.copy?.branch ?? null };
    } catch { return { git: false }; }
  }

  // ---- sessions ------------------------------------------------------------

  get(id) {
    const s = this.all.get(id);
    if (!s) throw new Error('This terminal is closed.');
    return s;
  }

  list() {
    return [...this.all.values()].map(({ id, kind, tool, name, task, team, agent, state, since, folder, copy, typed, asked, exit }) => ({
      id, kind, tool, name, task, team: team?.key ?? null, agent, state, since, folder, copy: copy && { at: copy.at, branch: copy.branch }, typed: Boolean(typed && !asked), resumable: Boolean(tool && agentTool(tool).resume), exit,
    }));
  }
  changed() { this.emit('list', this.list()); }
  remember() {
    // Without the person's own token: a session only ever needs its agent's.
    const keep = [...this.all.values()].filter((s) => s.kind === 'agent').map(({ id, kind, tool, name, task, team: { key, url, name: teamName }, agent, token, since, folder, copy, conversation, asked, message }) => ({ id, kind, tool, name, task, team: { key, url, name: teamName }, agent, token, since, folder, copy, conversation, asked, message }));
    this.memory.save({ sessions: keep });
  }

  /** Starts one tool on a task. */
  async start({ tool: toolId, task, title, owner, folder, separate, note }) {
    const tool = agentTool(toolId);
    const team = this.team();
    if (!this.paths) await this.tools();
    if (!this.paths[tool.id]) throw new Error(`${tool.name} is not installed on this Mac.`);
    if (!fs.existsSync(folder)) throw new Error('This folder no longer exists. Choose another one.');
    const who = await this.identity(team, tool, owner);
    try {
      const place = separate ? await this.copy(folder, title, tool) : { folder };
      const s = { id: `s${randomUUID().slice(0, 8)}`, kind: 'agent', tool: tool.id, name: who.name, task, team, agent: who.id, token: who.token, ...place, conversation: randomUUID(), typed: tool.typed,
        message: firstMessage(tool, { me: who.name, owner, team: team.name, brief: task, title, note }) };
      await this.open(s, tool.start);
      this.call(team, 'agent', 'checkin', { brief: task, doing: `Starting on “${title}”`.slice(0, 280) }, who.token).catch(() => {});
      return s.id;
    } finally { this.reserved.delete(who.id); }
  }

  /** Opens a tool again where it left off. */
  async reopen(id) {
    const s = this.get(id);
    const tool = agentTool(s.tool);
    if (s.state !== 'ended' || !tool.resume) return;
    if (!this.paths) await this.tools();
    if (!fs.existsSync(s.folder)) throw new Error('The folder of this session no longer exists.');
    s.message ??= '';
    s.team = { ...s.team, ...(this.team().key === s.team.key ? this.team() : {}) };
    await this.open(s, tool.resume);
  }

  /** Runs a tool's own installer, or a plain terminal, where the person can watch and answer. */
  async terminal({ install, folder, task }) {
    const tool = install && agentTool(install);
    const s = { id: `s${randomUUID().slice(0, 8)}`, kind: tool ? 'install' : 'shell', name: tool ? `Install ${tool.name}` : 'Terminal', installs: tool?.id, task: task ?? null, team: this.team(), folder: folder ?? os.homedir() };
    const node = tool?.install.startsWith('npm ') ? 'command -v npm >/dev/null || { echo "This tool needs Node.js. Install it from https://nodejs.org, then try again."; exit 1; }; ' : '';
    await this.open(s, null, tool ? ['/bin/bash', '-c', `set -o pipefail; ${node}echo ${JSON.stringify(`$ ${tool.install}`)}; echo; ${tool.install}`] : [shell(), '-il']);
    return s.id;
  }

  async open(s, args, command) {
    const { spawn } = (await import('node-pty')).default;
    const files = path.join(this.dir, s.id);
    const tool = s.tool && agentTool(s.tool);
    let env = { ...await this.proxy(), ...this.baseEnv() };
    if (tool) {
      const c = { url: `${s.team.url}/mcp`, token: s.token, prompt: s.message, conversation: s.conversation, file: (name) => path.join(files, name) };
      fs.mkdirSync(files, { recursive: true, mode: 0o700 });
      for (const [name, content] of Object.entries(tool.files?.(c) ?? {})) fs.writeFileSync(c.file(name), JSON.stringify(content), { mode: 0o600 });
      env = { ...env, ...tool.env?.(c), AITEAM_URL: s.team.url, AITEAM_TOKEN: s.token, AITEAM_BRIEF: s.task, AITEAM_BIN: this.shim() };
      command = [this.paths[tool.id], ...args(c)];
    }
    // The shell may set its own search path, so ours is added after it has started.
    const [file, argv] = tool ? [shell(), ['-lic', 'export PATH="$AITEAM_BIN:$PATH"; exec "$@"', 'aiteam', ...command]] : inShell(command);
    s.pty = spawn(file, argv, { name: 'xterm-256color', cols: s.cols ?? 100, rows: s.rows ?? 30, cwd: s.folder, env });
    Object.assign(s, { state: 'working', since: Date.now(), startedAt: Date.now(), heardAt: Date.now(), typedAt: 0, buffer: '', exit: undefined });
    this.all.set(s.id, s);
    const { pty } = s;
    pty.onData((data) => {
      s.buffer = (s.buffer + data).slice(-SCROLLBACK);
      if (Date.now() - s.typedAt > ECHO_MS) s.heardAt = Date.now();
      this.emit('data', s.id, data);
    });
    pty.onExit(({ exitCode }) => {
      if (s.pty !== pty) return;
      s.pty = null;
      s.exit = exitCode;
      this.setState(s, 'ended');
      fs.rmSync(files, { recursive: true, force: true }); // it held a copy of the agent's token
      if (s.kind === 'install') this.emit('installed', s.installs);
    });
    this.remember();
    this.changed();
  }

  /** A folder with the `aiteam` command, put first in the search path of every session. */
  shim() {
    const bin = path.join(this.dir, 'bin');
    fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
    const quoted = this.command.map((c) => `'${c.replaceAll("'", "'\\''")}'`).join(' ');
    fs.writeFileSync(path.join(bin, 'aiteam'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quoted} "$@"\n`, { mode: 0o755 });
    return bin;
  }

  setState(s, state) {
    if (s.state === state) return;
    const worked = s.state === 'working' ? Date.now() - s.since : 0;
    Object.assign(s, { state, since: Date.now() });
    this.beat(s, { working: 'working', waiting: 'your_turn', ended: 'stopped' }[state]);
    if (state === 'waiting' && worked > 6_000) this.emit('turn', s.id);
    this.changed();
  }

  watch() {
    for (const s of this.all.values()) {
      if (!s.pty) continue;
      this.setState(s, Date.now() - s.heardAt > QUIET_MS ? 'waiting' : 'working');
      if (Date.now() - (s.beatAt ?? 0) > BEAT_MS) this.beat(s, s.state === 'waiting' ? 'your_turn' : 'working');
    }
  }

  attach(id) { return this.get(id).buffer; }
  write(id, data) {
    const s = this.all.get(id);
    if (!s?.pty) return;
    s.typedAt = Date.now();
    s.pty.write(data);
  }
  resize(id, cols, rows) {
    const s = this.all.get(id);
    if (!s || !(cols > 1 && rows > 1 && cols < 1000 && rows < 1000)) return;
    Object.assign(s, { cols, rows });
    s.typedAt = Date.now(); // the redraw that follows is not work
    s.pty?.resize(cols, rows);
  }

  /** Types the task into tools that cannot take it when they start. */
  sendTask(id) {
    const s = this.get(id);
    if (!s.pty) return;
    s.pty.write(`\x1b[200~${s.message}\x1b[201~`);
    setTimeout(() => s.pty?.write('\r'), 300);
    s.asked = true;
    this.remember();
    this.changed();
  }

  stop(id) { this.get(id).pty?.kill('SIGHUP'); }

  /** Ends a session and forgets it. Work in a separate copy is kept unless there is none. */
  async close(id) {
    const s = this.get(id);
    const { pty } = s;
    if (pty) {
      const gone = new Promise((resolve) => { pty.onExit(resolve); setTimeout(resolve, 3000); });
      pty.kill('SIGHUP');
      await gone;
    }
    const kept = await this.dropCopy(s).catch(() => s.copy);
    this.all.delete(id);
    this.remember();
    this.changed();
    return kept ? { at: kept.at, branch: kept.branch } : null;
  }

  running() { return [...this.all.values()].filter((s) => s.pty && s.kind === 'agent'); }
  end() {
    clearInterval(this.timer);
    for (const s of this.all.values()) { if (s.pty) { this.beat(s, 'stopped'); s.pty.kill('SIGHUP'); } }
  }
}
