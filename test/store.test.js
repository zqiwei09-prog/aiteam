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
