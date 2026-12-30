import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { createGateway, joinTeam, parseInvite, remoteLink } from '../src/net.js';

const NODE = 'ab'.repeat(32), SECRET = 'cd'.repeat(16);

test('invitations are found inside a message, and anything else is refused', () => {
  const link = remoteLink(NODE, SECRET);
  assert.deepEqual(parseInvite(`Join us!\n\n${link}\n\nSee you`), { node: NODE, secret: SECRET });
  assert.deepEqual(parseInvite(link.split('/').pop()), { node: NODE, secret: SECRET });
  assert.deepEqual(parseInvite(`https://team.example.com/#join=${SECRET}`), { url: 'https://team.example.com', secret: SECRET });
  for (const bad of ['', null, 'hello', 'aiteam://join/short', `${link}extra`, 'https://team.example.com/', `https://a:b@x.example/#join=${SECRET}`, `file:///x#join=${SECRET}`]) assert.equal(parseInvite(bad), null, String(bad));
});

/** The encrypted route needs the internet, so these tests use the plain one; both share everything above the socket. */
async function hosted(t) {
  const store = new Store();
  const lin = store.addMember('Lin');
  store.createBrief(lin.id, { title: 'Launch', goal: 'Sell', done_when: 'Paid' });
  const host = createServer(store, { info: {} }).listen(0, '127.0.0.1');
  await once(host, 'listening');
  const { secret } = store.currentInvite(lin.id);
  const { team } = await joinTeam({ url: `http://127.0.0.1:${host.address().port}`, secret }, 'Maya');
  const gateway = createGateway(team).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const close = (s) => { s.closeAllConnections(); s.close(); };
  t.after(() => { close(gateway); close(host); });
  return { store, lin, host, team, close, url: `http://127.0.0.1:${gateway.address().port}`, headers: { Authorization: `Bearer ${team.token}` } };
}

test('a teammate sees changes live through their own address, and shows up as present', async (t) => {
  const { store, lin, team, url, headers } = await hosted(t);
  const presence = () => store.snapshot().members.find((m) => m.id === team.me).presence;
  assert.equal(presence(), 'offline');
  const reader = (await fetch(`${url}/api/events`, { headers })).body.pipeThrough(new TextDecoderStream()).getReader();
  let seen = (await reader.read()).value;
  assert.equal(presence(), 'active');
  store.comment(lin.id, { brief: 'b1', text: 'hello from Lin' });
  while (!seen.includes('hello from Lin')) seen += (await reader.read()).value;
  assert.equal((await fetch(`${url}/api/human/comment`, { method: 'POST', headers, body: '{"brief":"b1","text":"hi"}' })).status, 200);
  store.removeMember(lin.id, { id: team.me });
  while (!(await reader.read()).done);
  assert.equal((await fetch(`${url}/api/state`, { headers })).status, 401);
});

test('the local address serves the window itself, refuses other websites and says when the host is away', async (t) => {
  const { url, headers, host, close } = await hosted(t);
  assert.match(await (await fetch(`${url}/`)).text(), /<title>AIteam/);
  assert.equal((await fetch(`${url}/api/state`, { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
  close(host);
  const away = await fetch(`${url}/api/state`, { headers });
  assert.equal(away.status, 503);
  assert.match((await away.json()).error, /do not take any action that needs approval/);
});

test('guessing invitations is slowed down', async (t) => {
  const { host } = await hosted(t);
  const statuses = [];
  for (let i = 0; i < 21; i += 1) statuses.push((await fetch(`http://127.0.0.1:${host.address().port}/api/join`, { method: 'POST', body: '{"secret":"x","name":"Eve"}' })).status);
  assert.equal(statuses[0], 403);
  assert.equal(statuses.at(-1), 429);
});
