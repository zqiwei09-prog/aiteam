import test from 'node:test';
import assert from 'node:assert/strict';
import { lanAddress, parseTeamLink, waitingCount } from '../app/links.js';

test('invitation links are checked before the app opens them', () => {
  const token = 'ath_' + 'a'.repeat(32);
  assert.deepEqual(parseTeamLink(` http://lin.local:4317/#token=${token}\n`), { href: `http://lin.local:4317/#token=${token}`, host: 'lin.local:4317' });
  for (const bad of ['', 'hello', 'http://lin.local:4317/', `file:///x#token=${token}`, `javascript:alert(1)#token=${token}`, 'http://x/#token=ata_' + 'a'.repeat(32), `http://a:b@x/#token=${token}`]) assert.equal(parseTeamLink(bad), null, bad);
});

test('the waiting count is read from the title', () => {
  assert.equal(waitingCount('(12) AIteam'), 12);
  assert.equal(waitingCount('AIteam'), 0);
});

test('the shared address is one teammates can reach', () => {
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)], utun4: [v4('198.18.0.1')], en0: [{ family: 'IPv6', address: 'fe80::1', internal: false }, v4('192.168.1.20')] }), '192.168.1.20');
  assert.equal(lanAddress({ utun4: [v4('10.8.0.2')], en0: [v4('192.168.1.20')] }), '192.168.1.20');
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)] }), null);
});
