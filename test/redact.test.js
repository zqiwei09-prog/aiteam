import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/redact.js';
import { Store } from '../src/store.js';

test('removes common credentials', () => {
  for (const secret of [
    'sk-ant-api03-' + 'a1B2'.repeat(8), 'sk_live_' + 'x9'.repeat(12), 'ghp_' + 'Z'.repeat(36), 'AKIA' + 'ABCD1234EFGH5678', 'xoxb-1234567890-abcdef',
  ]) assert.ok(!redact(`key ${secret} end`).includes(secret), secret);
  assert.equal(redact('postgres://app:hunter22@db/x'), 'postgres://app:[redacted]@db/x');
  assert.equal(redact('DB_PASSWORD=hunter2222'), 'DB_PASSWORD=[redacted]');
});

test('leaves ordinary text alone', () => {
  for (const s of ['Token refresh happens every 5 minutes', 'Use http://localhost:4317/a@b', 'risk-based-approach for the task', 'Preis: 12 € für jede Person']) assert.equal(redact(s), s);
});

test('nothing secret reaches the log', () => {
  const s = new Store(); const seen = [];
  const h = s.addMember('L').id; const a = s.addAgent(h, { name: 'A', client: 'x' }).id;
  s.on('change', (e) => seen.push(JSON.stringify(e)));
  s.createBrief(h, { title: 't', goal: 'g', done_when: 'd' });
  s.deliver(a, { summary: 'ok', evidence: [{ check: 'curl', result: 'api_key=abcdef123456' }] });
  assert.ok(!seen.join().includes('abcdef123456'));
});
