// Finds agents on this Mac, installs missing ones with the vendor's own installer, and helps the person sign in.
// Sign-in always happens on the vendor's page. AIteam never sees passwords or keys.
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';
import { proxyFromEnv } from '../src/proxy.js';
import { AGENTS, agentTool } from './agents.js';
import { WINDOWS, command, findProgram, powershell, windowsPath, withPath } from './platform.js';

const run = promisify(execFile);
const askProgram = (bin, args, options) => { const [file, all] = command(bin, args, options); return run(file, all, { ...options, windowsHide: true }); };
const SCREEN = 400_000;
const OURS = /^(ELECTRON_|CLAUDE|AITEAM_|NODE_OPTIONS$)/;
const shell = () => (/\/(zsh|bash)$/.test(process.env.SHELL ?? '') ? process.env.SHELL : '/bin/zsh');
const plain = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b[[(][0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

const PROXY = /^(https?|all)_proxy$/i;
/** Is somebody there? Only asked about proxies on this Mac, which are gone when their app is closed or changed its port. */
const answers = (proxy) => new Promise((resolve) => {
  if (!proxy || !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/.test(proxy.host)) { resolve(Boolean(proxy)); return; }
  const s = net.connect(proxy.port, proxy.host);
  const done = (is) => { s.destroy(); resolve(is); };
  s.setTimeout(1000, () => done(false)).once('connect', () => done(true)).once('error', () => done(false));
});

export class Setup extends EventEmitter {
  /** `keys` holds API keys people entered here, by agent: { get(id), set(id, value) }. */
  constructor({ proxy, keys }) { super(); this.proxy = proxy; this.keys = keys; this.paths = {}; this.jobs = new Map(); }

  /** The environment of the person's own terminal, so agents find the same programs and settings. */
  async env() {
    if (!this.shellEnv && WINDOWS) this.shellEnv = withPath(Object.fromEntries(Object.entries(process.env).filter(([k]) => !OURS.test(k))), await windowsPath());
    if (!this.shellEnv) {
      const mark = '@@AITEAM@@';
      const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OURS.test(k)));
      let out = '';
      try { out = (await run(shell(), ['-lic', `printf '${mark}'; /usr/bin/env -0`], { env: base, timeout: 15_000, maxBuffer: 5_000_000 })).stdout; } catch (err) { out = err.stdout ?? ''; }
      const pairs = out.slice(out.indexOf(mark) + mark.length).split('\0').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]);
      this.shellEnv = out.includes(mark) ? { ...base, ...Object.fromEntries(pairs) } : base;
    }
    const mac = await this.proxy();
    let own = this.shellEnv;
    const told = proxyFromEnv(own);
    // A proxy named in the terminal's settings can be out of date. The Mac's own one takes its place only if it works:
    // going out without any proxy would be a surprise for somebody who set one up.
    if (told && !await answers(told) && await answers(proxyFromEnv(mac))) own = Object.fromEntries(Object.entries(own).filter(([k]) => !PROXY.test(k)));
    const env = { ...(told && own === this.shellEnv ? Object.fromEntries(Object.entries(mac).filter(([k]) => !PROXY.test(k))) : mac), ...own };
    // Apps opened from the Finder have no language set, which breaks everything but plain English text.
    if (!WINDOWS && !/utf-?8/i.test(env.LC_ALL ?? env.LC_CTYPE ?? env.LANG ?? '')) env.LANG = 'en_US.UTF-8';
    return env;
  }

  /** The API key a person entered for an agent, as the variable its program reads. */
  keyFor(id) { const { key } = agentTool(id); const value = key && this.keys?.get(id); return value ? { [key.env]: value } : {}; }
  setKey(id, value) {
    if (!agentTool(id).key) throw new Error('This agent has no API key.');
    this.keys.set(id, String(value ?? '').trim());
    if (value) { this.jobs.set(id, { kind: 'signin', state: 'done', screen: '' }); this.report(id); this.jobs.delete(id); }
  }

  find(tool, env) {
    return findProgram(tool.bin, env, tool.also);
  }

  /** What each agent still needs: "install", "signin", or nothing. Some only tell once a conversation starts. */
  async list() {
    const env = await this.env();
    return Promise.all(AGENTS.map(async (tool) => {
      const bin = this.find(tool, env);
      this.paths[tool.id] = bin;
      let needs = bin ? null : 'install';
      // Paid by use with a key, not from the plan of one person. Only such an agent may work for a whole team.
      let byKey = Boolean(tool.key && (this.keys?.get(tool.id) || env[tool.key.env]));
      if (bin && tool.signedIn) {
        const { out, code } = await askProgram(bin, tool.signedIn.args, { env, timeout: 12_000 }).then((r) => ({ out: r.stdout + r.stderr, code: 0 }), (err) => ({ out: `${err.stdout ?? ''}${err.stderr ?? ''}`, code: err.code ?? 1 }));
        byKey ||= Boolean(tool.signedIn.byKey?.(out));
        try { if (!tool.signedIn.read(out, code) && !hasKey(tool, env) && !this.keys?.get(tool.id)) needs = 'signin'; } catch { /* unclear: the conversation will tell */ }
      }
      return { id: tool.id, name: tool.name, product: tool.product, maker: tool.maker, hands: Boolean(tool.hands), needs, byKey, key: tool.key ? { page: tool.key.page, only: !tool.login && !tool.method, saved: Boolean(this.keys?.get(tool.id)) } : null };
    }));
  }

  async bin(id) {
    const tool = agentTool(id);
    this.paths[id] ||= this.find(tool, await this.env());
    return this.paths[id];
  }

  // ---- installing and signing in -------------------------------------------

  job(id) { const j = this.jobs.get(id); return j && { tool: id, kind: j.kind, state: j.state, link: j.link, code: j.code, wantsCode: j.wantsCode, hands: j.hands, message: j.message }; }
  report(id) { this.emit('job', this.job(id)); }

  async install(id) {
    const tool = agentTool(id);
    if (tool.install.startsWith('npm ')) {
      const env = await this.env();
      if (!this.find({ bin: 'npm', also: [] }, env)) {
        this.jobs.set(id, { kind: 'install', state: 'failed', message: `${tool.product} needs Node.js. Install it from nodejs.org, then try again.`, screen: '' });
        this.report(id);
        return;
      }
    }
    await this.start(id, 'install', WINDOWS ? powershell(tool.install) : ['/bin/bash', ['-c', `set -o pipefail; ${tool.install}`]]);
  }

  async signIn(id) {
    const tool = agentTool(id);
    const bin = await this.bin(id);
    if (!bin) { await this.install(id); return; }
    if (!tool.login && !tool.method) { this.jobs.set(id, { kind: 'key', state: 'waiting', screen: '' }); this.report(id); return; } // the window asks for the key
    if (tool.method) { this.emit('method', id); return; } // started through a conversation, see chats.js
    await this.start(id, 'signin', [bin, tool.login], tool.hands);
  }

  async start(id, kind, [bin, given], hands = false) {
    this.cancel(id);
    const env = await this.env();
    const [file, args] = command(bin, given, { env });
    const { spawn } = (await import('node-pty')).default;
    const pty = spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: os.homedir(), env: { ...env, TERM: 'xterm-256color' } });
    const job = { kind, state: 'running', screen: '', hands, pty };
    this.jobs.set(id, job);
    this.report(id);
    pty.onData((data) => {
      job.screen = (job.screen + data).slice(-SCREEN);
      this.emit('screen', id, data);
      if (kind !== 'signin' || hands) return;
      const text = plain(job.screen);
      const link = /https:\/\/[^\s"'<>│]+/.exec(text)?.[0];
      const code = /\b(?:[A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(text.replace(/https:\S+/g, ''))?.[0];
      const wantsCode = /paste (the |your )?(authorization )?code|enter (the )?(authorization )?code/i.test(text);
      if (link !== job.link || code !== job.code || wantsCode !== job.wantsCode) { Object.assign(job, { link, code, wantsCode }); this.report(id); }
    });
    pty.onExit(async ({ exitCode }) => {
      if (this.jobs.get(id) !== job) return;
      job.pty = null;
      this.shellEnv = null; // installers change the search path
      // Some installers for Windows end with a code of a harmless step on the way.
      if (WINDOWS && kind === 'install' && exitCode !== 0 && this.find(agentTool(id), await this.env())) exitCode = 0;
      const last = plain(job.screen).split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ').slice(-300);
      Object.assign(job, exitCode === 0 ? { state: 'done' } : { state: 'failed', message: last || 'It stopped without saying why.' });
      this.report(id);
    });
  }

  cancel(id) { const j = this.jobs.get(id); this.jobs.delete(id); if (WINDOWS) j?.pty?.kill(); else j?.pty?.kill('SIGHUP'); }
  screen(id) { return this.jobs.get(id)?.screen ?? ''; }
  type(id, data) { this.jobs.get(id)?.pty?.write(data); }
  size(id, cols, rows) { if (cols > 1 && rows > 1 && cols < 1000 && rows < 1000) this.jobs.get(id)?.pty?.resize(cols, rows); }
  end() { for (const id of [...this.jobs.keys()]) this.cancel(id); }
}

/** People who use an API key instead of a sign-in are ready too. */
const hasKey = (tool, env) => Boolean({ claude: env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN, codex: env.OPENAI_API_KEY }[tool.id]);
