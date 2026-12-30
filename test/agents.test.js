import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpDriver, ClaudeDriver, CodexDriver } from '../app/drivers.js';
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
