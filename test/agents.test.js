import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AcpDriver, ClaudeDriver, CodexDriver, claudeLimits, codexLimits, explain } from '../app/drivers.js';
import { AGENTS } from '../app/agents.js';
import { Runner, nextTime } from '../app/runner.js';
import { Setup } from '../app/setup.js';
import { Store } from '../src/store.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-a-')));

test('what an agent may do reaches Claude Code as its own settings', async () => {
  const args = async (o) => { const d = new ClaudeDriver({ cwd: '/w', introduction: 'i', config: '{}', ...o }); let got; d.run = (a) => { got = a; }; await d.start(); return got; };
  const after = (list, name) => list[list.indexOf(name) + 1];
  assert.equal(after(await args({}), '--permission-mode'), 'acceptEdits');
  assert.equal(after(await args({ mode: 'ask' }), '--permission-mode'), 'default');
  assert.match(after(await args({ mode: 'read' }), '--disallowedTools'), /Write,Edit,NotebookEdit,Bash/);
  const more = await args({ model: 'opus', effort: 'high', places: [{ path: '/docs', write: false }, { path: '/open', write: true }] });
  assert.equal(after(more, '--model'), 'opus');
  assert.equal(after(more, '--effort'), 'high');
  assert.deepEqual(more.filter((_, i) => more[i - 1] === '--add-dir'), ['/docs', '/open']);
  assert.match(after(more, '--disallowedTools'), /Edit\(\/\/docs\/\*\*\)/);
  assert.doesNotMatch(after(more, '--disallowedTools'), /\/open/);
});

test('and Codex as its sandbox', async () => {
  const start = async (o) => { const d = new CodexDriver({ cwd: '/w', introduction: 'i', mcp: { url: 'u', token: 't' }, ...o }); let got; d.run = () => { d.program = { write() {}, call: async (method, params) => { if (method === 'thread/start') got = params; return { thread: { id: 't1' } }; } }; }; await d.start(); return got; };
  const read = await start({ mode: 'read' });
  assert.equal(read.sandbox, 'read-only');
  const free = await start({ places: [{ path: '/docs', write: false }, { path: '/open', write: true }], effort: 'high', plugins: [{ name: 'exa', url: 'https://x/mcp' }, { name: 'local', command: 'x', args: ['y'] }] });
  assert.deepEqual(free.config.sandbox_workspace_write.writable_roots, ['/open']);
  assert.equal(free.config.model_reasoning_effort, 'high');
  assert.deepEqual(Object.keys(free.config.mcp_servers), ['aiteam', 'exa', 'local']);
  assert.equal((await start({ mode: 'ask' })).approvalPolicy, 'untrusted');
});

test('Codex answers with another model when the account may not use the first', async () => {
  const refusal = (m) => JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: `The '${m}' model is not supported when using Codex with a ChatGPT account.`, code: 'model_not_found', subreason: 'model_not_in_accessible_catalog' } });
  const list = ['new', 'middle', 'old'].map((model) => ({ model, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }));
  /** Plays Codex for an account that may only use the models in `may`. */
  const codex = async (may, options = {}) => {
    const d = new CodexDriver({ cwd: '/w', introduction: 'i', mcp: { url: 'u', token: 't' }, effort: 'xhigh', ...options });
    const turns = [], heard = [];
    for (const name of ['model', 'refused', 'step', 'done', 'problem']) d.on(name, (e) => heard.push([name, e]));
    let now = options.model ?? 'new';
    d.run = () => { d.program = { write() {}, settle: () => false, call: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 't1' }, model: now };
      if (method === 'model/list') return { data: list };
      if (method !== 'turn/start') return {};
      now = params.model ?? now;
      turns.push([now, params.effort, params.input[0].text]);
      const turn = may.includes(now) ? { id: 'x', status: 'completed' } : { id: 'x', status: 'failed', error: { message: refusal(now) } };
      setImmediate(() => d.hear({ method: 'turn/completed', params: { threadId: 't1', turn } }));
      return { turn };
    } }; };
    await d.start();
    const over = new Promise((resolve) => { d.on('done', resolve); d.on('problem', resolve); });
    d.send('hello');
    await over;
    return { turns, heard, last: heard.at(-1) };
  };
  const swap = await codex(['old']);
  assert.deepEqual(swap.turns, [['new', undefined, 'hello'], ['middle', 'low', 'hello'], ['old', 'low', 'hello']], 'the same message, with a level the model knows');
  assert.equal(swap.last[0], 'done');
  assert.deepEqual(swap.heard.filter(([n]) => n === 'refused').map(([, e]) => e.model), ['new', 'middle']);
  assert.equal(swap.heard.findLast(([n]) => n === 'model')[1].name, 'old', 'the window shows who really answers');
  assert.match(swap.heard.find(([n]) => n === 'step')[1].title, /^Your account cannot use new, so middle answers$/);

  assert.deepEqual((await codex(['old'], { avoid: ['new', 'middle'] })).turns.map(([m]) => m), ['old'], 'next time it starts with one that works');
  assert.deepEqual((await codex(['new'], { avoid: ['new'], model: 'new' })).turns.map(([m]) => m), ['new'], 'what a person chose is tried again');
  const none = await codex([]);
  assert.deepEqual([none.last[0], none.last[1].text, none.last[1].signIn], ['problem', 'The \'old\' model is not supported when using Codex with a ChatGPT account.', false], 'plain words, never the raw answer');
});

test('without a connection, the message says what to do', () => {
  const said = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)';
  assert.match(explain(said, { HTTPS_PROXY: 'http://127.0.0.1:7897' }), /through the proxy 127\.0\.0\.1:7897\. Open your proxy app/);
  assert.match(explain(said, {}), /Check the internet connection/);
  assert.equal(explain('Something else'), 'Something else');
  const d = new ClaudeDriver({ cwd: '/w', env: {} });
  let got;
  d.on('problem', (e) => { got = e; });
  d.hear({ type: 'result', is_error: true, result: said });
  assert.equal(got.signIn, false);
});

test('an outdated proxy in the terminal’s settings gives way to the one of the Mac, but only if that works', async (t) => {
  const open = () => new Promise((resolve) => { const s = net.createServer((x) => x.destroy()).listen(0, '127.0.0.1', () => { t.after(() => s.close()); resolve(`http://127.0.0.1:${s.address().port}`); }); });
  const closed = async () => { const s = net.createServer(); await new Promise((r) => { s.listen(0, '127.0.0.1', r); }); const { port } = s.address(); await new Promise((r) => { s.close(r); }); return `http://127.0.0.1:${port}`; };
  const env = async (own, mac) => { const s = new Setup({ proxy: async () => (mac ? { HTTPS_PROXY: mac, https_proxy: mac, NO_PROXY: 'localhost' } : {}) }); s.shellEnv = { LANG: 'en_US.UTF-8', ...own }; return s.env(); };
  const [a, b, dead] = [await open(), await open(), await closed()];
  const moved = await env({ https_proxy: dead, ALL_PROXY: dead }, b);
  assert.deepEqual([moved.HTTPS_PROXY, moved.https_proxy, moved.ALL_PROXY, moved.NO_PROXY], [b, b, undefined, 'localhost']);
  const kept = await env({ https_proxy: a }, b);
  assert.deepEqual([kept.HTTPS_PROXY, kept.https_proxy], [undefined, a], 'one that works is never mixed with another');
  assert.equal((await env({ https_proxy: dead }, null)).https_proxy, dead, 'never out without a proxy behind the person’s back');
  assert.equal((await env({ https_proxy: 'http://proxy.office:8080' }, b)).https_proxy, 'http://proxy.office:8080');
  assert.equal((await env({}, b)).HTTPS_PROXY, b);
});

test('every other agent is answered by the same rules, and a link does not lead out of a folder', () => {
  const root = temp(), cwd = path.join(root, 'task'), docs = path.join(root, 'docs'), open = path.join(root, 'open'), secret = path.join(root, 'secret');
  for (const d of [cwd, docs, open, secret]) fs.mkdirSync(d);
  fs.symlinkSync(secret, path.join(cwd, 'way-out'));
  const asked = (mode, kind, at) => {
    const d = new AcpDriver({ cwd, mode, places: [{ path: docs, write: false }, { path: open, write: true }] });
    let out = 'asked';
    d.program = { write: (m) => { out = m.result.outcome.optionId; } };
    d.permission({ id: 1, params: { toolCall: { title: 'x', kind, locations: at ? [{ path: at }] : [] }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    return out;
  };
  assert.equal(asked('folder', 'edit', 'a.md'), 'yes');
  assert.equal(asked('folder', 'edit', path.join(open, 'a.md')), 'yes');
  assert.equal(asked('folder', 'edit', path.join(docs, 'a.md')), 'asked');
  assert.equal(asked('folder', 'read', path.join(docs, 'a.md')), 'yes');
  assert.equal(asked('folder', 'read', path.join(secret, 'a.md')), 'asked');
  assert.equal(asked('folder', 'edit', 'way-out/new/a.md'), 'asked');
  assert.equal(asked('folder', 'read', 'way-out/a.md'), 'asked');
  assert.equal(asked('folder', 'delete', 'a.md'), 'asked');
  assert.equal(asked('folder', 'execute'), 'asked');
  assert.equal(asked('ask', 'edit', 'a.md'), 'asked');
  assert.equal(asked('ask', 'read', 'a.md'), 'yes');
  assert.equal(asked('read', 'edit', 'a.md'), 'no');
  assert.equal(asked('read', 'execute'), 'no');
  assert.equal(asked('read', 'read', 'a.md'), 'yes');
});

test('requests repeat at the right time, once after a long sleep, and stop with the task', () => {
  const at = (s) => new Date(s).getTime();
  assert.equal(nextTime({ every: 'day', at: '09:00' }, at('2026-12-30T08:00')), at('2026-12-30T09:00'));
  assert.equal(nextTime({ every: 'day', at: '09:00' }, at('2026-12-30T09:00')), at('2026-12-31T09:00'));
  assert.equal(nextTime({ every: 'weekday', at: '09:00' }, at('2027-01-01T10:00')), at('2027-01-04T09:00')); // Friday to Monday
  assert.equal(nextTime({ every: 'week', at: '18:30', day: 1 }, at('2026-12-30T08:00')), at('2027-01-04T18:30'));
  assert.ok(nextTime({ every: 'hour' }, at('2026-12-30T08:10')) <= at('2026-12-30T09:10'));
  let saved = {};
  const sent = [];
  const runner = new Runner({ teams: () => [], chats: Object.assign(new EventEmitter(), {}), setup: Object.assign(new EventEmitter(), { list: async () => [] }), memory: { load: () => saved, save: (x) => { saved = { ...saved, ...x }; } } });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => { sent.push([String(url), JSON.parse(o.body)]); return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' }; };
  try {
    runner.lines.set('own', { stop() {}, team: { key: 'own', url: 'http://x', token: 't' }, state: { me: 'm1', briefs: [{ id: 'b1', status: 'open' }, { id: 'b2', status: 'done' }] } });
    assert.throws(() => runner.setRepeat({ team: 'own', task: 'b1', tool: 'claude', text: ' ', every: 'day' }), /Say what to do/);
    assert.throws(() => runner.setRepeat({ team: 'own', task: 'b1', tool: 'claude', text: 'x', every: 'day', at: '25:00' }), /Say what to do/);
    const row = runner.setRepeat({ team: 'own', task: 'b1', tool: 'claude', text: 'Look for tenders', every: 'day', at: '09:00' });
    runner.setRepeat({ id: 'r-done', team: 'own', task: 'b2', tool: 'claude', text: 'x', every: 'day', at: '09:00' });
    runner.repeat(row.next - 1);
    assert.equal(sent.length, 0);
    runner.repeat(row.next + 5 * 86_400_000);
    runner.repeat(row.next + 5 * 86_400_000 + 1000);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0][1], { brief: 'b1', worker: 'm1/claude', text: 'Look for tenders' });
    assert.equal(runner.repeats('own').find((r) => r.id === 'r-done').on, false);
    runner.dropRepeat(row.id);
    assert.equal(runner.repeats('own').length, 1);
  } finally { globalThis.fetch = real; runner.stop(); }
});

test('an API key goes only to the program it belongs to', () => {
  const box = {};
  const setup = new Setup({ proxy: async () => ({}), keys: { get: (id) => box[id], set: (id, v) => { box[id] = v || undefined; } } });
  const jobs = [];
  setup.on('job', (j) => jobs.push(j));
  setup.setKey('deepseek', '  sk-test  ');
  assert.deepEqual(setup.keyFor('deepseek'), { DEEPSEEK_API_KEY: 'sk-test' });
  assert.deepEqual(setup.keyFor('codex'), {});
  assert.deepEqual(setup.keyFor('claude'), {});
  assert.ok(jobs.every((j) => !JSON.stringify(j).includes('sk-test')));
  assert.throws(() => setup.setKey('codex', 'x'), /no API key/);
  setup.setKey('deepseek', '');
  assert.deepEqual(setup.keyFor('deepseek'), {});
});

test('cards on the board: order, priority and labels', () => {
  const s = new Store();
  const lin = s.addMember('Lin'), maya = s.addMember('Maya');
  const { id } = s.createBrief(lin.id, { title: 'T', goal: 'g', priority: 3, labels: ['a', 'a', 'b'] });
  assert.deepEqual([s.briefs.get(id).priority, s.briefs.get(id).labels], [3, ['a', 'b']]);
  s.moveBrief(maya.id, { id, status: 'review', order: 12.5 });
  assert.deepEqual([s.briefs.get(id).status, s.briefs.get(id).order], ['review', 12.5]);
  assert.throws(() => s.moveBrief(lin.id, { id, status: 'assigned' }), /give it to somebody/);
  assert.throws(() => s.changeBrief(lin.id, { id, priority: 9 }), /priority/);
  s.moveBrief(lin.id, { id, status: 'done' });
  s.moveBrief(lin.id, { id, status: 'open' });
  assert.equal(s.briefs.get(id).status, 'open');
});

test('usage is counted once, also when an old conversation goes on', () => {
  const heard = (d) => { const all = []; d.on('usage', (u) => all.push([u.in, u.cached, u.out, u.cost])); return all; };
  const result = (n) => ({ type: 'result', modelUsage: { opus: { inputTokens: 100 * n, cacheReadInputTokens: 900 * n, cacheCreationInputTokens: 0, outputTokens: 20 * n, costUSD: n / 4 } }, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 } });
  const claude = new ClaudeDriver({ cwd: '/w' });
  claude.lookedAt = Date.now();
  claude.spent = { in: 0, cached: 0, out: 0, cost: 0 };
  let all = heard(claude);
  claude.hear(result(1)); claude.hear(result(3));
  assert.deepEqual(all, [[1000, 900, 20, 0.25], [2000, 1800, 40, 0.5]]);
  // The program did not say what was used before: only the tokens of this answer are known, and no price.
  const old = new ClaudeDriver({ cwd: '/w' });
  old.lookedAt = Date.now();
  all = heard(old);
  old.hear(result(10));
  assert.deepEqual(all, [[1000, 900, 20, 0]]);

  const codex = new CodexDriver({ cwd: '/w' });
  Object.assign(codex, { program: { settle: () => false }, thread: 't', spent: null });
  all = heard(codex);
  const tokens = (turnId, total, last) => codex.hear({ method: 'thread/tokenUsage/updated', params: { threadId: 't', turnId, tokenUsage: { total: { inputTokens: total, cachedInputTokens: 0, outputTokens: 0 }, last: { inputTokens: last, cachedInputTokens: 0, outputTokens: 0 } } } });
  tokens('old', 500, 100); // repeated when the conversation is opened again
  codex.turn = 'new';
  tokens('new', 530, 30);
  assert.deepEqual(all, [[30, 0, 0, 0]]);

  const acp = new AcpDriver({ cwd: '/w', resume: 's' });
  acp.program = { settle: () => false };
  all = heard(acp);
  const cost = (amount) => acp.hear({ method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount, currency: 'USD' } } } });
  cost(4); cost(5);
  assert.deepEqual(all, [[0, 0, 0, 1]]);
});

test('how much of a plan is used comes from the programs themselves', () => {
  const at = '2027-01-01T10:00:00Z';
  const week = { utilization: 18, resets_at: at };
  assert.deepEqual(claudeLimits({ subscription_type: 'max', rate_limits: { five_hour: { utilization: 42, resets_at: at }, seven_day: week, seven_day_opus: null, model_scoped: [{ display_name: 'Fable', ...week }] } }),
    { plan: 'max', windows: [{ minutes: 300, name: undefined, used: 42, resets: Date.parse(at) }, { minutes: 10080, name: undefined, used: 18, resets: Date.parse(at) }, { minutes: 10080, name: 'Fable', used: 18, resets: Date.parse(at) }] });
  assert.deepEqual(claudeLimits({ rate_limits_available: false, rate_limits: null }).windows, [], 'nothing with an API key');
  const snapshot = { limitId: 'codex', planType: 'plus', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: null } };
  assert.deepEqual(codexLimits(snapshot), { plan: 'plus', windows: [{ minutes: 300, used: 12, resets: 1800000000000 }, { minutes: 10080, used: 60, resets: null }] });
  const d = new CodexDriver({ cwd: '/w' });
  Object.assign(d, { program: { settle: () => false }, limits: snapshot });
  const heard = [];
  d.on('limits', (l) => heard.push(l.windows.map((w) => w.used)));
  d.hear({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: null, primary: { usedPercent: 15, windowDurationMins: 300, resetsAt: 1 }, secondary: null } } });
  d.hear({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'other-model', primary: { usedPercent: 99 }, secondary: null } } });
  assert.deepEqual(heard, [[15, 60]], 'what is left out stays as it was, and limits of single models are something else');
});

test('only an agent on an API key can work for the whole team', async () => {
  let saved = { agentAccess: { claude: 'ask', codex: 'team', gemini: 'team' } };
  const tools = [{ id: 'claude', byKey: false }, { id: 'codex', byKey: false }, { id: 'gemini', byKey: true }];
  const runner = new Runner({ teams: () => [], chats: new EventEmitter(), setup: Object.assign(new EventEmitter(), { list: async () => tools }), memory: { load: () => saved, save: (x) => { saved = { ...saved, ...x }; } } });
  try {
    assert.equal(runner.share('gemini'), 'me', 'private until it is known');
    await runner.look();
    assert.deepEqual(tools.map((x) => runner.share(x.id)), ['me', 'me', 'team'], 'what was shared from a personal plan before is private now');
    const line = { team: { key: 'own' }, state: { me: 'm1', members: [{ id: 'm1' }, { id: 'm2' }], agents: [] } };
    assert.deepEqual(['codex', 'gemini'].map((x) => runner.mayStart(line, { id: 'j1', by: 'm2', worker: `m1/${x}` })), [false, true]);
    await assert.rejects(runner.setShare('claude', 'team'), /runs on an API key/);
    await assert.rejects(runner.setShare('gemini', 'ask'), /Unknown choice/);
    tools[2].byKey = false; // the key was removed
    await runner.look();
    assert.equal(runner.share('gemini'), 'me');
  } finally { runner.stop(); }
});

test('Codex counts as signed in with an API key as well', () => {
  const { signedIn } = AGENTS.find((a) => a.id === 'codex');
  for (const [out, ready, byKey] of [['Logged in using ChatGPT', true, false], ['Logged in using an API key - sk-1***2', true, true], ['API key configured - sk-1***2\nAuthentication is checked when you send a request.', true, true], ['Not logged in', false, false]]) assert.deepEqual([signedIn.read(out), signedIn.byKey(out)], [ready, byKey], out);
});
