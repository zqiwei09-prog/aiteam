import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { AGENTS, firstMessage } from '../app/agents.js';

test('every tool can be found, installed, started and told what to do', () => {
  assert.equal(new Set(AGENTS.map((a) => a.id)).size, AGENTS.length);
  const c = { url: 'http://localhost:1/mcp', token: 'T', prompt: 'PROMPT', conversation: 'ID', file: (n) => `/x/${n}` };
  for (const a of AGENTS) {
    assert.ok(a.bin && a.install && a.name && a.short, a.id);
    assert.equal(a.start(c).includes('PROMPT'), !a.typed, `${a.id} takes the task when it starts, or has it typed`);
    assert.ok(!a.start(c).join(' ').includes('Bearer T'), `${a.id}: tokens never appear in the list of running programs`);
    assert.ok(!/dangerous|yolo|bypass|--auto\b/i.test(a.start(c).join(' ')), `${a.id} keeps asking for permission`);
    const text = firstMessage(a, { me: 'Lin’s X', owner: 'Lin', team: 'Harbor', brief: 'b1', title: 'T', note: 'Use blue' });
    assert.match(text, a.mcp ? /"aiteam" tools/ : /aiteam help/);
    assert.match(text, /Lin adds: Use blue/);
  }
});

const mac = process.platform === 'darwin' && fs.existsSync('node_modules/node-pty') ? false : 'needs a Mac with the packages installed';

/** A stand-in for Claude Code: shows how it was started, reads the task through AIteam, then waits for a key. */
const TOOL = `#!/bin/sh
echo "ARGS $*"
echo "SYNC $(aiteam sync "{\\"brief\\":\\"$AITEAM_BRIEF\\"}" | tr -d '\\n ' | cut -c1-60)"
aiteam checkin '{"doing":"Building it"}' >/dev/null
aiteam nonsense >/dev/null || echo "UNKNOWN refused"
[ -f "$3" ] && echo FILE; for a in "$@"; do case "$a" in */mcp.json) echo "MODE $(stat -f %Lp "$a")";; esac; done
read answer
echo "GOT $answer"; [ "$answer" = write ] && echo new > made.txt
read answer
`;

async function boot(t) {
  const { Sessions } = await import('../app/sessions.js');
  for (const arch of ['arm64', 'x64']) fs.chmodSync(`node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`, 0o755);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-s-')));
  const at = (...p) => path.join(home, ...p);
  fs.mkdirSync(at('bin')); fs.mkdirSync(at('shop'));
  fs.writeFileSync(at('bin/claude'), TOOL, { mode: 0o755 });
  const git = (...a) => execFileSync('git', ['-C', at('shop'), '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  git('init', '-q'); fs.writeFileSync(at('shop/a.txt'), 'a\n'); git('add', '.'); git('commit', '-qm', 'start');
  const before = { HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL };
  Object.assign(process.env, { HOME: home, PATH: `${at('bin')}:${process.env.PATH}`, SHELL: '/bin/zsh' });

  const store = new Store();
  const me = store.addMember('Lin Chen');
  store.createBrief(me.id, { title: 'Pricing page', goal: 'g', done_when: 'd' });
  const server = createServer(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let saved = {};
  const make = () => new Sessions({ dir: at('sessions'), team: () => ({ key: 'own', name: 'Harbor', url: `http://localhost:${server.address().port}`, token: me.token }), proxy: async () => ({}),
    memory: { load: () => saved, save: (x) => { saved = JSON.parse(JSON.stringify({ ...saved, ...x })); } }, command: [process.execPath, path.resolve('bin/aiteam.js')] });
  const sessions = make();
  t.after(() => { sessions.end(); server.closeAllConnections(); server.close(); Object.assign(process.env, before); });
  const until = async (check, what) => { for (let i = 0; i < 150; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(`${what}\n${[...sessions.all.values()].map((s) => s.buffer).join('\n---\n')}`); };
  const start = (more) => sessions.start({ tool: 'claude', task: 'b1', title: 'Pricing page', owner: 'Lin Chen', folder: at('shop'), separate: false, ...more });
  return { sessions, make, store, me, at, git, until, start, saved: () => saved };
}

test('an agent runs inside AIteam, reaches the team, and answers to the keyboard', { skip: mac }, async (t) => {
  const { sessions, store, until, start, me, saved, at, make } = await boot(t);
  const id = await start();
  const s = sessions.get(id);
  await until(() => s.buffer.includes('MODE'), 'the tool starts');
  assert.match(s.buffer, /ARGS You are Lin’s Claude, working for Lin Chen/);
  assert.match(s.buffer, /SYNC \{"you":"Lin’sClaude"/, 'the aiteam command works in its shell');
  assert.match(s.buffer, /UNKNOWN refused/);
  assert.match(s.buffer, /MODE 600/, 'the file with the token is private');
  assert.equal(store.snapshot().agents[0].status.doing, 'Building it');
  await until(() => s.state === 'waiting', 'quiet means it is the person\'s turn');
  await until(() => { const n = store.snapshot().agents[0].now; return n.state === 'waiting' && n.for === 'reply' && n.on === me.id; }, 'the team sees that too');
  sessions.write(id, 'hello\r');
  await until(() => s.buffer.includes('GOT hello'), 'typing reaches it');
  assert.ok(!JSON.stringify(saved()).includes(me.token), 'the person\'s own token is not stored with sessions');

  fs.writeFileSync(at('bin/kimi'), '#!/bin/sh\nread -r first; echo "FIRST $first"; read -r x\n', { mode: 0o755 });
  await sessions.tools();
  const typed = await start({ tool: 'kimi' });
  assert.equal(sessions.list().find((x) => x.id === typed).typed, true);
  sessions.sendTask(typed);
  await until(() => /FIRST .*You are Lin’s Kimi/.test(sessions.get(typed).buffer), 'the task is typed into tools that cannot take it when they start');
  assert.equal(sessions.list().find((x) => x.id === typed).typed, false, 'and offered only once');
  await sessions.close(typed);

  sessions.stop(id);
  await until(() => s.state === 'ended', 'it stops');
  assert.ok(!fs.existsSync(at('sessions', id)), 'the token file is gone');
  const later = make(); // AIteam was restarted
  assert.deepEqual(later.list().map((x) => [x.id, x.state, x.resumable]), [[id, 'ended', true]]);
  await later.tools();
  await later.reopen(id);
  const again = later.get(id);
  await until(() => again.buffer.includes('ARGS'), 'it opens again');
  assert.match(again.buffer, /ARGS --resume [0-9a-f-]{36}/, 'and continues the same conversation');
  later.end();
});

test('several agents get their own names, copies and branches, and no work is lost', { skip: mac }, async (t) => {
  const { sessions, until, start, git, at, store } = await boot(t);
  const [one, two] = [await start({ separate: true }), await start({ separate: true })];
  const [a, b] = [sessions.get(one), sessions.get(two)];
  assert.deepEqual([a.name, b.name], ['Lin’s Claude', 'Lin’s Claude 2']);
  assert.notEqual(a.folder, b.folder);
  assert.ok(a.folder.startsWith(at('AIteam/copies/')));
  await until(() => a.buffer.includes('MODE') && b.buffer.includes('MODE'), 'both start');
  sessions.write(one, 'write\r');
  await until(() => fs.existsSync(path.join(a.folder, 'made.txt')), 'one writes a file');
  assert.ok(!fs.existsSync(at('shop/made.txt')), 'only in its own copy');
  const c = await sessions.changes(one);
  assert.deepEqual(c.added, [{ file: 'made.txt', lines: ['new'] }]);

  assert.deepEqual(await sessions.close(one), { at: a.copy.at, branch: a.copy.branch }, 'a copy with work in it is kept');
  assert.ok(fs.existsSync(path.join(a.folder, 'made.txt')));
  assert.equal(await sessions.close(two), null, 'an unused copy is cleaned up');
  assert.ok(!fs.existsSync(b.copy.at));
  assert.equal(git('branch', '--list', 'aiteam/*').trim().split('\n').length, 1);
  const third = await start();
  assert.equal(sessions.get(third).name, 'Lin’s Claude', 'names are used again');
  assert.equal(store.snapshot().agents.length, 2);
});
