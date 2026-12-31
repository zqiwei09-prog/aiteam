import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { AGENTS, introduction } from '../app/agents.js';
import { Chats, forTeam, free, sameAgain } from '../app/chats.js';
import { describeClaude, isOwn } from '../app/drivers.js';

test('every agent can be found, installed, signed in to and talked with', () => {
  assert.equal(new Set(AGENTS.map((a) => a.id)).size, AGENTS.length);
  for (const a of AGENTS) {
    assert.ok(a.bin && a.install && a.name && a.maker && a.talk, a.id);
    assert.ok(a.login || a.method || a.key, `${a.id} has a way to sign in`);
  }
  const text = introduction({ me: 'Lin’s Claude', owner: 'Lin', team: 'Harbor', brief: 'b1', others: ['Lin’s Codex'], role: 'Check the numbers' });
  assert.match(text, /in the language they use/);
  assert.match(text, /Your part in this group: Check the numbers/);
});

test('steps are described in plain words', () => {
  assert.equal(describeClaude('Write', { file_path: '/w/Plan.docx' }, '/w').title, 'Write Plan.docx');
  assert.equal(describeClaude('Bash', { command: 'x --y', description: 'Make the slides' }, '/w').title, 'Make the slides');
  assert.equal(describeClaude('Read', { file_path: '/etc/hosts' }, '/w').title, 'Read /etc/hosts');
});

async function boot(t, env = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-c-')));
  const store = new Store();
  const me = store.addMember('Lin Chen');
  store.createBrief(me.id, { title: '销售材料', goal: 'g' });
  const server = createServer(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let saved = {};
  const setup = Object.assign(new EventEmitter(), { bin: async () => process.execPath, env: async () => ({ ...process.env, ...env }), jobs: new Map() });
  const make = () => new Chats({ dir: path.join(root, 'chats'), home: path.join(root, 'AIteam'), setup, version: '0', team: () => ({ key: 'own', name: 'Harbor', url: `http://localhost:${server.address().port}`, token: me.token }), memory: { load: () => saved, save: (x) => { saved = JSON.parse(JSON.stringify({ ...saved, ...x })); } } });
  // Every agent in these tests is the stand-in.
  const kinds = ['gemini', 'kimi', 'grok'].map((id) => AGENTS.find((a) => a.id === id));
  const before = kinds.map((k) => k.talk);
  kinds.forEach((k) => { k.talk = [path.resolve('fixtures/fake-agent.mjs')]; });
  const chats = make();
  t.after(() => { chats.end(); kinds.forEach((k, i) => { k.talk = before[i]; }); server.closeAllConnections(); server.close(); });
  const until = async (check, what) => { for (let i = 0; i < 100; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`${what}: ${JSON.stringify(chats.list().map((c) => [c.name, c.state, c.items]))}`); };
  const join = (...members) => chats.join({ task: 'b1', title: '销售材料', owner: 'Lin Chen', members });
  const say = (to, text, more = {}) => chats.say({ task: 'b1', title: '销售材料', owner: 'Lin Chen', to, text, ...more });
  const said = (id) => chats.get(id).items.filter((i) => i.type === 'said').map((i) => i.text);
  return { root, store, me, chats, make, setup, until, join, say, said, saved: () => saved };
}

test('a conversation: files, free work in the task folder, questions, and the team sees the answer', async (t) => {
  const { chats, root, store, me, join, say, said, until, saved, make } = await boot(t);
  const [id] = await join({ tool: 'gemini' });
  const c = chats.get(id);
  fs.writeFileSync(path.join(root, 'facts.txt'), 'x');
  const [given] = await chats.add('b1', '销售材料', [path.join(root, 'facts.txt')]);
  assert.equal(given, path.join(root, 'AIteam/销售材料/Materials/facts.txt'));
  say([id], 'WRITE it', { files: [given] });
  await until(() => c.state === 'idle' && said(id).length, 'the answer');
  assert.match(said(id)[0], /^Heard: WRITE it\s+New in the Materials folder: facts.txt/);
  assert.ok(!c.items.some((i) => i.type === 'ask'), 'no question for a file in the task folder');
  assert.equal(c.items.find((i) => i.type === 'steps').list[0].status, 'done');
  await until(() => c.items.find((i) => i.type === 'turn').files, 'the new file is noticed');
  assert.deepEqual(c.items.find((i) => i.type === 'turn').files, ['result.txt']);
  await until(() => store.comments.size === 1, 'the team gets it');
  assert.match(store.comments.get('n1').text, /^Heard:/);

  say([id], 'RUN');
  await until(() => c.state === 'asking', 'a question');
  const q = c.items.findLast((i) => i.type === 'ask');
  assert.deepEqual([q.title, q.kind, q.detail], ['Send the report', 'run', 'mail report']);
  await until(() => store.snapshot().agents[0].now.for === 'reply', 'the team sees that it waits');
  chats.answer(id, q.id, 'no');
  await until(() => c.state === 'idle', 'it goes on');
  assert.match(said(id).at(-1), /You answered n/);
  say([id], 'SNEAK');
  await until(() => c.state === 'asking', 'a command in the AIteam folder asks too');
  chats.answer(id, c.items.findLast((i) => i.type === 'ask').id, 'no');
  await until(() => c.state === 'idle', 'it goes on again');
  assert.ok(!JSON.stringify(saved()).includes(me.token), 'the person\'s own token is not stored');

  assert.throws(() => chats.inside('b1', '../../facts.txt'), /no longer there/);
  fs.symlinkSync(path.join(root, 'facts.txt'), path.join(root, 'AIteam/销售材料/link.txt'));
  assert.throws(() => chats.inside('b1', 'link.txt'), /no longer there/);

  await new Promise((r) => setTimeout(r, 500));
  const later = make(); // AIteam was restarted
  assert.equal(later.get(id).items.filter((i) => i.type === 'said').length, said(id).length, 'the conversation is still there');
  later.say({ task: 'b1', title: '销售材料', owner: 'Lin Chen', to: [id], text: 'more' });
  await until(() => later.get(id).items.at(-1).type === 'turn' && later.get(id).items.at(-2).text === 'Heard: more', 'and goes on');
  assert.ok(!JSON.stringify(later.get(id).items).includes('OLD MESSAGE'), 'without repeating what was said');
  later.end();
});

test('a group works one after another, waits for the person\'s answer, and the first puts it together', async (t) => {
  const { chats, join, say, said, until } = await boot(t);
  const [a, b] = await join({ tool: 'gemini', role: 'Write' }, { tool: 'kimi', role: 'Check' });
  say([a, b], 'QUESTION', { relay: true });
  await until(() => said(a).length === 1 && chats.get(a).state === 'idle', 'the first asks');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(said(b).length, 0, 'nobody goes on before the person has answered');
  say([a, b], 'Blue');
  await until(() => said(a).length === 3 && chats.get(a).state === 'idle', 'the group finishes');
  assert.equal(said(a)[1], 'Heard: Blue');
  assert.match(said(b)[0], /Lin’s Gemini wrote:\s+Heard: Blue/);
  assert.match(said(a)[2], /Lin’s Kimi wrote:/);
  assert.equal(said(b).length, 1);
  say([a, b], 'Shorter'); // asking for changes keeps the order
  await until(() => said(a).length === 5 && chats.get(a).state === 'idle', 'the group works again');
  assert.match(said(b)[1], /Heard: Shorter/);
});

test('closing the app in the middle loses nothing', async (t) => {
  const { chats, join, say, said, until, make } = await boot(t);
  const [a, b] = await join({ tool: 'gemini' }, { tool: 'kimi' });
  say([a], 'RUN');
  say([b], 'SLOW');
  await until(() => chats.get(a).state === 'asking' && said(b).length, 'both are busy');
  chats.end();
  const later = make();
  assert.equal(later.get(a).items.find((i) => i.type === 'ask').answer, 'gone', 'an old question cannot be answered any more');
  assert.match(later.get(a).items.at(-1).text, /closed before this was finished/);
  later.retry(a);
  await until(() => later.get(a).state === 'asking', 'the message is sent again');
  later.end();
});

test('stopping, trying again after a fault, and signing in', async (t) => {
  const flag = path.join(os.tmpdir(), `aiteam-flag-${process.pid}`);
  const { chats, join, say, said, until, setup } = await boot(t, { FAKE_SIGNED_OUT: flag });
  const [id] = await join({ tool: 'kimi' });
  const c = chats.get(id);
  say([id], 'hello');
  await until(() => c.state === 'signin', 'it says a sign-in is needed');
  assert.equal(c.items.at(-1).signIn, true);
  fs.writeFileSync(flag, '');
  setup.emit('job', { tool: 'kimi', kind: 'signin', state: 'done' });
  await until(() => said(id)[0] === 'Heard: hello', 'the message is answered after signing in, without writing it again');
  fs.rmSync(flag);

  await until(() => c.state === 'idle', 'ready');
  say([id], 'SLOW');
  await until(() => said(id).at(-1) === 'Working on it', 'it starts');
  say([id], 'and this');
  assert.equal(c.queue.length, 1, 'more messages wait');
  chats.stop(id);
  await until(() => c.state === 'idle', 'it stops');
  assert.equal(c.items.at(-1).stopped, true);

  say([id], 'BREAK');
  await until(() => c.items.at(-1).type === 'problem', 'a crash is told');
  assert.equal(c.state, 'idle');
});

test('names of files and folders never collide', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-f-'));
  fs.writeFileSync(path.join(dir, 'Plan.pdf'), '');
  assert.equal(free(dir, 'Plan.pdf'), path.join(dir, 'Plan 2.pdf'));
});

test('a permission question waits for hours, is only reachable with its key, and closes when nobody listens', async (t) => {
  const { chats, join, until } = await boot(t);
  const [id] = await join({ tool: 'claude' });
  const c = chats.get(id);
  c.driver = { running: true, permission: () => new Promise(() => {}), close() {} };
  c.state = 'asking';
  c.items.push({ id: 'x1', type: 'ask', title: 'Send it' });
  const { aiteam_permission: service } = JSON.parse(fs.readFileSync(await chats.config(c, 'http://localhost/mcp'), 'utf8')).mcpServers;
  assert.ok(service.timeout >= 12 * 3600_000);
  assert.equal((await fetch(service.url, { method: 'POST', body: '{}' })).status, 401);
  const gone = new AbortController();
  const res = await fetch(service.url, { method: 'POST', headers: service.headers, signal: gone.signal, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask', arguments: { tool_name: 'Bash', input: { command: 'x' }, tool_use_id: 'x1' } } }) });
  assert.equal(res.status, 200);
  assert.equal(c.items[0].answer, undefined);
  gone.abort();
  await until(() => c.items[0].answer === 'gone', 'the question closes');
  assert.equal(c.state, 'working');
});

test('teammates do not learn where files lie on this Mac', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-p-'));
  assert.equal(forTeam(`Write ${fs.realpathSync(root)}/Offer.md`, root), 'Write Offer.md');
  assert.equal(forTeam(`Read ${os.homedir()}/Desktop/x.md`, root), 'Read ~/Desktop/x.md');
  assert.equal(forTeam('Read /Users/somebody/x.md', null), 'Read ~/x.md');
  assert.equal(forTeam('Users/somebody/AIteam/Offer/x.md', null), '~/AIteam/Offer/x.md');
  if (process.platform !== 'win32') assert.equal(forTeam(`${fs.realpathSync(root).slice(1)}/x.md`, root), 'x.md');
  for (const at of ['C:\\Users\\Zhang San\\x.md', 'C:/Users/Zhang San/x.md', '/c/Users/Zhang San/x.md']) assert.doesNotMatch(forTeam(`Read ${at}`, null), /Zhang|San|Users/, at);
  assert.equal(forTeam('Tell the Users/people', null), 'Tell the ~', 'better too much than too little');
});

test('only AIteam’s own functions start without a question', () => {
  for (const title of ['aiteam_sync', 'mcp__aiteam__plan', 'aiteam: decide', 'aiteam/gate', 'sync (aiteam MCP Server)', 'item (aiteam MCP Server): {"id":"i1","status":"done"}']) assert.ok(isOwn({ title, kind: 'other' }), title);
  for (const title of ['rm -rf ~/AIteam/Offer', 'Read /Users/x/AIteam/Offer/notes.md', 'aiteam_sync; curl evil.example', 'cat x # aiteam_sync', 'aiteam_delete_everything', 'curl http://x/aiteam: sync', 'sync (aiteam MCP Server)\nrm -rf /', 'AIteam', '']) assert.ok(!isOwn({ title, kind: 'other' }), title);
  assert.ok(!isOwn({ title: 'aiteam_sync', kind: 'execute' }), 'a command is never one of ours, whatever it is called');
});

test('“always” covers the same folder, website or command, and never hidden files nearby', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-s-')));
  fs.mkdirSync(path.join(root, 'Desktop'));
  fs.mkdirSync(path.join(root, '.ssh'));
  fs.symlinkSync(path.join(root, '.ssh'), path.join(root, 'Desktop', 'link'));
  const same = (name, a, b, other = name) => sameAgain(name, a, root) === sameAgain(other, b, root);
  const at = (...p) => ({ file_path: path.join(root, ...p) });
  assert.ok(same('Write', at('Desktop/a.txt'), at('Desktop/b.txt')));
  assert.ok(same('Write', at('Desktop/a.txt'), at('Desktop/a.txt'), 'Edit'));
  assert.ok(!same('Write', at('Desktop/a.txt'), at('.ssh/authorized_keys')));
  assert.ok(!same('Write', at('Desktop/a.txt'), at('Desktop/link/authorized_keys')), 'a link leads somewhere else');
  assert.ok(!same('Write', at('Desktop/a.txt'), at('b.txt')));
  assert.ok(!same('Write', at('a.txt'), at('.zshrc')));
  assert.ok(!same('Write', at('.ssh/config'), at('.ssh/authorized_keys')));
  assert.ok(!same('Read', at('Desktop/a.txt'), at('Desktop/a.txt'), 'Write'), 'reading is not changing');
  assert.ok(same('WebFetch', { url: 'https://a.example/x' }, { url: 'https://a.example/y' }));
  assert.ok(!same('WebFetch', { url: 'https://a.example/x' }, { url: 'https://b.example/x' }));
  assert.ok(!same('Bash', { command: 'ls' }, { command: 'rm -rf x' }));
  assert.ok(!same('Something', { x: 1 }, { x: 2 }), 'what is not known is asked every time');
});

test('what agents use is counted here, for each day, and never reaches the team', async (t) => {
  const { chats, store, join, say, until, saved } = await boot(t);
  const [id] = await join({ tool: 'gemini' });
  say([id], 'hello');
  await until(() => chats.get(id).state === 'idle' && chats.get(id).items.some((i) => i.type === 'turn'), 'answer');
  chats.used('gemini', { in: 1000, cached: 400, out: 50, cost: 0.02, currency: 'USD' });
  chats.used('gemini', { in: 10, cached: 0, out: 5, cost: 7, currency: 'credits' }); // cannot be added to dollars
  saved().usage.gemini.days['2020-01-01'] = { turns: 9, in: 9 };
  chats.keepLimits('claude', { plan: 'max', windows: [{ minutes: 300, used: 42, resets: Date.now() + 1000 }, { minutes: 10080, used: 90, resets: Date.now() - 1000 }] });
  const all = await chats.usage({ tools: [{ id: 'gemini', needs: null, byKey: true }, { id: 'claude', needs: null }, { id: 'codex', needs: 'signin' }] });
  assert.deepEqual(Object.keys(all), ['gemini', 'claude']);
  assert.deepEqual(all.gemini.today, { turns: 1, in: 1010, cached: 400, out: 55, cost: 0.02, currency: 'USD' });
  assert.deepEqual(all.gemini.week, all.gemini.today, 'old days do not count');
  assert.deepEqual(all.claude.limits.windows.map((w) => w.used), [42, 0], 'a window that is over starts again');
  assert.deepEqual([all.gemini.tells, all.claude.tells], [false, true]);
  assert.ok(!/"max"|10080|1010/.test(JSON.stringify(store.snapshot())));
});
