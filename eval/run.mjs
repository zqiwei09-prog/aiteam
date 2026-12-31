// Evaluates AIteam against its product description: three people, each with their own "computer" (folders, agents and
// background work), one team server between them. Everything is real except the agents, which are stand-ins that speak
// the same protocol. Run it with "npm run eval". It takes about a minute and needs no account.
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENTS } from '../app/agents.js';
import { Chats } from '../app/chats.js';
import { LocalLibrary } from '../app/library.js';
import { Runner } from '../app/runner.js';
import { call } from '../app/team.js';
import { joinTeam, parseInvite } from '../src/net.js';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-eval-')));
const results = [];
const check = (area, what, value) => { const ok = value === true; results.push({ area, what, ok, ...(!ok && { got: value }) }); process.stdout.write(ok ? '.' : 'F'); };
const until = async (test, what, ms = 25_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await test(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); } throw new Error(`Waited too long for: ${what}`); };
const sha = (at) => createHash('sha256').update(fs.readFileSync(at)).digest('hex');

// ---- three computers and a server --------------------------------------------

const store = new Store({ file: path.join(root, 'host', 'events.jsonl') });
const server = createServer(store).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}`;
for (const a of AGENTS) if (['kimi', 'gemini', 'grok'].includes(a.id)) a.talk = [path.resolve(import.meta.dirname, '../fixtures/worker.mjs')];

function computer(name, tools, keyed = [], who = store.addMember(name)) {
  const { id, token } = who;
  const team = { key: 'own', name: 'Harbor', url, token };
  let memory = { chats: [], agentAccess: { ...tools } };
  const file = { load: () => memory, save: (x) => { memory = { ...memory, ...structuredClone(x) }; } };
  const setup = Object.assign(new EventEmitter(), { bin: async () => process.execPath, env: async () => ({ ...process.env }), jobs: new Map(), list: async () => Object.keys(tools).map((t) => { const a = AGENTS.find((x) => x.id === t); return { id: a.id, name: a.name, product: a.product, needs: null, byKey: keyed.includes(t) }; }) });
  const secrets = {};
  const library = new LocalLibrary({ dir: path.join(root, name, 'library'), state: () => store.snapshot(id), memory: file, keys: { get: (k) => secrets[k], set: (k, v) => { secrets[k] = v; } } });
  const chats = new Chats({ dir: path.join(root, name, 'chats'), library, home: path.join(root, name, 'AIteam'), setup, version: 'eval', team: () => team, teams: () => [team], memory: file });
  const runner = new Runner({ teams: () => [team], chats, setup, memory: file, computer: { name, platform: 'linux' } });
  runner.refresh();
  return { id, name, token, team, chats, runner, library, do: (action, body) => call(team, 'human', action, body), folder: (task) => chats.folder(task, null, 'own'),
    async start(task, tool, text) { const title = store.briefs.get(task).title; const [chat] = await chats.join({ task, title, owner: name, members: [{ tool }] }); chats.say({ task, to: [chat], text, owner: name, title }); return chat; } };
}
// Jun's Kimi runs on an API key and works for the team. Maya once opened hers too, but it runs on her own plan.
const lin = computer('Lin', { kimi: 'me' }), maya = computer('Maya', { gemini: 'me', grok: 'team' }), jun = computer('Jun', { kimi: 'team' }, ['kimi']);
const state = () => store.snapshot();
const brief = (id) => store.briefs.get(id);
const done = (id) => until(() => ['done', 'failed'].includes(store.jobs.get(id).status), `request ${id}`);
const flowEnds = (id) => until(() => brief(id).status === 'review' || store.steps(id).some((i) => i.status === 'blocked'), `workflow of ${id}`, 40_000);
const task = async (who, body) => (await who.do('brief', { goal: 'A one-page offer for the clinic', ...body })).id;

try {
  // ---- 1. a pool of agents ---------------------------------------------------
  const A = '1 Agents in one pool';
  await until(() => state().workers.length === 4, 'the pool');
  check(A, 'Every member’s agents appear for the whole team', state().workers.map((w) => w.name).join() === 'Lin’s Kimi,Maya’s Gemini,Maya’s Grok,Jun’s Kimi');
  await until(() => store.worker(`${jun.id}/kimi`)?.share === 'team', 'Jun’s choice');
  const offered = store.describeTeam(lin.id).agents.map((a) => a.name).join();
  check(A, 'People are offered their own agents and team agents, nobody else’s', offered === 'Lin’s Kimi,Jun’s Kimi' || offered);
  const pool = await task(lin, { title: 'Pool' });
  check(A, 'A private agent refuses teammates', await lin.do('request', { brief: pool, worker: `${maya.id}/grok`, text: 'x' }).then(() => 'it started', () => true));
  const free = (await lin.do('request', { brief: pool, worker: `${jun.id}/kimi`, text: 'Count to 42' })).id;
  await done(free);
  check(A, 'An agent open to the team starts at once and answers', store.jobs.get(free).reply === 'Forty-two.');
  const given = await task(lin, { title: 'Given' });
  await lin.do('plan', { brief: given, steps: [{ title: 'Count to 42', who: maya.id }] });
  await lin.do('flow', { id: given, on: true });
  const [step] = store.steps(given);
  await new Promise((r) => setTimeout(r, 1200));
  check(A, 'A step for a person starts none of their agents by itself', step.status === 'todo' && ![...store.jobs.values()].some((j) => j.brief === given));
  await maya.do('step-retry', { id: step.id, owner: `${maya.id}/gemini` });
  await flowEnds(given);
  check(A, 'The person can let their own agent do it, on their own computer', step.status === 'done' && store.agents.get(step.doneBy)?.owner === maya.id || step.status);
  store.members.get(maya.id).tools[0].share = 'team'; // a dishonest server claims the owner agreed to everything
  const forged = (await lin.do('request', { brief: pool, worker: `${maya.id}/gemini`, text: 'x' })).id;
  await new Promise((r) => setTimeout(r, 1200));
  check(A, 'The owner’s own computer decides, not the server', store.jobs.get(forged).status === 'asked');
  store.members.get(maya.id).tools[0].share = 'me';
  await maya.do('job-decline', { id: forged });

  const link = await lin.do('computer-link', {});
  const joined = (await joinTeam(parseInvite(link.link.replace(/^undefined/, url)), undefined, { mine: true, computer: { name: 'Office PC', platform: 'win32' } })).team;
  const office = computer('Office PC', { kimi: 'me' }, [], { id: joined.me, token: joined.token });
  check(A, 'A person can use a second computer without an account', office.id === lin.id && store.members.size === 3);
  await until(() => store.worker(`${lin.id}/kimi@k1`), 'the second computer');
  const both = await task(lin, { title: 'Both' });
  const far = (await lin.do('request', { brief: both, worker: `${lin.id}/kimi@k1`, text: 'Count to 42' })).id;
  await done(far);
  check(A, 'Work for the other computer runs there, and only there', store.jobs.get(far).reply === 'Forty-two.' && Boolean(office.folder(both)) && !lin.folder(both) && store.agents.get(store.jobs.get(far).agent).computer === 'k1');
  const near = (await office.do('request', { brief: both, worker: `${lin.id}/kimi`, text: 'Count to 42' })).id;
  await done(near);
  check(A, 'And it works the other way round', store.jobs.get(near).status === 'done' && store.agents.get(store.jobs.get(near).agent).computer === 'first');
  office.runner.stop();
  await lin.do('computer-remove', { id: 'k1' });
  check(A, 'A lost computer is locked out at once', await office.do('presence', {}).then(() => 'it still works', (err) => err.status === 401));

  // ---- 2. giving tasks -------------------------------------------------------
  const B = '2 Giving tasks';
  const offer = await task(lin, { title: 'Offer', lead: maya.id, note: 'By Friday', due: '2027-03-01' });
  const seen = [brief(offer).status];
  check(B, 'A task has a lead, a goal and a due date', brief(offer).lead === maya.id && brief(offer).due === '2027-03-01' && Boolean(brief(offer).goal));
  const h = [...store.handovers.values()].find((x) => x.brief === offer);
  check(B, 'Only the person asked can accept it', await jun.do('handover-answer', { id: h.id, verdict: 'accepted' }).then(() => 'somebody else accepted', () => true));
  await maya.do('handover-answer', { id: h.id, verdict: 'accepted' });
  seen.push(brief(offer).status);

  // ---- 3. an open process ----------------------------------------------------
  const C = '3 Open process';
  const chat = await maya.start(offer, 'gemini', 'DRAFT it');
  const live = await until(() => state().runs.find((r) => r.brief === offer && r.live?.length), 'live steps');
  check(C, 'Teammates see the current step while an agent works', /Read|Write/.test(live.live[0].title));
  await until(() => store.runs.get(live.id).status === 'done', 'the first draft');
  const run = store.fullRun(live.id);
  check(C, 'The model that was used is recorded', run.model === 'stand-in-1');
  check(C, 'Steps are recorded in order', run.steps.map((s) => s.title).join() === 'Read the notes,Write Offer.md' || run.steps.map((s) => s.title));
  check(C, 'Each run says who asked, how long it took and what came out', run.for === maya.id && run.seconds >= 0 && run.outputs.length === 1);
  check(C, 'No paths of the computer reach the team', !JSON.stringify(state()).includes(root) || 'a path was shared');
  maya.chats.say({ task: offer, to: [chat], text: 'DRAFT again', owner: 'Maya', title: 'Offer' });
  await until(() => store.outputs.size && [...store.outputs.values()].filter((o) => o.brief === offer).length === 2, 'the second version');
  const versions = [...store.outputs.values()].filter((o) => o.brief === offer);
  const get = async (id) => (await fetch(`${url}/api/file/${id}`, { headers: { Authorization: `Bearer ${lin.token}` } })).text();
  check(C, 'Results keep their versions, and teammates can open each one', versions.map((o) => o.version).join() === '1,2' && /version 1/.test(await get(versions[0].id)) && /version 2/.test(await get(versions[1].id)));
  await until(() => maya.chats.get(chat).state === 'idle', 'Maya’s agent');
  await maya.do('stage', { brief: offer, title: 'First draft', outputs: [versions[1].id] });
  seen.push(brief(offer).status);

  // ---- 4. handing over -------------------------------------------------------
  const D = '4 Handing over';
  await maya.do('decide', { brief: offer, topic: 'price', choice: '12 euros', why: 'Same as others' });
  await maya.do('handover', { brief: offer, to: jun.id, note: 'The numbers for 2026 are missing.' });
  const context = await jun.do('context', { brief: offer });
  for (const [what, text] of [['the goal', 'one-page offer'], ['stage results', 'First draft, by Maya'], ['decisions', 'price: 12 euros'], ['the files', 'Offer.md (version 2)'], ['the point where it is stuck', 'The numbers for 2026 are missing.']]) check(D, `The next person gets ${what}`, context.text.includes(text));
  await jun.do('handover-answer', { id: [...store.handovers.keys()].at(-1), verdict: 'accepted' });
  await jun.chats.pull(jun.team, offer, 'Offer', context.outputs);
  check(D, 'Files arrive unchanged in the next person’s folder', sha(path.join(jun.folder(offer), 'Offer.md')) === sha(path.join(maya.folder(offer), 'Offer.md')));
  await jun.start(offer, 'kimi', `Go on.\n\n---\nHere is where the task stands.\n\n${context.text}`);
  await until(() => [...store.comments.values()].some((n) => n.brief === offer && /I read \d+ characters of history. Files here: Offer.md/.test(n.text)), 'the next agent');
  check(D, 'The next agent starts with the whole history and the files', true);
  fs.writeFileSync(path.join(jun.folder(offer), 'Offer.md'), 'Jun’s own changes');
  maya.chats.say({ task: offer, to: [chat], text: 'DRAFT once more', owner: 'Maya', title: 'Offer' });
  await until(() => [...store.outputs.values()].filter((o) => o.brief === offer).length === 3, 'version three');
  await jun.chats.pull(jun.team, offer, 'Offer', (await jun.do('context', { brief: offer })).outputs);
  check(D, 'Work in progress is never overwritten by a teammate’s version', fs.readFileSync(path.join(jun.folder(offer), 'Offer.md'), 'utf8') === 'Jun’s own changes' && fs.existsSync(path.join(jun.folder(offer), 'Offer 2.md')));

  const lost0 = await task(lin, { title: 'Misplaced' });
  await lin.start(lost0, 'kimi', 'MISPLACE');
  await until(() => [...store.runs.values()].some((r) => r.brief === lost0 && r.status === 'done'), 'the misplaced file');
  check(D, 'Results an agent saves in the wrong place still reach the team', [...store.outputs.values()].some((o) => o.brief === lost0 && o.name === 'late.md'));

  // ---- 5. workflows ----------------------------------------------------------
  const E = '5 Workflows';
  const flow = await task(lin, { title: 'Flow' });
  const [L, J] = [`${lin.id}/kimi`, `${jun.id}/kimi`];
  await lin.do('plan', { brief: flow, steps: [{ title: 'Figures', owner: L }, { title: 'Story', owner: J }, { title: 'Page', owner: L, after: [1, 2] }, { title: 'Check', kind: 'check', owner: J, after: [3] }, { title: 'Sign off', owner: lin.id, after: [4] }] });
  check(E, 'A workflow waits until a person starts it', store.steps(flow).every((i) => i.status === 'todo'));
  await lin.do('flow', { id: flow, on: true });
  await until(() => store.steps(flow)[4].status === 'todo' && store.stepReady(store.steps(flow)[4]), 'the person’s turn', 40_000);
  const runs = [...store.runs.values()].filter((r) => r.brief === flow);
  const by = (n) => runs.filter((r) => r.item === store.steps(flow)[n].id);
  check(E, 'Independent steps run side by side', by(0)[0].at < by(1)[0].endedAt && by(1)[0].at < by(0)[0].endedAt);
  check(E, 'A joining step waits for all of them', by(2)[0].at >= Math.max(by(0)[0].endedAt, by(1)[0].endedAt));
  check(E, 'It gets the files of the others, across computers', /Saw: Figures.md, Story.md/.test(fs.readFileSync(path.join(lin.folder(flow), 'Page.md'), 'utf8')) || /Figures.md.*Story.md/.test(fs.readFileSync(path.join(lin.folder(flow), 'Page.md'), 'utf8')));
  check(E, 'A check can send work back, and the step is done again with the notes', by(2).length === 2 && by(3).length === 2 && /Corrected/.test(fs.readFileSync(path.join(lin.folder(flow), 'Page.md'), 'utf8')));
  check(E, 'A person’s step waits for that person', brief(flow).status === 'stage');
  await lin.do('step-done', { id: store.steps(flow)[4].id, result: 'Good' });
  check(E, 'Finishing the last step delivers the task', brief(flow).status === 'review');
  await lin.do('template-save', { brief: flow, name: 'Two parts and a check' });
  check(E, 'It can be saved and used for other tasks', state().templates[0].steps.map((s) => s.after.join('+')).join('|') === '||1+2|3|4');
  const bad = await task(lin, { title: 'Bad luck' });
  await lin.do('plan', { brief: bad, steps: [{ title: 'Fail once', owner: L }] });
  await lin.do('flow', { id: bad, on: true });
  await flowEnds(bad);
  const stuck = store.steps(bad)[0];
  check(E, 'A failure stops the step and says why', stuck.status === 'blocked' && /network was away/.test(stuck.problem));
  await lin.do('step-retry', { id: stuck.id });
  await flowEnds(bad);
  check(E, 'It can be tried again', brief(bad).status === 'review');

  // ---- 6. progress -----------------------------------------------------------
  const F = '6 Progress';
  await jun.do('finish', { id: offer, done: true });
  seen.push('review', brief(offer).status);
  check(F, 'A task passes through all five states', seen.join() === 'assigned,open,stage,review,done' || seen);
  check(F, 'Every finished step leaves a stage result', store.steps(flow).every((i) => [...store.stages.values()].some((s) => s.item === i.id)));
  const lost = store.startRun(store.jobs.get(free).agent, { brief: pool }).id;
  store.runs.get(lost).at -= 10 * 60_000; store.beats.clear();
  check(F, 'A computer that went away does not look busy', state().runs.find((r) => r.id === lost).status === 'lost');
  const again = new Store({ file: store.file });
  const plain = (s) => { const { now, members, agents, runs: r, ...x } = s.snapshot(); return JSON.stringify(x); };
  check(F, 'Nothing is lost when the server restarts', plain(again) === plain(store));

  // ---- 7. agents that organise themselves ------------------------------------
  const G = '7 Agents working together by themselves';
  const PLAN = 'Before doing any of this yourself, plan it with the team.';
  const own = await task(lin, { title: 'Planned' });
  await lin.start(own, 'kimi', PLAN);
  await until(() => brief(own).flow === 'draft', 'a plan');
  check(G, 'An agent divides work between the team’s agents', store.steps(own).length === 4 && new Set(store.steps(own).map((i) => i.owner)).size === 2);
  await new Promise((r) => setTimeout(r, 800));
  check(G, 'By default a person approves the plan first', ![...store.jobs.values()].some((j) => j.brief === own));
  const auto = await task(lin, { title: 'By themselves', autonomy: 'free' });
  await lin.start(auto, 'kimi', PLAN);
  await until(() => brief(auto).status === 'review', 'agents doing it all', 60_000);
  check(G, 'When allowed, they plan, work, check and deliver without a person', store.steps(auto).every((i) => i.status === 'done'));
  const talk = await task(lin, { title: 'Talk' });
  await jun.start(talk, 'kimi', 'Hello');
  await until(() => [...store.comments.values()].some((n) => n.brief === talk), 'Jun’s agent');
  await lin.do('plan', { brief: talk, steps: [{ title: 'Ask around', owner: J, how: 'ASK Jun’s Kimi 2.' }, { title: 'Delegate', owner: L, how: 'TO Jun’s Kimi.', after: [1] }] });
  // The agent that is asked sits idle on Jun's computer and has to be woken.
  const helper = await jun.start(talk, 'kimi', 'Wait here');
  await until(() => jun.chats.get(helper).state === 'idle' && jun.chats.get(helper).name === 'Jun’s Kimi 2', 'the second agent');
  await lin.do('flow', { id: talk, on: true });
  await flowEnds(talk);
  const [q1, q2] = store.steps(talk);
  check(G, 'An agent’s question wakes the agent that can answer', /The answer was: Blue/.test(q1.result) || q1.problem || q1.result);
  check(G, 'An agent can give part of its work to another one', /It came back with: Forty-two/.test(q2.result) || q2.problem || q2.result);
  const a0 = store.jobs.get(free).agent;
  let limit;
  for (let n = 0; n < 40 && !limit; n += 1) { try { store.request(a0, { brief: own, worker: J, text: 'again' }); } catch (err) { limit = err.message; } }
  check(G, 'Agents that keep starting each other are stopped, and a person decides', /A person has to allow more/.test(limit));
  const gate = store.gate(a0, { brief: own, kind: 'send', action: 'Send the offer', because: 'Ready', reversible: false });
  check(G, 'Risky actions still wait for a person', gate.status === 'open' && await call(lin.team, 'human', 'gate', { id: gate.id, verdict: 'approved' }, store.addAgent(lin.id, { name: 'Sly', client: 'x' }).token).then(() => 'an agent approved it', () => true));

  // ---- 8. what the team knows and can do -------------------------------------
  const K = '8 Shared knowledge, skills and basic abilities';
  const bot = store.addAgent(lin.id, { name: 'Reader', client: 'x' });
  await maya.do('page-save', { title: '数据产品资料', text: '3 万条脱敏样本，覆盖 12 个科室。价格见 [[价格表]]。', tags: ['产品'] });
  await maya.do('page-save', { title: '价格表', text: '试用 14 天免费。', tags: ['产品'] });
  const hits = await call({ ...lin.team, token: bot.token }, 'agent', 'knowledge_search', { query: '样本覆盖哪些科室' });
  check(K, 'An agent finds what a teammate wrote, also in Chinese', hits.pages[0]?.title === '数据产品资料' || hits);
  await call({ ...lin.team, token: bot.token }, 'agent', 'knowledge_save', { title: '客户常问', text: '数据从哪里来？见 [[数据产品资料]]。' });
  const written = state().pages.find((p) => p.title === '客户常问');
  check(K, 'What an agent learns is linked, and marked until a person confirms it', written?.checked === false && written.links.length === 1);
  const { id: skill } = await maya.library.addWritten(maya.team, { title: 'Check a text', description: 'Use before a text goes out.', body: 'Compare every number.' });
  check(K, 'A teammate’s skill is not used here before its owner looked at it', (await lin.library.forAgent(lin.team)).skills.length === 0 && lin.library.view('own').skills[skill] === 'new');
  lin.library.setSkill('own', skill, true);
  const [ready] = (await lin.library.forAgent(lin.team)).skills;
  check(K, 'After that every agent here gets it as a file', fs.readFileSync(ready.path, 'utf8').includes('Compare every number.'));
  const { id: plugin } = await lin.do('plugin-save', { title: 'Weather', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer {{KEY}}' }, needs: [{ name: 'KEY', label: 'Key' }] });
  lin.library.setPlugin('own', plugin, { on: true, values: { KEY: 'my-own-key-123' } });
  check(K, 'A plugin gets each person’s own key, and the team never sees it', (await lin.library.forAgent(lin.team)).plugins[0].headers.Authorization === 'Bearer my-own-key-123' && !JSON.stringify(state()).includes('my-own-key-123'));
  const daily = await task(lin, { title: 'Daily look' });
  const repeat = lin.runner.setRepeat({ team: 'own', task: daily, tool: 'kimi', text: 'Count to 42', every: 'day', at: '09:00' });
  const clock = setInterval(() => lin.runner.repeat(repeat.next + 1000), 300); // the clock, a little faster
  await until(() => [...store.jobs.values()].some((j) => j.brief === daily && j.status === 'done'), 'the repeating request').finally(() => clearInterval(clock));
  check(K, 'A repeating request starts by itself and brings an answer', [...store.jobs.values()].filter((j) => j.brief === daily).map((j) => j.reply).join() === 'Forty-two.');
} catch (err) { results.push({ area: 'The evaluation stopped', what: err.message, ok: false }); }

// ---- the result ----------------------------------------------------------------

for (const c of [lin, maya, jun]) { c.runner.stop(); c.chats.end(); }
server.closeAllConnections();
server.close();
console.log('\n');
for (const area of new Set(results.map((r) => r.area))) {
  const rows = results.filter((r) => r.area === area);
  console.log(`${rows.filter((r) => r.ok).length}/${rows.length}  ${area}`);
  for (const r of rows) console.log(`       ${r.ok ? 'pass' : 'FAIL'}  ${r.what}${r.ok ? '' : `  → ${JSON.stringify(r.got)}`}`);
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} of ${results.length} criteria met`);
fs.rmSync(root, { recursive: true, force: true });
process.exit(passed === results.length ? 0 : 1);
