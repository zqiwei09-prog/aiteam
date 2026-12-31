import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import http from 'node:http';
import net from 'node:net';
import { createGateway, joinTeam, parseInvite, remoteLink } from '../src/net.js';
import { parseProxy, relaysThrough, tunnel } from '../src/proxy.js';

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

test('an invitation says where the host is, and versions before 0.6.2 can still read it', () => {
  const hint = { relay: 'https://use1-1.relay.n0.iroh.link./', addresses: ['10.0.10.4:47391', '192.168.1.20:40001'] };
  const link = remoteLink(NODE, SECRET, hint);
  assert.deepEqual(parseInvite(`加入我们：${link}\n谢谢`), { node: NODE, secret: SECRET, hint });
  assert.deepEqual(parseInvite(remoteLink(NODE, SECRET, { addresses: ['10.0.0.1:50000'] })).hint, { addresses: ['10.0.0.1:50000'] });
  const before = /(?:aiteam:\/\/join\/|^)([A-Za-z0-9_-]{64})(?![A-Za-z0-9_-])/.exec(link)[1]; // as 0.6.1 reads it
  assert.equal(`aiteam://join/${before}`, remoteLink(NODE, SECRET));
  // Public addresses are not given away, and nobody can be sent to one.
  assert.equal(remoteLink(NODE, SECRET, { addresses: ['8.8.8.8:53', '127.0.0.1:80', '10.0.0.1:0'] }), remoteLink(NODE, SECRET));
  const forged = Buffer.concat([Buffer.from([1, 8, 8, 8, 8, 0, 53]), Buffer.from('evil.example/x?')]).toString('base64url');
  assert.deepEqual(parseInvite(`${remoteLink(NODE, SECRET)}.${forged}`).hint, { addresses: [] });
  for (const odd of ['.x', '.AA', '._w', '. See you']) assert.equal(parseInvite(`${remoteLink(NODE, SECRET)}${odd}`)?.node, NODE, odd);
});

test('the proxy of the Mac is understood', () => {
  assert.deepEqual(parseProxy('PROXY 127.0.0.1:7897; DIRECT'), { kind: 'http', host: '127.0.0.1', port: 7897 });
  assert.deepEqual(parseProxy('SOCKS5 proxy.office:1080'), { kind: 'socks', host: 'proxy.office', port: 1080 });
  assert.deepEqual(parseProxy('http://user:pw@127.0.0.1:7897/'), { kind: 'http', host: '127.0.0.1', port: 7897 });
  for (const none of ['DIRECT', '', undefined, 'HTTPS secure.proxy:443', 'nonsense']) assert.equal(parseProxy(none), null, String(none));
});

/** Proxies that pass everything on to one local server, whatever name is asked for. */
async function proxies(t) {
  const asked = [];
  const far = net.createServer((s) => { s.on('error', () => {}); s.on('data', (d) => s.write(`far:${d}`)); }).listen(0, '127.0.0.1');
  await once(far, 'listening');
  const on = () => net.connect(far.address().port, '127.0.0.1');
  const web = http.createServer().listen(0, '127.0.0.1');
  web.on('connect', (req, s) => { asked.push(req.url); if (req.url.startsWith('no.')) { s.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; } const o = on(); s.write('HTTP/1.1 200 OK\r\nX: y\r\n\r\nearly'); o.pipe(s).pipe(o); });
  const socks = net.createServer((s) => { s.on('error', () => {}); s.once('data', () => { s.write(Buffer.from([5, 0])); s.once('data', (d) => { asked.push(`${d.subarray(5, 5 + d[4])}:${d.readUInt16BE(5 + d[4])}`); s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); const o = on(); o.pipe(s).pipe(o); }); }); }).listen(0, '127.0.0.1');
  await Promise.all([once(web, 'listening'), once(socks, 'listening')]);
  t.after(() => { for (const s of [far, web, socks]) s.close(); web.closeAllConnections(); });
  return { asked, web: { kind: 'http', host: '127.0.0.1', port: web.address().port }, socks: { kind: 'socks', host: '127.0.0.1', port: socks.address().port } };
}

test('a way out through both kinds of proxies, and an honest failure', async (t) => {
  const { asked, web, socks } = await proxies(t);
  const talk = async (proxy, first) => { const s = await tunnel(proxy, 'relay.example', 443); s.write('hello'); let got = ''; for await (const d of s) { got += d; if (got.includes('far:hello')) break; } assert.equal(got, `${first}far:hello`); s.destroy(); };
  await talk(web, 'early'); // what comes together with the proxy's answer is not lost
  await talk(socks, '');
  assert.deepEqual(asked, ['relay.example:443', 'relay.example:443']);
  await assert.rejects(tunnel(web, 'no.example'), /refused/);
  await assert.rejects(tunnel({ kind: 'http', host: '127.0.0.1', port: 1 }, 'x.example'), /ECONNREFUSED/);
  const via = await relaysThrough(web, ['https://no.example./', 'https://two.example/']);
  assert.equal(new Set(via.urls.values()).size, 2);
  assert.match(via.urls.get('https://no.example./'), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal((await fetch(`${via.urls.get('https://no.example./')}ping`)).status, 502);
  via.close();
});
