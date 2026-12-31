import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, overlaps, slug } from '../src/store.js';

const BRIEF = { title: 'Launch', goal: 'Sell', done_when: 'Someone can pay' };
function setup(opts) {
  const s = new Store(opts);
  const human = s.addMember('Lin').id;
  const a = s.addAgent(human, { name: 'Claude', client: 'Claude Code' }).id;
  const b = s.addAgent(human, { name: 'Codex', client: 'Codex' }).id;
  s.createBrief(human, BRIEF);
  return { s, human, a, b };
}
const pick = (choice, topic = 'Trial length') => ({ topic, choice, why: 'because' });

test('agents settle a conflict without a human', () => {
  const { s, a, b } = setup();
  assert.equal(s.decide(a, pick('14 days')).status, 'recorded');
  const clash = s.decide(b, pick('7 days', 'trial-length'));
  assert.equal(clash.status, 'conflict');
  assert.equal(clash.with.choice, '14 days');
  assert.equal(s.sync(a).inbox.conflicts.length, 1);
  assert.equal(s.concede(b, { conflict: clash.conflict, why: 'fine' }).now_active, '14 days');
  assert.deepEqual(s.metrics(), { reached: 0, settled: 1, done: 0 });
  assert.deepEqual(s.sync(a).brief.decisions.map((d) => d.choice), ['14 days']);
});

test('the same choice is agreement and changing your own is not a conflict', () => {
  const { s, a, b } = setup();
  s.decide(a, pick('14 days'));
  assert.equal(s.decide(b, pick('14 Days.')).status, 'already_agreed');
  assert.equal(s.decide(a, pick('10 days')).status, 'recorded');
  assert.equal(s.conflicts.size, 0);
});

test('a human decision settles a dispute and cannot be overridden by agents', () => {
  const { s, human, a, b } = setup();
  s.decide(a, pick('14 days'));
  s.decide(b, pick('7 days'));
  s.decide(human, pick('30 days'));
  assert.equal(s.conflicts.get('c1').status, 'settled');
  assert.deepEqual(s.sync(a).brief.decisions.map((d) => d.choice), ['30 days']);
  assert.throws(() => s.decide(a, pick('14 days')), /cannot override/);
});

test('a third agent cannot pile onto an open dispute or concede for others', () => {
  const { s, human, a, b } = setup();
  const c = s.addAgent(human, { name: 'Kimi', client: 'Kimi CLI' }).id;
  s.decide(a, pick('14 days'));
  s.decide(b, pick('7 days'));
  assert.throws(() => s.decide(c, pick('3 days')), /in dispute/);
  assert.throws(() => s.concede(c, { conflict: 'c1', why: 'x' }), /involved/);
});

test('questions go to whoever decided the topic, otherwise to a human', () => {
  const { s, a, b } = setup();
  s.decide(b, pick('Stripe', 'payments'));
  assert.equal(s.ask(a, { question: 'Which URL?', topic: 'Payments' }).routed_to, 'Codex');
  assert.equal(s.ask(a, { question: 'Yearly?', topic: 'yearly' }).routed_to, 'human');
  assert.throws(() => s.answer(a, { question: 'q1', answer: 'me' }), /not addressed/);
  s.answer(b, { question: 'q1', answer: '/welcome', sure: true });
  assert.equal(s.sync(a).inbox.results[0].answer, '/welcome');
  assert.equal(s.sync(a).inbox.results.length, 0, 'results are shown once');
});

test('unsure answers and long back-and-forth reach a human', () => {
  const { s, a, b } = setup();
  s.ask(a, { question: '1', to: 'codex' });
  assert.equal(s.answer(b, { question: 'q1', answer: 'maybe', sure: false }).status, 'passed_to_human');
  assert.equal(s.questions.get('q1').reachedHuman, true);
  s.ask(b, { question: '2', to: 'Claude', follow_up_to: 'q1' });
  s.ask(a, { question: '3', to: 'Codex', follow_up_to: 'q2' });
  assert.equal(s.ask(b, { question: '4', to: 'Claude', follow_up_to: 'q3' }).routed_to, 'human');
});

test('unanswered questions and conflicts escalate once, after the time limit', () => {
  let now = 1000;
  const { s, a, b } = setup({ now: () => now, escalateAfterMs: 500 });
  s.ask(a, { question: '1', to: 'Codex' });
  s.decide(a, pick('x')); s.decide(b, pick('y'));
  now = 1400; s.tick();
  assert.equal(s.metrics().reached, 0);
  now = 1500; s.tick(); const { seq } = s; s.tick();
  assert.equal(s.metrics().reached, 2);
  assert.equal(s.seq, seq);
});

test('only reversible actions can be allowed automatically', () => {
  const { s, human, a } = setup();
  const req = { kind: 'merge', action: 'Merge PR 4', because: 'Tests pass', reversible: true };
  assert.equal(s.gate(a, req).status, 'open');
  s.setPolicy(human, { kind: 'merge', mode: 'auto' });
  assert.equal(s.gate(a, req).status, 'approved');
  assert.equal(s.gate(a, { ...req, reversible: false }).status, 'open');
  assert.throws(() => s.gate(a, { ...req, action: 'x'.repeat(141) }), /limit is 140/);
  s.decideGate(human, { id: 'g1', verdict: 'denied' });
  assert.throws(() => s.decideGate(human, { id: 'g1', verdict: 'approved' }), /already denied/);
});

test('review: changes reopen the brief, acceptance closes it', () => {
  const { s, human, a } = setup();
  s.deliver(a, { summary: 'done', evidence: [] });
  assert.throws(() => s.review(human, { id: 'r1', verdict: 'changes' }), /"note" is required/);
  s.review(human, { id: 'r1', verdict: 'changes', note: 'Fix the button' });
  assert.equal(s.sync(a).brief.changes_requested, 'Fix the button');
  s.deliver(a, { summary: 'done again', evidence: [{ check: 'clicked', result: 'works' }] });
  s.review(human, { id: 'r2', verdict: 'accepted' });
  assert.throws(() => s.checkin(a, { brief: 'b1', doing: 'more' }), /closed/);
});

test('check-in warns about overlapping areas', () => {
  const { s, a, b } = setup();
  s.checkin(a, { doing: 'billing', scope: ['api/billing/**'] });
  assert.equal(s.checkin(b, { doing: 'invoices', scope: ['./api/billing/invoice.ts'] }).overlap[0].agent, 'Claude');
  assert.equal(overlaps('api/bill', 'api/billing'), false);
  assert.equal(slug(' Länge der Prüfung! '), 'länge-der-prüfung');
});

test('state survives a restart, including after a write cut off by a crash', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-')), 'events.jsonl');
  const { s, a, b, human } = setup({ file });
  s.decide(a, pick('14 days')); s.decide(b, pick('7 days'));
  s.settleConflict(human, { id: 'c1', winner: 'd2' });
  const { now: _, ...before } = s.snapshot();
  fs.appendFileSync(file, '{"seq":99,"ty');
  const again = new Store({ file });
  const { now: __, ...after } = again.snapshot();
  assert.deepEqual(after, before);
  again.decide(a, pick('blue', 'colour'));
  assert.equal(new Store({ file }).decisions.get('d3').choice, 'blue');
});

test('revoked agents lose access', () => {
  const { s, human } = setup();
  const { id, token } = s.addAgent(human, { name: 'Temp', client: 'x' });
  assert.equal(s.authenticate(token).id, id);
  s.revokeAgent(human, { id });
  assert.equal(s.authenticate(token), null);
});

test('one invitation lets the whole team in, until it expires or is reset', () => {
  let now = 1000;
  const { s, human } = setup({ now: () => now });
  const { secret } = s.currentInvite(human);
  assert.equal(s.currentInvite(human).secret, secret);
  const maya = s.join({ secret, name: 'Maya' });
  assert.equal(s.authenticate(maya.token).kind, 'member');
  assert.throws(() => s.join({ secret, name: 'maya' }), /already on this team/);
  assert.throws(() => s.join({ secret: 'x', name: 'Eve' }), /expired or was reset/);
  assert.throws(() => s.resetInvite(maya.id), /Only Lin/);
  s.resetInvite(human);
  assert.throws(() => s.join({ secret, name: 'Jun' }), /expired or was reset/);
  const later = s.currentInvite(human).secret;
  now += 8 * 86_400_000;
  assert.throws(() => s.join({ secret: later, name: 'Jun' }), /expired or was reset/);
  assert.ok(!JSON.stringify(s.snapshot()).includes(later), 'the secret is never part of the shared view');
});

test('removing someone ends their access and their agents\'; only the host can, but anyone can leave', () => {
  const { s, human } = setup();
  const maya = s.addMember('Maya'), jun = s.addMember('Jun');
  const kimi = s.addAgent(maya.id, { name: 'Kimi', client: 'Kimi CLI' });
  s.gate(kimi.id, { kind: 'deploy', action: 'Deploy', because: 'Ready', reversible: true });
  assert.throws(() => s.removeMember(jun.id, { id: maya.id }), /Only Lin/);
  assert.throws(() => s.revokeAgent(jun.id, { id: kimi.id }), /Only Lin/);
  assert.throws(() => s.removeMember(human, { id: human }), /cannot be removed/);
  s.removeMember(maya.id, { id: maya.id });
  assert.equal(s.authenticate(maya.token), null);
  assert.equal(s.authenticate(kimi.token), null);
  assert.equal(s.gates.get('g1').status, 'withdrawn');
  assert.equal(s.snapshot().names[maya.id], 'Maya', 'history keeps the name');
});

test('requests go to the right person and can be handed over', () => {
  const { s, human, a } = setup();
  const maya = s.addMember('Maya').id;
  const kimi = s.addAgent(maya, { name: 'Kimi', client: 'Kimi CLI' }).id;
  s.gate(kimi, { kind: 'deploy', action: 'Deploy', because: 'Ready', reversible: true });
  s.ask(kimi, { question: 'Yearly?', to: 'human' });
  const who = () => { const v = s.snapshot(); return [v.gates[0].for, v.questions[0].for]; };
  assert.deepEqual(who(), [maya, human], 'its owner approves, the task lead answers');
  s.route(human, { id: 'q1', to: maya });
  assert.deepEqual(who(), [maya, maya]);
  s.changeBrief(human, { id: 'b1', lead: maya });
  s.removeMember(human, { id: maya });
  assert.equal(s.responsible({ id: 'x', brief: 'b1' }), human, 'falls back to the host');
  assert.throws(() => s.route(human, { id: 'g1', to: human }), /already dealt with/);
  assert.equal(s.agents.get(a).revoked, undefined);
});

test('agent states show who is waiting for whom', () => {
  let now = 1_000_000;
  const { s, human, a, b } = setup({ now: () => now });
  const state = (id) => { const { state: x, on } = s.agentState(s.agents.get(id)); return on ? `${x} ${s.nameOf(on)}` : x; };
  assert.equal(state(a), 'new');
  s.markConnected(a); s.markConnected(b);
  assert.equal(state(a), 'idle');
  s.checkin(a, { doing: 'billing' });
  assert.equal(state(a), 'working');
  now += 16 * 60_000;
  assert.equal(state(a), 'quiet');
  s.heard(a);
  assert.equal(state(a), 'working');
  s.ask(a, { question: 'Which URL?', to: 'Codex' });
  assert.equal(state(a), 'waiting Codex');
  s.answer(b, { question: 'q1', answer: 'not sure', sure: false });
  assert.equal(state(a), 'waiting Lin');
  s.answer(human, { question: 'q1', answer: '/welcome' });
  assert.equal(state(a), 'working');
});

test('work items and messages reach the agents they concern', () => {
  const { s, human, a, b } = setup();
  const maya = s.addMember('Maya').id;
  s.changeBrief(human, { id: 'b1', agents: [a] });
  s.addItem(human, { brief: 'b1', text: 'Upgrade page', owner: a });
  s.comment(maya, { brief: 'b1', text: 'Keep it short' });
  s.comment(maya, { brief: 'b1', text: '@codex please check the API' });
  const first = s.sync(a);
  assert.deepEqual(first.inbox.your_items.map((i) => i.text), ['Upgrade page']);
  assert.deepEqual(first.inbox.messages.map((m) => m.text), ['Keep it short'], 'messages to someone else stay out');
  assert.equal(s.sync(a).inbox.messages.length, 0, 'messages are shown once');
  assert.deepEqual(s.sync(b).inbox.messages.map((m) => [m.from, m.mentions_you]), [['Maya (human)', true]]);
  s.changeItem(b, { id: 'i1', status: 'done' });
  assert.equal(s.sync(a).inbox.your_items.length, 0);
  assert.throws(() => s.changeItem(a, { id: 'i1', status: 'nope' }), /must be one of/);
});

test('logs written by version 0.1.0 still open', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-')), 'events.jsonl');
  const old = [['member.added', 'm1', { id: 'm1', name: 'Lin', tokenHash: 'x' }], ['agent.added', 'm1', { id: 'a1', name: 'Codex', client: 'Codex', owner: 'm1', tokenHash: 'y' }],
    ['brief.created', 'm1', { id: 'b1', title: 'T', goal: 'G', done_when: 'D', constraints: '' }], ['agent.connected', 'a1', {}],
    ['gate.requested', 'a1', { id: 'g1', brief: 'b1', kind: 'deploy', reversible: true, auto: false, action: 'Deploy', because: 'Ready' }]];
  fs.writeFileSync(file, old.map(([type, by, data], i) => JSON.stringify({ seq: i + 1, at: 1, type, by, data })).join('\n') + '\n');
  const v = new Store({ file }).snapshot();
  assert.equal(v.team, 'Lin\'s team');
  assert.equal(v.briefs[0].lead, 'm1');
  assert.equal(v.gates[0].for, 'm1');
});

test('an agent that was added but never used makes room for a new one of the same name', () => {
  let now = 1_000_000;
  const s = new Store({ now: () => now });
  const me = s.addMember('Lin').id;
  const old = s.addAgent(me, { name: 'Lin’s Claude', client: 'Claude Code' });
  assert.throws(() => s.addAgent(me, { name: 'Lin’s Claude', client: 'x', reuse: true }), /already used/, 'it may still be about to connect');
  now += 2 * 3600_000;
  const next = s.addAgent(me, { name: 'Lin’s Claude', client: 'Claude Code', reuse: true });
  assert.equal(next.id, old.id);
  assert.equal(s.authenticate(old.token), null);
  assert.deepEqual(s.authenticate(next.token), { kind: 'agent', id: old.id });
  s.markConnected(next.id);
  now += 2 * 3600_000;
  assert.throws(() => s.addAgent(me, { name: 'Lin’s Claude', client: 'x', reuse: true }), /already used/);
});

test('an agent that comes back does not take the place of a newer one', () => {
  let now = 1e12;
  const s = new Store({ now: () => now });
  const lin = s.addMember('Lin').id, bo = s.addMember('Bo').id;
  s.addAgent(lin, { name: 'Lin’s Claude', client: 'c' });
  const newer = s.addAgent(bo, { name: 'Bo’s Codex', client: 'c' });
  s.markConnected(newer.id);
  now += 2 * 3600_000;
  assert.equal(s.addAgent(lin, { name: 'Lin’s Claude', client: 'c', reuse: true }).id, 'a1');
  assert.equal(s.addAgent(lin, { name: 'Lin’s Gemini', client: 'c' }).id, 'a3');
  assert.ok(s.authenticate(newer.token), 'its key still works');
  assert.equal(s.agents.get('a2').owner, bo);
});

test('one person can use several computers, and each looks after its own agents', () => {
  let now = 1e12;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-k-')), 'events.jsonl');
  const s = new Store({ file, now: () => now });
  const lin = s.addMember('Lin'), bo = s.addMember('Bo');
  const tool = (share = 'me') => ({ id: 'claude', name: 'Claude', product: 'Claude Code', ready: true, share });
  s.setTools(bo.id, { tools: [tool()], computer: { name: 'Bo’s Mac', platform: 'darwin' } });
  const { secret } = s.linkComputer(bo.id);
  const second = s.join({ secret, mine: true, computer: { name: 'ThinkPad', platform: 'win32' } });
  assert.deepEqual([second.id, s.authenticate(second.token)], [bo.id, { kind: 'member', id: bo.id, computer: 'k1' }]);
  assert.equal(s.authenticate(bo.token).computer, '');
  assert.throws(() => s.join({ secret, mine: true }), /expired or was already used/);
  const { secret: late } = s.linkComputer(bo.id);
  now += 11 * 60_000;
  assert.throws(() => s.join({ secret: late, mine: true }), /expired/);
  const invite = s.currentInvite(lin.id).secret;
  assert.throws(() => s.join({ secret: invite, mine: true }), /for somebody new/);
  assert.throws(() => s.join({ secret: invite, name: 'Bo' }), /If that is you/);

  s.setTools(bo.id, { tools: [tool('team')], computer: { name: 'ThinkPad', platform: 'win32' } }, 'k1');
  assert.deepEqual(s.workers().map((w) => [w.id, w.name, w.share]), [['m2/claude', 'Bo’s Claude', 'me'], ['m2/claude@k1', 'Bo’s Claude (ThinkPad)', 'team']], 'one does not overwrite the other');
  assert.ok(!JSON.stringify(s.snapshot()).includes('Bo’s Mac'), 'the team need not know what a computer is called');
  const b = s.createBrief(lin.id, { title: 't', goal: 'g' }).id;
  const j = s.request(lin.id, { brief: b, worker: 'm2/claude@k1', text: 'x' }).id;
  assert.throws(() => s.takeJob(bo.id, { id: j }, ''), /another computer/);
  s.takeJob(bo.id, { id: j }, 'k1');
  assert.throws(() => s.endJob(bo.id, { id: j, ok: false }, ''), /another computer/);

  const here = s.addAgent(bo.id, { name: 'Bo’s Claude', client: 'Claude Code', reuse: true }, 'first'), there = s.addAgent(bo.id, { name: 'Bo’s Claude 2', client: 'Claude Code', reuse: true }, 'k1');
  assert.deepEqual([s.pooled(here.id), s.pooled(there.id)], ['m2/claude', 'm2/claude@k1']);
  const again = new Store({ file, now: () => now });
  assert.deepEqual(again.computersOf(bo.id).map((c) => [c.id, c.name, c.platform]), [['first', 'Bo’s Mac', 'darwin'], ['k1', 'ThinkPad', 'win32']]);
  assert.ok(!JSON.stringify(again.computersOf(bo.id)).includes('Hash'));

  // A lost first computer is locked out, with its agents; the person goes on with the other one.
  again.removeComputer(bo.id, { id: 'first' });
  assert.deepEqual([again.authenticate(bo.token), again.authenticate(here.token), again.authenticate(second.token)?.id, again.authenticate(there.token)?.id], [null, null, bo.id, there.id]);
  assert.throws(() => again.removeComputer(bo.id, { id: 'k1' }), /only computer/);
  assert.deepEqual(again.signOut(bo.id, 'k1'), { left: true });
  assert.equal(again.authenticate(second.token), null);

  // Whoever hosts the team can add computers, but the one with the team on it stays.
  const mine = again.join({ secret: again.linkComputer(lin.id).secret, mine: true });
  assert.throws(() => again.removeComputer(lin.id, { id: 'first' }), /hosts the team/);
  assert.deepEqual(again.signOut(lin.id, mine.computer), { left: false });
  assert.ok(again.authenticate(lin.token));
});
