import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { lanAddress, parseTeamLink } from '../app/links.js';

test('invitation links are checked before the app opens them', () => {
  const token = 'ath_' + 'a'.repeat(32);
  assert.deepEqual(parseTeamLink(` http://lin.local:4317/#token=${token}\n`), { href: `http://lin.local:4317/#token=${token}`, host: 'lin.local:4317' });
  for (const bad of ['', 'hello', 'http://lin.local:4317/', `file:///x#token=${token}`, `javascript:alert(1)#token=${token}`, 'http://x/#token=ata_' + 'a'.repeat(32), `http://a:b@x/#token=${token}`]) assert.equal(parseTeamLink(bad), null, bad);
});

test('the shared address is one teammates can reach', () => {
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)], utun4: [v4('198.18.0.1')], en0: [{ family: 'IPv6', address: 'fe80::1', internal: false }, v4('192.168.1.20')] }), '192.168.1.20');
  assert.equal(lanAddress({ utun4: [v4('10.8.0.2')], en0: [v4('192.168.1.20')] }), '192.168.1.20');
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)] }), null);
});

test('nothing on this Mac is open to the network unless the person says so', () => {
  const main = fs.readFileSync(new URL('../app/main.js', import.meta.url), 'utf8');
  const defaults = /^let settings = (\{.*\});$/m.exec(main)[1];
  const names = [...defaults.matchAll(/(\w+):/g)].map((m) => m[1]);
  assert.equal(new Set(names).size, names.length, 'no setting is defined twice');
  assert.match(defaults, /share: false/);
  assert.match(main, /settings\.share \? '0\.0\.0\.0' : '127\.0\.0\.1'/);
});

test('the window asks for what it missed, after it has started listening', () => {
  // Without this, conversations from before a restart have no agents, and an invitation that was opened is lost.
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const at = source.indexOf('native.ready()');
  assert.ok(at > 0);
  for (const name of ['onUpdate', 'onTeams', 'onInvite', 'onChats', 'onChat', 'onJob', 'onVoice']) { const heard = source.indexOf(`native.${name}(`); assert.ok(heard > 0 && heard < at, name); }
});
