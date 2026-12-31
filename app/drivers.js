// Holds a conversation with an agent program. Every driver has the same few methods and reports the same events:
//   session {id}          the conversation can be continued later with this id
//   model {name}          which model answers
//   options {models, efforts, model, effort}   what the person can choose, as [{id, name, about}]
//   text {id, delta}      part of a message to the person; a new id starts a new message
//   step {id, title, kind, status, detail}   something the agent does: read, edit, run, search, think, other
//   ask {id, title, detail, kind, always}    needs the person's permission; answer with respond()
//   usage {in, cached, out, cost, currency}   what was used since the last time; cost is the program's own estimate
//   limits {plan, windows}   how much of the plan is used, as [{minutes, name, used, resets}]; used is 0 to 100
//   done {}               the agent has finished its turn
//   problem {text, signIn}  the turn failed; signIn is true when the person has to sign in first
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { TOOLS } from '../src/mcp.js';
import { WINDOWS, endAll, start } from './platform.js';

const SIGN_IN = /not logged in|log ?in|authenticat|sign ?in|unauthorized|api key|\b401\b|credential/i;
const NO_MODEL = /model_not_found|model_not_in_accessible_catalog|model\b.*\b(?:is not supported when using|does not exist or you do not have access)/i;
const NO_LINE = /ECONNREFUSED|ConnectionRefused|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNRESET|ERR_PROXY/i;
const short = (s, n = 160) => { const one = String(s ?? '').replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n)}…` : one; };

/** Where a path really leads, also when the file is not there yet. A link inside a folder must not open the way out of it. */
export const real = (at) => { try { return fs.realpathSync(at); } catch { const up = path.dirname(at); return up === at ? at : path.join(real(up), path.basename(at)); } };

/** Turns what a program reports into something a person can act on. `env` is what the program was started with. */
export function explain(message, env = {}) {
  let text = String(message ?? '').trim();
  // Some programs pass on the answer of their service as it came.
  try { const e = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); const inner = e.error?.message ?? e.message ?? e.detail; if (typeof inner === 'string' && inner) text = inner; } catch { /* plain words */ }
  const cause = NO_LINE.exec(message ?? '')?.[0];
  if (!cause) return text;
  const at = env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy;
  return at && URL.canParse(at) ? `The agent cannot reach its service through the proxy ${new URL(at).host}. Open your proxy app, check that it is connected, then try again. (${cause})`
    : `The agent cannot reach its service. Check the internet connection, and open your proxy app if you need one, then try again. (${cause})`;
}

/** A program that reads and writes one JSON message per line. */
class Program extends EventEmitter {
  constructor({ command, args, cwd, env }) {
    super();
    this.waiting = new Map();
    this.count = 0;
    this.errors = '';
    this.child = start(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.on('error', (err) => this.end(err.message));
    this.child.stdin.on('error', () => {}); // it has quit; "close" says so
    this.child.stderr.on('data', (d) => { this.errors = (this.errors + d).slice(-4000); });
    this.child.on('close', () => this.end(this.errors));
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; } // some tools print notices between messages
      this.emit('message', message);
    });
  }

  end(reason) {
    if (this.ended) return;
    this.ended = true;
    for (const { reject } of this.waiting.values()) reject(new Error(short(reason, 400) || 'The agent stopped.'));
    this.waiting.clear();
    this.emit('end', short(reason, 400));
  }

  write(message) { if (!this.ended) this.child.stdin.write(`${JSON.stringify(message)}\n`); }

  /** JSON-RPC, as spoken by Codex and by every Agent Client Protocol tool. */
  call(method, params) {
    if (this.ended) return Promise.reject(new Error('The agent stopped.'));
    this.count += 1;
    const id = this.count;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.write({ jsonrpc: '2.0', id, method, params }); });
  }
  /** Returns true if the message was the answer to a call. */
  settle(message) {
    if (message.method || !this.waiting.has(message.id)) return false;
    const { resolve, reject } = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (message.error) reject(Object.assign(new Error(typeof message.error.data === 'string' && !message.error.message ? message.error.data : message.error.message), { code: message.error.code }));
    else resolve(message.result);
    return true;
  }

  /** Ends the program and everything it started. */
  kill() {
    if (this.ended) return;
    const { pid } = this.child;
    if (!pid) return; // it never started
    endAll(pid);
    setTimeout(() => { if (!this.ended) endAll(pid, true); }, 3000).unref();
  }
}

/**
 * Options of every driver:
 *   mode     'ask' before every change, 'folder' for free work in the task's folder, 'read' for looking only
 *   places   more folders, as [{path, write}]
 *   plugins  more MCP servers, as [{name, url, headers}] or [{name, command, args, env}]
 *   model, effort   as the program itself names them, or nothing for its own default
 */
class Driver extends EventEmitter {
  constructor(options) { super(); Object.assign(this, { mode: 'folder', places: [], plugins: [], ...options }); this.asks = new Map(); }
  /** Is this path in a folder the agent may read, or change? */
  within(at, write = false) { const same = (p) => (WINDOWS ? p.toLowerCase() : p); const to = same(real(at)); return [{ path: this.cwd, write: true }, ...this.places].some((p) => { const from = same(real(p.path)); return (p.write || !write) && (to === from || to.startsWith(from + path.sep)); }); }
  run(args) {
    this.program = new Program({ command: this.bin, args, cwd: this.cwd, env: this.env });
    this.program.on('message', (m) => { try { this.hear(m); } catch (err) { console.error('Could not read a message from the agent:', err); } });
    this.program.on('end', (reason) => { this.asks.clear(); this.emit('end', reason); });
  }
  get running() { return Boolean(this.program && !this.program.ended); }
  fail(message) { this.emit('problem', { text: short(explain(message, this.env), 500) || 'The agent stopped without saying why.', signIn: SIGN_IN.test(message ?? '') && !NO_LINE.test(message ?? '') }); }
  /** Reports what was added to a running total. `before` is the last total, or nothing if it is not known. */
  tellUsage(total, before) {
    if (!before) return;
    const more = Object.fromEntries(['in', 'cached', 'out', 'cost'].map((k) => [k, Math.max(0, (total[k] ?? 0) - (before[k] ?? 0))]));
    if (Object.values(more).some(Boolean)) this.emit('usage', { ...more, currency: total.currency ?? 'USD' });
  }
  tellLimits(limits) { if (limits?.windows.length) this.emit('limits', limits); }
  tellModel(name) { if (typeof name === 'string' && name) this.emit('model', { name }); }
  close() { this.program?.kill(); }
}

// ---- Claude Code -----------------------------------------------------------

const CLAUDE_STEPS = { Read: 'read', Glob: 'search', Grep: 'search', LS: 'read', Write: 'edit', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Bash: 'run', WebFetch: 'web', WebSearch: 'web', Agent: 'think', Task: 'think', Skill: 'think' };

const choices = (...ids) => ids.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1) }));

/** An absolute path in Claude Code's rules begins with two slashes, and a drive is written as a folder: //c/Users/… */
export const rulePath = (at) => `/${at.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/')}`;

const CLAUDE_WINDOWS = { five_hour: [300], seven_day: [10080], seven_day_opus: [10080, 'Opus'], seven_day_sonnet: [10080, 'Sonnet'] };
/** Adds up what Claude Code counted for every model it used. */
const claudeTotal = (models) => Object.values(models ?? {}).reduce((sum, m) => ({ in: sum.in + (m.inputTokens ?? 0) + (m.cacheReadInputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0), cached: sum.cached + (m.cacheReadInputTokens ?? 0), out: sum.out + (m.outputTokens ?? 0), cost: sum.cost + (m.costUSD ?? 0) }), { in: 0, cached: 0, out: 0, cost: 0 });
export function claudeLimits({ subscription_type: plan, rate_limits: all } = {}) {
  const row = ([minutes, name], w) => (Number.isFinite(w?.utilization) ? [{ minutes, name, used: w.utilization, resets: Date.parse(w.resets_at) || null }] : []);
  return { plan: plan ?? null, windows: all ? [...Object.entries(CLAUDE_WINDOWS).flatMap(([k, kind]) => row(kind, all[k])), ...(all.model_scoped ?? []).flatMap((w) => row([10080, w.display_name], w))].filter((w, n, list) => list.findIndex((x) => x.minutes === w.minutes && x.name === w.name) === n) : [] };
}

export class ClaudeDriver extends Driver {
  /** Asks how much of the plan is used. This sends no message and uses nothing. */
  static async limits(setup) {
    const d = new ClaudeDriver(setup);
    try {
      return await new Promise((resolve, reject) => {
        setTimeout(() => reject(new Error('No answer.')), 20_000).unref();
        d.on('end', (reason) => reject(new Error(reason)));
        d.on('limits', resolve);
        d.run(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
        d.look();
      });
    } finally { d.close(); }
  }
  /** Older versions do not know this question. Then the numbers that come with the answers have to do. */
  look() { this.lookedAt = Date.now(); this.program?.write({ type: 'control_request', request_id: `usage-${this.lookedAt}`, request: { subtype: 'get_usage', skip_behaviors: true } }); }
  /** Claude Code always knows these short names, whatever the current versions are. */
  static async options() { return { models: choices('fable', 'opus', 'sonnet', 'haiku'), efforts: choices('low', 'medium', 'high', 'xhigh', 'max') }; }
  async start() {
    this.run(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(this.resume ? ['--resume', this.resume] : []), '--permission-mode', this.mode === 'folder' ? 'acceptEdits' : 'default', '--permission-prompt-tool', 'mcp__aiteam_permission__ask',
      ...(this.model ? ['--model', this.model] : []), ...(this.effort ? ['--effort', this.effort] : []),
      ...this.places.flatMap((p) => ['--add-dir', p.path]),
      '--append-system-prompt', this.introduction, '--mcp-config', this.config, '--allowedTools', 'mcp__aiteam',
      '--disallowedTools', ['AskUserQuestion', ...(this.mode === 'read' ? ['Write', 'Edit', 'NotebookEdit', 'Bash'] : []), ...this.places.filter((p) => !p.write).map((p) => `Edit(${rulePath(p.path)}/**)`)].join(',')]);
    this.spent = this.resume ? null : claudeTotal(); // an old conversation goes on counting from where it was
    this.look();
  }
  send(text) { this.program.write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }); }
  hear(m) {
    if (m.type === 'control_response' && /^usage-/.test(m.response?.request_id)) {
      const said = m.response.response;
      if (said?.session && !this.heard) this.spent ??= claudeTotal(said.session.model_usage);
      this.tellLimits(claudeLimits(said));
      return;
    }
    if (m.type === 'system' && m.subtype === 'init') { this.emit('session', { id: m.session_id }); this.tellModel(m.model); }
    if (m.parent_tool_use_id) return; // the work of helpers that Claude started itself
    if (m.type === 'stream_event') {
      const { event } = m;
      if (event.type === 'message_start') this.message = event.message.id;
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') this.emit('text', { id: `${this.message}-${event.index}`, delta: event.delta.text });
    }
    if (m.type === 'assistant') {
      if (m.error) this.error = m.message.content.find((c) => c.type === 'text')?.text ?? m.error;
      for (const c of m.message.content) if (c.type === 'tool_use' && !/^mcp__aiteam/.test(c.name) && !['ToolSearch', 'TodoWrite'].includes(c.name)) this.emit('step', { id: c.id, status: 'working', ...describeClaude(c.name, c.input, this.cwd) });
    }
    if (m.type === 'user' && Array.isArray(m.message?.content)) for (const c of m.message.content) if (c.type === 'tool_result') this.emit('step', { id: c.tool_use_id, status: c.is_error ? 'failed' : 'done' });
    if (m.type === 'result') {
      const total = claudeTotal(m.modelUsage);
      const last = m.usage ?? {}; // what an old conversation used before is not known if the program could not say it
      this.tellUsage(total, this.spent ?? { ...total, in: total.in - (last.input_tokens ?? 0) - (last.cache_read_input_tokens ?? 0) - (last.cache_creation_input_tokens ?? 0), cached: total.cached - (last.cache_read_input_tokens ?? 0), out: total.out - (last.output_tokens ?? 0) });
      this.spent = total;
      this.heard = true;
      if (Date.now() - (this.lookedAt ?? 0) > 60_000) this.look();
      if (m.is_error) this.fail(this.error ?? m.result ?? m.errors?.join(' ') ?? m.subtype); else this.emit('done', {});
      this.error = null;
    }
  }
  /** Called by AIteam's own permission service, which Claude Code asks before it does something it may not. */
  permission({ tool_name: name, input, tool_use_id: call }) {
    return new Promise((resolve) => {
      const id = call ?? `ask-${Date.now()}`;
      this.asks.set(id, (answer) => resolve(answer === 'no' ? { behavior: 'deny', message: 'The person said no. Ask them how to go on.' } : { behavior: 'allow', updatedInput: input }));
      this.emit('ask', { id, always: true, ...describeClaude(name, input, this.cwd) });
    });
  }
  respond(id, answer) { this.asks.get(id)?.(answer); this.asks.delete(id); }
  stop() {
    if (!this.running) return;
    // Windows has no signal that a program could answer by finishing politely.
    if (WINDOWS) { this.program.write({ type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } }); return; }
    try { process.kill(this.program.child.pid, 'SIGINT'); } catch { /* gone */ }
  }
}

export function describeClaude(name, input = {}, cwd = '') {
  const file = input.file_path ?? input.notebook_path ?? input.path;
  const shown = file && path.relative(cwd, file).startsWith('..') ? file : file && path.relative(cwd, file);
  const kind = CLAUDE_STEPS[name] ?? 'other';
  const title = { read: `Read ${shown ?? 'the folder'}`, edit: `${name === 'Write' ? 'Write' : 'Change'} ${shown ?? 'a file'}`, search: `Look for “${short(input.pattern, 60)}”`, run: short(input.description, 140) || 'Run a command', web: name === 'WebFetch' ? `Open ${short(input.url, 90)}` : `Search the web for “${short(input.query, 80)}”`, think: short(input.description, 120) || 'Work on a part of it' }[kind];
  return { kind, title: title ?? name.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, '$1: ').replaceAll('_', ' '), detail: kind === 'run' ? input.command : kind === 'edit' ? input.content ?? input.new_string : undefined };
}

// ---- Codex -----------------------------------------------------------------

export const codexLimits = (r) => ({ plan: r?.planType ?? null, windows: [r?.primary, r?.secondary].filter((w) => Number.isFinite(w?.usedPercent)).map((w) => ({ minutes: w.windowDurationMins ?? null, used: w.usedPercent, resets: w.resetsAt ? w.resetsAt * 1000 : null })) });
const codexTotal = (t) => ({ in: t.inputTokens, cached: t.cachedInputTokens, out: t.outputTokens });

export class CodexDriver extends Driver {
  /** Asks how much of the plan is used. This sends no message and uses nothing. */
  static async limits(setup) {
    const d = new CodexDriver(setup);
    d.on('end', () => {});
    d.run(['app-server']);
    try {
      await d.program.call('initialize', { clientInfo: { name: 'aiteam', title: 'AIteam', version: setup.version } });
      d.program.write({ jsonrpc: '2.0', method: 'initialized' });
      return codexLimits((await d.program.call('account/rateLimits/read', null)).rateLimits);
    } finally { d.close(); }
  }
  static async options(setup) {
    const d = new CodexDriver(setup);
    d.on('end', () => {});
    d.run(['app-server']);
    try {
      await d.program.call('initialize', { clientInfo: { name: 'aiteam', title: 'AIteam', version: setup.version } });
      d.program.write({ jsonrpc: '2.0', method: 'initialized' });
      const { data } = await d.program.call('model/list', {});
      const shown = data.filter((m) => !m.hidden);
      const first = shown.find((m) => m.isDefault) ?? shown[0];
      return { models: shown.map((m) => ({ id: m.model, name: m.displayName, about: m.description })), model: first?.model, efforts: choices(...first.supportedReasoningEfforts.map((e) => e.reasoningEffort)), effort: first?.defaultReasoningEffort };
    } finally { d.close(); }
  }
  async start() {
    this.run(['app-server']);
    await this.program.call('initialize', { clientInfo: { name: 'aiteam', title: 'AIteam', version: this.version } });
    this.program.write({ jsonrpc: '2.0', method: 'initialized' });
    const options = { cwd: this.cwd, approvalPolicy: this.mode === 'ask' ? 'untrusted' : 'on-request', sandbox: this.mode === 'read' ? 'read-only' : 'workspace-write', developerInstructions: this.introduction, ...(this.model && { model: this.model }),
      config: { ...(this.effort && { model_reasoning_effort: this.effort }), sandbox_workspace_write: { writable_roots: this.places.filter((p) => p.write).map((p) => p.path) },
        mcp_servers: { aiteam: { url: this.mcp.url, bearer_token_env_var: 'AITEAM_TOKEN' }, ...Object.fromEntries(this.plugins.map((p) => [p.name, p.url ? { url: p.url, http_headers: p.headers ?? {} } : { command: p.command, args: p.args ?? [], env: p.env ?? {} }])) } } };
    const { thread, model } = this.resume ? await this.program.call('thread/resume', { threadId: this.resume, ...options }) : await this.program.call('thread/start', options);
    this.thread = thread.id;
    this.answers = model;
    this.spent = this.resume ? null : {};
    this.program.call('account/rateLimits/read', null).then(({ rateLimits }) => { this.limits = rateLimits; this.tellLimits(codexLimits(rateLimits)); }, () => {}); // not with an API key
    this.emit('session', { id: thread.id });
    // Codex begins with its newest model, also for accounts that may not use it yet. What a person chose is always tried.
    if (!this.model && this.avoid?.includes(model)) await this.another();
    this.tellModel(this.answers);
  }
  send(text) { this.said = text; this.refused = new Set(); this.begin(); }
  begin() {
    this.program.call('turn/start', { threadId: this.thread, input: [{ type: 'text', text: this.said, text_elements: [] }], ...this.instead }).then((r) => { this.turn = r.turn.id; }, (err) => this.failed(err.message));
  }
  /** Picks the next model that has not been refused. Returns false when there is none left. */
  async another() {
    const { data } = await this.program.call('model/list', {});
    const next = data.find((m) => !m.hidden && m.model !== this.answers && !this.refused?.has(m.model) && !this.avoid?.includes(m.model));
    if (!next) return false;
    const levels = next.supportedReasoningEfforts?.map((e) => e.reasoningEffort) ?? [];
    this.answers = next.model;
    this.instead = { model: next.model, effort: levels.includes(this.effort) ? this.effort : next.defaultReasoningEffort };
    return true;
  }
  /** An account that may not use a model gets the next one, instead of a message about something nobody chose. */
  async failed(message) {
    if (!NO_MODEL.test(message ?? '') || !this.refused) { this.fail(message); return; }
    const before = this.answers;
    this.refused.add(before);
    this.emit('refused', { model: before });
    if (!await this.another().catch(() => false)) { this.fail(message); return; }
    this.emit('step', { id: `model-${before}`, kind: 'other', status: 'done', title: `Your account cannot use ${before}, so ${this.answers} answers` });
    this.tellModel(this.answers);
    this.begin();
  }
  hear(m) {
    if (this.program.settle(m)) return;
    const p = m.params ?? {};
    if (m.id !== undefined && m.method) { this.request(m); return; }
    if (m.method === 'account/rateLimits/updated') { // names only what changed, and also counts for single models
      if (this.limits && (p.rateLimits.limitId ?? this.limits.limitId) === this.limits.limitId) { this.limits = { ...this.limits, ...Object.fromEntries(Object.entries(p.rateLimits).filter(([, v]) => v !== null)) }; this.tellLimits(codexLimits(this.limits)); }
      return;
    }
    if (p.threadId && this.thread && p.threadId !== this.thread) return;
    if (m.method === 'thread/tokenUsage/updated') {
      const total = codexTotal(p.tokenUsage.total), last = codexTotal(p.tokenUsage.last);
      // An old conversation first repeats what it had used before.
      if (p.turnId === this.turn) this.tellUsage(total, this.spent ?? { in: total.in - last.in, cached: total.cached - last.cached, out: total.out - last.out });
      this.spent = total;
    }
    if (m.method === 'turn/started') this.turn = p.turn.id;
    if (m.method === 'item/agentMessage/delta') { this.streamed = p.itemId; this.emit('text', { id: p.itemId, delta: p.delta }); }
    if (m.method === 'item/started' || m.method === 'item/completed') {
      const over = m.method === 'item/completed';
      const { item } = p;
      if (item.type === 'agentMessage' && over && this.streamed !== item.id && item.text) this.emit('text', { id: item.id, delta: item.text });
      const step = describeCodex(item, this.cwd);
      if (step) this.emit('step', { id: item.id, status: !over ? 'working' : ['failed', 'declined'].includes(item.status) ? 'failed' : 'done', ...step });
    }
    if (m.method === 'turn/completed') { if (p.turn.status === 'failed') this.failed(p.turn.error?.message); else this.emit('done', {}); }
  }
  request({ id, method, params }) {
    const reply = (result) => this.program.write({ jsonrpc: '2.0', id, result });
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (this.mode === 'read') { reply({ decision: 'decline' }); return; }
      const run = method.includes('command');
      const key = `ask-${id}`;
      this.asks.set(key, (answer) => reply({ decision: { yes: 'accept', always: 'acceptForSession', no: 'decline' }[answer] }));
      this.emit('ask', { id: key, always: true, kind: run ? 'run' : 'edit', title: short(params.reason, 200) || (run ? 'Run a command' : 'Change files outside the task folder'), detail: params.command ?? params.grantRoot ?? undefined });
    } else if (method === 'mcpServer/elicitation/request') reply({ action: 'decline', content: null });
    else this.program.write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'AIteam does not support this.' } });
  }
  respond(id, answer) { this.asks.get(id)?.(answer); this.asks.delete(id); }
  stop() { if (this.turn) this.program.call('turn/interrupt', { threadId: this.thread, turnId: this.turn }).catch(() => {}); }
}

function describeCodex(item, cwd) {
  const name = (p) => path.relative(cwd, p).startsWith('..') ? p : path.relative(cwd, p);
  switch (item.type) {
    case 'commandExecution': return { kind: 'run', title: 'Run a command', detail: item.command };
    case 'fileChange': return { kind: 'edit', title: `Change ${item.changes.slice(0, 3).map((c) => name(c.path)).join(', ')}${item.changes.length > 3 ? ` and ${item.changes.length - 3} more` : ''}` };
    case 'mcpToolCall': return item.server === 'aiteam' ? null : { kind: 'other', title: `${item.server}: ${item.tool}` };
    case 'webSearch': return { kind: 'web', title: `Search the web for “${short(item.query, 80)}”` };
    default: return null;
  }
}

// ---- Agent Client Protocol: Gemini, Antigravity, Kimi, Qwen, Grok, MiniMax, OpenCode ----

/**
 * Is this one of AIteam's own functions? Programs write their names in different ways: "aiteam_sync",
 * "mcp__aiteam__sync", "aiteam: sync" or "sync (aiteam MCP Server)". The whole name has to match. A command or a path
 * that merely contains the word, such as ~/AIteam/…, must never pass for one, because these start without asking.
 */
const OWN = `(?:${TOOLS.map((t) => t.name).join('|')})`;
const OWN_NAME = new RegExp(`^(?:(?:mcp__)?aiteam(?:__|[_:/.]|: | - )${OWN}|${OWN} \\(aiteam MCP Server\\)(?:: ?\\{[^\\n]*\\})?)$`);
export const isOwn = ({ title, kind } = {}) => !['execute', 'edit', 'delete', 'move', 'fetch'].includes(kind) && OWN_NAME.test(String(title ?? '').trim());

const ACP_KINDS = { read: 'read', edit: 'edit', delete: 'edit', move: 'edit', search: 'search', execute: 'run', think: 'think', fetch: 'web' };

export class AcpDriver extends Driver {
  async start() {
    this.run(this.args);
    const { authMethods = [], agentCapabilities = {} } = await this.program.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'aiteam', title: 'AIteam', version: this.version } });
    this.methods = authMethods;
    const pairs = (o = {}) => Object.entries(o).map(([name, value]) => ({ name, value }));
    const place = { cwd: this.cwd, mcpServers: [...(this.mcp.url ? [{ type: 'http', name: 'aiteam', url: this.mcp.url, headers: pairs({ Authorization: `Bearer ${this.mcp.token}` }) }] : []),
      ...this.plugins.map((p) => (p.url ? { type: 'http', name: p.name, url: p.url, headers: pairs(p.headers) } : { name: p.name, command: p.command, args: p.args ?? [], env: pairs(p.env) }))] };
    try {
      if (this.resume && agentCapabilities.loadSession) {
        this.silent = true; // loading repeats the old conversation, which AIteam already shows
        const made = await this.program.call('session/load', { sessionId: this.resume, ...place });
        this.silent = false;
        this.session = this.resume;
        await this.settle(made ?? {});
      } else if (this.resume && agentCapabilities.sessionCapabilities?.resume) {
        this.session = this.resume;
        await this.settle(await this.program.call('session/resume', { sessionId: this.resume, ...place }) ?? {});
      } else {
        const made = await this.program.call('session/new', place);
        this.session = made.sessionId;
        await this.settle(made);
      }
    } catch (err) {
      this.silent = false;
      if (err.code === -32000) throw Object.assign(err, { signIn: true });
      throw err;
    }
    this.fresh = !this.resume;
    this.emit('session', { id: this.session });
  }
  static async options(setup) {
    const d = new AcpDriver({ ...setup, mcp: { url: '', token: '' }, introduction: '' });
    d.on('end', () => {});
    let found = {};
    d.on('options', (o) => { found = o; });
    try { await d.start(); return found; } finally { d.close(); }
  }
  /** Tells what can be chosen, and applies what the person chose. Older programs list only models. */
  async settle(made) {
    const pick = (category) => made.configOptions?.find((o) => o.category === category && o.type === 'select');
    const rows = (o) => (o?.options ?? []).flatMap((x) => x.options ?? [x]).map((x) => ({ id: x.value, name: x.name, about: x.description ?? undefined }));
    const [m, e] = [pick('model'), pick('thought_level')];
    const models = m ? rows(m) : (made.models?.availableModels ?? []).map((x) => ({ id: x.modelId, name: x.name, about: x.description ?? undefined }));
    let model = m?.currentValue ?? made.models?.currentModelId;
    let effort = e?.currentValue;
    const set = async (option, value) => { try { await this.program.call('session/set_config_option', { sessionId: this.session, configId: option.id, value }); return true; } catch { return false; } };
    if (this.model && this.model !== model && models.some((x) => x.id === this.model)) {
      if (m ? await set(m, this.model) : await this.program.call('session/set_model', { sessionId: this.session, modelId: this.model }).then(() => true, () => false)) model = this.model;
    }
    if (this.effort && e && this.effort !== effort && rows(e).some((x) => x.id === this.effort) && await set(e, this.effort)) effort = this.effort;
    this.emit('options', { models, efforts: rows(e), model, effort });
    this.tellModel(models.find((x) => x.id === model)?.name ?? model);
  }
  /** Lets the tool open its own sign-in page. */
  signIn(method) { return this.program.call('authenticate', { methodId: method }); }

  send(text, files = []) {
    const intro = this.fresh ? `${this.introduction}\n\n---\n\n` : ''; // this protocol has no separate place for it
    this.fresh = false;
    this.block = (this.block ?? 0) + 1;
    const prompt = [{ type: 'text', text: intro + text }, ...files.map((f) => ({ type: 'resource_link', uri: pathToFileURL(f).href, name: path.basename(f) }))];
    this.program.call('session/prompt', { sessionId: this.session, prompt }).then(({ stopReason }) => (stopReason === 'refusal' ? this.fail('The agent declined to continue.') : this.emit('done', {})), (err) => { if (this.running) this.fail(err.message); });
  }
  hear(m) {
    if (this.program.settle(m)) return;
    if (m.method === 'session/update' && (!this.silent || m.params.update.sessionUpdate === 'usage_update')) this.update(m.params.update);
    if (m.method === 'session/request_permission') this.permission(m);
    else if (m.id !== undefined && m.method) this.program.write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'AIteam does not support this.' } });
  }
  update(u) {
    if (u.sessionUpdate === 'usage_update' && u.cost) {
      const total = { cost: Number(u.cost.amount) || 0, currency: u.cost.currency };
      this.tellUsage(total, this.spent ?? (this.resume ? null : {}));
      this.spent = total;
    }
    if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') this.emit('text', { id: `m${this.block}`, delta: u.content.text });
    if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      this.block += 1; // text after a step is a new message
      if (isOwn(u) || this.own?.has(u.toolCallId)) { (this.own ??= new Set()).add(u.toolCallId); return; }
      this.emit('step', { id: u.toolCallId, ...(u.title && { title: short(u.title, 140) }), ...(u.kind && { kind: ACP_KINDS[u.kind] ?? 'other' }), status: { completed: 'done', failed: 'failed' }[u.status] ?? 'working', ...(u.rawInput?.command && { detail: String(u.rawInput.command) }) });
    }
  }
  permission({ id, params: { toolCall = {}, options = [] } }) {
    const pick = (...kinds) => kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean)?.optionId;
    const reply = (optionId) => this.program.write({ jsonrpc: '2.0', id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
    const kind = ACP_KINDS[toolCall.kind] ?? 'other';
    const places = (toolCall.locations ?? []).map((l) => path.resolve(this.cwd, l.path));
    const inside = (write) => places.length > 0 && places.every((p) => this.within(p, write));
    const looks = kind === 'read' || kind === 'search', changes = kind === 'edit' && toolCall.kind !== 'delete';
    // AIteam's own functions are always fine, and so is looking at files in the folders of the task.
    if (isOwn(toolCall) || (looks && inside(false)) || (changes && this.mode === 'folder' && inside(true))) { reply(pick('allow_once', 'allow_always')); return; }
    if (this.mode === 'read' && (['edit', 'run'].includes(kind) || toolCall.kind === 'delete')) { reply(pick('reject_once', 'reject_always')); return; }
    const key = `ask-${id}`;
    this.asks.set(key, (answer) => reply(answer === 'no' ? pick('reject_once', 'reject_always') : answer === 'always' ? pick('allow_always', 'allow_once') : pick('allow_once', 'allow_always')));
    this.emit('ask', { id: key, kind, always: Boolean(pick('allow_always')), title: short(toolCall.title, 200) || 'Do something that needs your permission', detail: toolCall.rawInput?.command && String(toolCall.rawInput.command) });
  }
  respond(id, answer) { this.asks.get(id)?.(answer); this.asks.delete(id); }
  stop() {
    this.program.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.session } });
    for (const [id] of this.asks) this.respond(id, 'no');
  }
}

export const driverFor = (tool) => ({ claude: ClaudeDriver, codex: CodexDriver }[tool.talk] ?? AcpDriver);
