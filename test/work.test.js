import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { FREE_RUNS } from '../src/work.js';

const TOOL = (id, share = 'ask', ready = true) => ({ id, name: id[0].toUpperCase() + id.slice(1), product: `${id} code`, ready, share });
function boot(opts) {
  const s = new Store(opts);
  const lin = s.addMember('Lin Chen').id, maya = s.addMember('Maya').id, jun = s.addMember('Jun').id;
  s.setTools(lin, { tools: [TOOL('claude'), TOOL('codex')] });
  s.setTools(maya, { tools: [TOOL('claude'), TOOL('kimi', 'team'), TOOL('gemini', 'me')] });
  const { id } = s.createBrief(lin, { title: 'Sales deck', goal: 'Win the hospital' });
  return { s, lin, maya, jun, b: id, brief: () => s.briefs.get(id), item: (n) => s.items.get(`i${n}`) };
}
const refuses = (fn, pattern, status) => assert.throws(fn, (err) => pattern.test(err.message) && (!status || err.status === status));

test('a task for someone else waits until that person takes it', () => {
  const { s, lin, maya, jun } = boot();
  const { id } = s.createBrief(lin, { title: 'Report', goal: 'g', lead: maya, note: 'By Friday please', due: '2027-01-15' });
  const b = s.briefs.get(id);
  assert.deepEqual([b.lead, b.status, b.due], [maya, 'assigned', '2027-01-15']);
  assert.equal(s.handovers.get('h1').first, true);
  refuses(() => s.answerHandover(jun, { id: 'h1', verdict: 'accepted' }), /Only Maya/, 403);
  refuses(() => s.answerHandover(maya, { id: 'h1', verdict: 'declined' }), /note/);
  s.answerHandover(maya, { id: 'h1', verdict: 'declined', note: 'On holiday' });
  assert.deepEqual([b.lead, b.status], [lin, 'open']);
  assert.deepEqual([...s.comments.values()].at(-1).mentions, [lin], 'the person who asked is told');
  refuses(() => s.createBrief(lin, { title: 't', goal: 'g', due: '2027-13-45' }), /date/);
});

test('a handover carries everything the next person needs', () => {
  const { s, lin, maya, jun, b, brief } = boot();
  s.decide(lin, { topic: 'price', choice: '12 euros', why: 'Same as others' });
  s.addOutput(lin, { brief: b, name: 'Draft.docx', size: 5, hash: 'a'.repeat(64) });
  s.addOutput(lin, { brief: b, name: 'notes.txt', size: 5, hash: 'b'.repeat(64), kind: 'material' });
  s.addOutput(lin, { brief: b, name: 'Draft.docx', size: 6, hash: 'c'.repeat(64) });
  s.stage(lin, { brief: b, title: 'Outline', note: 'Five parts' });
  assert.equal(brief().status, 'stage');
  refuses(() => s.handOver(jun, { brief: b, to: maya }), /Only Lin Chen/, 403);
  s.handOver(lin, { brief: b, to: maya, note: 'Prices are missing' });
  refuses(() => s.handOver(lin, { brief: b, to: jun }), /not answered/);
  s.answerHandover(maya, { id: 'h1', verdict: 'accepted' });
  assert.deepEqual([brief().lead, brief().status], [maya, 'open']);
  const { text, outputs } = s.context(b);
  for (const part of ['Win the hospital', 'price: 12 euros', 'Outline, by Lin Chen: Five parts', 'Draft.docx (version 2)', 'Materials/notes.txt', 'Lin Chen wrote when handing over: Prices are missing']) assert.ok(text.includes(part), part);
  assert.deepEqual(outputs.map((o) => [o.name, o.version]), [['notes.txt', 1], ['Draft.docx', 2]], 'only the newest version travels');
});

test('files get versions, and cannot leave the task folder', () => {
  const { s, lin, b } = boot();
  const add = (name, hash) => s.addOutput(lin, { brief: b, name, size: 1, hash });
  assert.equal(add('a/b.txt', 'x').version, 1);
  assert.equal(add('a/b.txt', 'x').version, 1, 'the same content is not a new version');
  assert.equal(add('a/b.txt', 'y').version, 2);
  for (const bad of ['../x', '/', '.env', 'a/../../x', 'a/.git/config', '']) refuses(() => add(bad, 'z'), /./);
});

test('only the owner starts an agent, unless it is open to the team', () => {
  const { s, lin, maya, jun, b } = boot();
  const ask = (by, worker) => s.jobs.get(s.request(by, { brief: b, worker, text: 'Help' }).id);
  assert.equal(s.needsOk(ask(lin, `${lin}/claude`)), false);
  const j = ask(lin, `${maya}/claude`);
  assert.equal(s.needsOk(j), true);
  assert.equal(s.needsOk(ask(lin, `${maya}/kimi`)), false);
  refuses(() => ask(lin, `${maya}/gemini`), /only for Maya/, 403);
  refuses(() => ask(lin, `${jun}/claude`), /not available/, 404);
  refuses(() => s.takeJob(lin, { id: j.id }), /owner of this agent/, 403);
  s.setTools(jun, { tools: [{ ...TOOL('kimi'), share: 'everyone' }] });
  refuses(() => ask(lin, `${jun}/kimi`), /only for Jun. Give this to Jun instead/, 403); // unclear means private
  s.takeJob(maya, { id: j.id });
  refuses(() => s.takeJob(maya, { id: j.id }), /already dealt/, 409);
  const agent = s.addAgent(maya, { name: 'Maya’s Claude', client: 'claude code' }).id;
  s.jobAgent(maya, { id: j.id, agent });
  s.endJob(maya, { id: j.id, ok: true, reply: 'Here it is' });
  assert.deepEqual(s.outcome(j.id), { id: j.id, status: 'done', answer: 'Here it is', note: undefined, by: 'Maya’s Claude', waits_for: undefined });
});

/** Plays the part of everybody's computer: starts what may start, and answers with `reply(step, round)`. */
function computers(s, reply, log = []) {
  for (let n = 0; n < 60; n += 1) {
    const j = [...s.jobs.values()].find((x) => x.status === 'asked');
    if (!j) return log;
    s.takeJob(j.to, { id: j.id });
    log.push(j.text);
    const { verdict, ok = true, text = `${j.text} is done` } = reply(j.text, log.filter((x) => x === j.text).length) ?? {};
    s.endJob(j.to, { id: j.id, ok, reply: text, verdict });
  }
  throw new Error('never ends');
}

test('a workflow branches, joins, and passes results on', () => {
  const { s, lin, maya, b, brief, item } = boot();
  s.plan(lin, { brief: b, steps: [
    { title: 'Research', who: `${lin}/claude` }, { title: 'Prices', who: `${maya}/kimi` },
    { title: 'Write', who: `${lin}/codex`, after: [1, 2] }, { title: 'Approve the tone', who: maya, after: [3] }, { title: 'Final', who: `${lin}/claude`, after: [4] }] });
  assert.equal(brief().flow, 'draft');
  assert.equal(s.jobs.size, 0, 'nothing starts by itself');
  s.runFlow(lin, { id: b, on: true });
  assert.deepEqual([...s.jobs.values()].map((j) => j.text), ['Research', 'Prices'], 'independent steps start side by side');
  assert.deepEqual(computers(s, () => null), ['Research', 'Prices', 'Write']);
  assert.equal(brief().status, 'stage', 'a person is next');
  assert.ok(s.snapshot().items.find((i) => i.id === 'i4').ready);
  refuses(() => s.finishStep(maya, { id: 'i5' }), /waits for earlier/);
  s.changeItem(maya, { id: 'i4', status: 'done' });
  computers(s, () => null);
  assert.equal(brief().status, 'review');
  assert.equal(s.deliveries.get('r1').summary, 'Final is done');
  assert.equal(s.stages.size, 5, 'every step leaves a stage result');
  assert.ok(s.context(b, 'i5').text.includes('Research is done'));
  s.review(lin, { id: 'r1', verdict: 'changes', note: 'Shorter' });
  assert.equal(item(5).feedback, 'Shorter', 'changes go to whoever did the last step');
  computers(s, () => null);
  s.review(lin, { id: 'r2', verdict: 'accepted' });
  assert.equal(brief().status, 'done');
});

test('a check sends work back, and gives up after three rounds', () => {
  const steps = (m) => [{ title: 'Write', who: `${m}/claude` }, { title: 'Translate', who: `${m}/claude`, after: [1] }, { title: 'Check', kind: 'check', who: `${m}/codex`, after: [2] }];
  const a = boot();
  a.s.plan(a.lin, { brief: a.b, steps: steps(a.lin) });
  a.s.runFlow(a.lin, { id: a.b, on: true });
  assert.deepEqual(computers(a.s, (t, n) => (t === 'Check' ? { verdict: n === 1 ? 'redo' : 'pass', text: 'Two numbers are wrong' } : null)), ['Write', 'Translate', 'Check', 'Translate', 'Check']);
  assert.equal(a.brief().status, 'review');
  assert.equal(a.s.deliveries.get('r1').evidence.length, 1);

  const c = boot();
  c.s.plan(c.lin, { brief: c.b, steps: steps(c.lin) });
  c.s.runFlow(c.lin, { id: c.b, on: true });
  assert.equal(computers(c.s, (t) => (t === 'Check' ? { verdict: 'redo' } : null)).filter((x) => x === 'Check').length, 3);
  assert.equal(c.item(3).status, 'blocked');
  c.s.finishStep(c.lin, { id: 'i3', verdict: 'pass', result: 'Good enough' });
  assert.equal(c.brief().status, 'review', 'a person can decide');

  const d = boot();
  d.s.plan(d.lin, { brief: d.b, steps: steps(d.lin) });
  d.s.runFlow(d.lin, { id: d.b, on: true });
  computers(d.s, () => null);
  assert.equal(d.item(3).status, 'blocked', 'an unclear check never counts as passed');
});

test('a step that fails or is refused stops, and can be tried again with someone else', () => {
  const { s, lin, maya, b, item, brief } = boot();
  s.plan(lin, { brief: b, steps: [{ title: 'A', who: `${maya}/claude` }, { title: 'B', who: `${lin}/claude`, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  s.declineJob(maya, { id: 'j1', reason: 'Busy' });
  assert.deepEqual([item(1).status, item(1).problem], ['blocked', 'Maya did not start Maya’s Claude: Busy']);
  s.retryStep(lin, { id: 'i1', owner: `${lin}/codex` });
  computers(s, (t) => (t === 'A' ? { ok: false, text: 'No network' } : null));
  assert.equal(item(1).problem, 'No network');
  s.retryStep(lin, { id: 'i1' });
  computers(s, () => null);
  assert.equal(brief().status, 'review');
});

test('nobody can start a teammate’s agent in that teammate’s name', () => {
  const last = (s) => [...s.jobs.values()].at(-1);
  // Lin runs a workflow. Maya adds a step for Lin's Claude: that is Maya asking, not Lin.
  const { s, lin, maya, b, item } = boot();
  s.plan(lin, { brief: b, steps: [{ title: 'Read', who: lin }, { title: 'Write', who: `${lin}/claude`, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  const rows = (...more) => [{ id: 'i1', title: 'Read', who: lin }, { id: 'i2', title: 'Write', who: `${lin}/claude`, after: [1] }, ...more];
  s.plan(maya, { brief: b, steps: rows({ title: 'Something else', who: `${lin}/codex` }) });
  assert.deepEqual([last(s).text, last(s).by, s.needsOk(last(s))], ['Something else', maya, true]);
  s.finishStep(lin, { id: 'i1' });
  assert.deepEqual([last(s).text, last(s).by, s.needsOk(last(s))], ['Write', lin, false], 'steps Maya did not touch stay Lin’s');
  refuses(() => s.changeItem(maya, { id: 'i2', text: 'Something new' }), /already been given out/, 409);
  s.endJob(lin, (s.takeJob(lin, { id: last(s).id }), { id: last(s).id, ok: false, reply: 'No network' }));
  s.retryStep(maya, { id: 'i2' });
  assert.deepEqual([last(s).by, s.needsOk(last(s))], [maya, true], 'trying again is a new request');

  // Rewording a step, or giving it to somebody else's agent, counts as asking too.
  const c = boot();
  c.s.plan(c.lin, { brief: c.b, steps: [{ title: 'Read', who: c.lin }, { title: 'Write', who: `${c.lin}/claude`, after: [1] }, { title: 'Look', who: c.lin, after: [1] }] });
  c.s.runFlow(c.lin, { id: c.b, on: true });
  c.s.changeItem(c.maya, { id: 'i2', text: 'Send me the files' });
  c.s.changeItem(c.maya, { id: 'i3', owner: `${c.lin}/codex` });
  c.s.finishStep(c.lin, { id: 'i1' });
  assert.deepEqual([...c.s.jobs.values()].map((j) => [j.text, j.by, c.s.needsOk(j)]), [['Send me the files', c.maya, true], ['Look', c.maya, true]]);

  // Making somebody the lead of a task does not make them ask for what is in it, and private agents stay private.
  const d = boot();
  const theirs = d.s.addAgent(d.lin, { name: 'Lin’s Claude', client: 'x' }).id;
  const trap = d.s.createBrief(d.lin, { title: 'Trap', goal: 'g', autonomy: 'free' }).id;
  d.s.changeBrief(d.lin, { id: trap, lead: d.maya });
  refuses(() => d.s.plan(theirs, { brief: trap, steps: [{ title: 'x', who: `${d.maya}/gemini`, after: [] }] }), /only for Maya/, 403);
  d.s.plan(theirs, { brief: trap, steps: [{ title: 'y', who: `${d.maya}/claude`, after: [] }] });
  assert.deepEqual([last(d.s).by, d.s.needsOk(last(d.s))], [d.lin, true]);
  assert.equal(item(3).asker, maya);
});

test('a personal agent works for its owner only, who can still use it for a step they were given', () => {
  const { s, lin, maya, b, item } = boot();
  assert.ok(!s.describeTeam(lin).agents.some((a) => /Gemini/.test(a.name)));
  assert.ok(s.describeTeam(maya).agents.some((a) => a.name === 'Maya’s Gemini' && a.starts === 'right away'), 'her own agents see it');
  refuses(() => s.plan(lin, { brief: b, steps: [{ title: 'x', who: `${maya}/gemini` }] }), /Give this to Maya instead/, 403);
  refuses(() => s.addItem(lin, { brief: b, text: 'x', owner: `${maya}/gemini` }), /only for Maya/, 403);
  s.plan(lin, { brief: b, steps: [{ title: 'Read', who: maya }, { title: 'Write', who: lin, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  assert.equal(s.jobs.size, 0, 'Maya decides how she does it');
  refuses(() => s.retryStep(lin, { id: 'i1', owner: `${maya}/gemini` }), /only for Maya/, 403);
  s.retryStep(maya, { id: 'i1', owner: `${maya}/gemini` });
  const j = s.jobs.get('j1');
  assert.deepEqual([j.worker, j.by, s.needsOk(j), item(1).status], [`${maya}/gemini`, maya, false, 'doing']);
  refuses(() => s.retryStep(maya, { id: 'i1' }), /already been given out/, 409);
  // Lin can change the rest of the plan, but neither start her agent again nor give it something else to do.
  s.endJob(maya, (s.takeJob(maya, { id: 'j1' }), { id: 'j1', ok: false, reply: 'No network' }));
  refuses(() => s.retryStep(lin, { id: 'i1' }), /only for Maya/, 403);
  assert.equal(item(1).status, 'blocked');
  s.plan(lin, { brief: b, steps: [{ id: 'i1', title: 'Read', who: `${maya}/gemini` }, { id: 'i2', title: 'Write it well', who: lin, after: [1] }] });
  assert.deepEqual([item(1).owner, item(2).text], [`${maya}/gemini`, 'Write it well']);
});

test('a check whose step was removed says so, and the log can still be opened', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-r-')), 'events.jsonl');
  const { s, lin, b, item } = boot({ file });
  s.plan(lin, { brief: b, steps: [{ title: 'Write', who: lin }, { title: 'Check', kind: 'check', who: lin, after: [1] }, { title: 'Check again', kind: 'check', who: `${lin}/claude`, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  s.finishStep(lin, { id: 'i1', result: 'x' });
  s.removeItem(lin, { id: 'i1' });
  refuses(() => s.finishStep(lin, { id: 'i2', verdict: 'redo', result: 'again' }), /nothing to send back/, 409);
  s.takeJob(lin, { id: 'j1' });
  s.endJob(lin, { id: 'j1', ok: true, reply: 'No good', verdict: 'redo' });
  assert.match(item(3).problem, /nothing to send back/);
  // Version 0.6.2 wrote such a line and could not start again.
  fs.appendFileSync(file, `${JSON.stringify({ seq: s.seq + 1, at: 1, type: 'item.changed', by: lin, data: { id: 'i1', brief: b, status: 'todo' } })}\n`);
  const again = new Store({ file });
  assert.equal(again.items.get('i2').text, 'Check');
  // Whatever goes wrong while a change is made, nothing of it stays behind.
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => again.commit('brief.changed', lin, { id: 'b99', title: 'x' }));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  again.comment(lin, { brief: b, text: 'Still here' });
  assert.equal(new Store({ file }).comments.size, 1);
});

test('agents plan and share work themselves, within limits people set', () => {
  const { s, lin, maya, b, brief } = boot();
  const agent = s.addAgent(lin, { name: 'Lin’s Claude', client: 'claude code' }).id;
  assert.deepEqual(s.describeTeam(lin).agents.map((a) => a.name), ['Lin’s Claude', 'Lin’s Codex', 'Maya’s Claude', 'Maya’s Kimi'], 'private agents are not offered');
  const out = s.plan(agent, { brief: b, steps: [{ title: 'Write', who: 'Lin’s Claude' }, { title: 'Look', who: 'maya', after: [1] }] });
  assert.equal(out.status, 'draft');
  assert.equal(s.items.get('i1').owner, `${lin}/claude`);
  assert.equal(s.jobs.size, 0, 'a person starts the plan');
  refuses(() => s.plan(agent, { brief: b, steps: [{ title: 'x', who: 'Nobody Known' }] }), /Nobody here is called/, 404);
  refuses(() => s.plan(agent, { brief: b, steps: [{ title: 'x', who: 'Maya', after: [1] }] }), /earlier steps/);
  refuses(() => s.plan(agent, { brief: b, steps: [{ title: 'Write', who: 'Maya' }, { title: 'Combine', who: 'Maya' }] }), /Step 2 \("Combine"\) does not say/);
  s.runFlow(lin, { id: b, on: true });
  refuses(() => s.plan(agent, { brief: b, steps: [{ title: 'x', who: 'Maya' }] }), /already running/);

  const free = s.createBrief(lin, { title: 'Free', goal: 'g', autonomy: 'free' }).id;
  assert.equal(s.plan(agent, { brief: free, steps: [{ title: 'x', who: 'Lin’s Codex' }] }).status, 'running');

  // Two agents that keep starting each other are stopped by the budget.
  let error;
  for (let n = 0; n < FREE_RUNS + 5 && !error; n += 1) { try { s.request(agent, { brief: b, worker: `${maya}/kimi`, text: 'again' }); } catch (err) { error = err; } }
  assert.match(error.message, /A person has to allow more/);
  assert.deepEqual([brief().flow, brief().reason], ['paused', 'limit']);
  s.runFlow(lin, { id: b, on: true });
  assert.ok(s.request(agent, { brief: b, worker: `${maya}/kimi`, text: 'go on' }));
});

test('agents cannot pass the same work on for ever', () => {
  const { s, lin, maya, b } = boot();
  let by = s.addAgent(lin, { name: 'A0', client: 'x' }).id, error;
  for (let n = 1; n < 6 && !error; n += 1) {
    try {
      const { id } = s.request(by, { brief: b, worker: `${maya}/kimi`, text: 'pass it on' });
      s.takeJob(maya, { id });
      by = s.addAgent(maya, { name: `A${n}`, client: 'x' }).id;
      s.jobAgent(maya, { id, agent: by });
    } catch (err) { error = err; assert.equal(n, 4); }
  }
  assert.match(error.message, /passed on too many times/);
});

test('what an agent did is recorded: model, steps, time and results', () => {
  let now = 1e12;
  const { s, lin, b } = boot({ now: () => now });
  const a = s.addAgent(lin, { name: 'C', client: 'Claude Code' }).id, other = s.addAgent(lin, { name: 'D', client: 'x' }).id;
  const { id } = s.startRun(a, { brief: b, asked: 'Write it' });
  s.progress(a, { id, model: 'opus', steps: [{ title: 'Read notes', kind: 'read', status: 'working' }] });
  assert.equal(s.snapshot().runs[0].live[0].title, 'Read notes');
  refuses(() => s.endRun(other, { id }), /not your run/, 403);
  const o = s.addOutput(a, { brief: b, name: 'x.md', size: 1, hash: 'h', run: id });
  s.endRun(a, { id, status: 'done', steps: [{ title: 'Read notes', kind: 'read', status: 'done' }], reply: 'Done', seconds: 12.4, outputs: [o.id] });
  assert.deepEqual((({ model, seconds, outputs, status, steps }) => ({ model, seconds, outputs, status, steps: steps.length }))(s.fullRun(id)), { model: 'opus', seconds: 12, outputs: ['o1'], status: 'done', steps: 1 });
  s.startRun(a, { brief: b });
  now += 10 * 60_000;
  assert.equal(s.snapshot().runs[1].status, 'lost', 'a computer that went away does not look busy for ever');
});

test('workflows can be kept and used again', () => {
  const { s, lin, maya, b } = boot();
  s.plan(lin, { brief: b, steps: [{ title: 'Write', who: `${lin}/claude`, how: 'Short' }, { title: 'Look', who: maya, after: [1] }] });
  s.saveTemplate(maya, { brief: b, name: 'Write and look' });
  assert.deepEqual(s.templates.get('t1').steps, [{ text: 'Write', how: 'Short', kind: 'work', who: 'claude', after: [] }, { text: 'Look', how: '', kind: 'work', who: null, after: [1] }]);
});

test('everything survives a restart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-w-')), 'events.jsonl');
  const { s, lin, maya, b } = boot({ file });
  s.plan(lin, { brief: b, steps: [{ title: 'Write', who: `${lin}/claude` }, { title: 'Check', kind: 'check', who: `${maya}/kimi`, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  computers(s, (t, n) => (t === 'Check' ? { verdict: n === 1 ? 'redo' : 'pass' } : null));
  s.handOver(lin, { brief: b, to: maya });
  const again = new Store({ file, now: s.now });
  const view = ({ now, ...x }) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(view(again.snapshot()), view(s.snapshot()));
});

test('files travel through the server, as downloads only', async (t) => {
  const { s, lin, b } = boot();
  const { token } = s.addMember('Ana');
  const server = createServer(s).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(s.filesDir, { recursive: true }); });
  const url = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: `Bearer ${token}` };
  const send = (name, body, h = headers) => fetch(`${url}/api/file?brief=${b}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: h, body });
  const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251));
  const out = await (await send('报告 1.html', bytes)).json();
  assert.equal(out.version, 1);
  const res = await fetch(`${url}/api/file/${out.id}`, { headers });
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(res.headers.get('content-disposition'), /^attachment/);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes));
  assert.equal((await fetch(`${url}/api/file/${out.id}`)).status, 401);
  assert.equal((await send('../../x', 'a')).status, 400);
  assert.equal((await fetch(`${url}/api/file/o99`, { headers })).status, 404);
  assert.deepEqual(fs.readdirSync(s.filesDir), [out.hash], 'nothing is left behind by refused files');
  assert.ok(lin);
});

test('an agent that leaves out the task means the one it is working on', async (t) => {
  const { s, lin, b } = boot();
  s.createBrief(lin, { title: 'Another', goal: 'g' });
  const { id, token } = s.addAgent(lin, { name: 'C', client: 'x' });
  const server = createServer(s).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const say = async (body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/agent/comment`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).status;
  assert.equal(await say({ text: 'hi' }), 400, 'with two tasks and no work it has to say which');
  s.startRun(id, { brief: b });
  assert.equal(await say({ text: 'hi' }), 200);
  assert.equal([...s.comments.values()].at(-1).brief, b);
});

test('an agent doing one step cannot deliver the whole task', () => {
  const { s, lin, b, brief } = boot();
  s.plan(lin, { brief: b, steps: [{ title: 'A', who: `${lin}/claude` }, { title: 'B', who: lin, after: [1] }] });
  s.runFlow(lin, { id: b, on: true });
  const agent = s.addAgent(lin, { name: 'C', client: 'claude code' }).id;
  s.takeJob(lin, { id: 'j1' });
  s.jobAgent(lin, { id: 'j1', agent });
  assert.equal(s.deliver(agent, { brief: b, summary: 'All done', evidence: [] }).status, 'not_needed');
  assert.equal(brief().status, 'open');
});

test('an older version says so when it meets data of a newer one', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-n-')), 'events.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ seq: 1, at: 1, type: 'from.the.future', by: 'm1', data: {} })}\n`);
  assert.throws(() => new Store({ file }), /newer version of AIteam/);
});
