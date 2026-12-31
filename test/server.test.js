import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import readline from 'node:readline';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { runDemo } from '../src/demo.js';
import { TOOLS } from '../src/mcp.js';

async function boot(t) {
  const store = new Store();
  const human = store.addMember('Lin');
  const agent = store.addAgent(human.id, { name: 'Claude', client: 'Claude Code' });
  store.createBrief(human.id, { title: 'Launch', goal: 'Sell', done_when: 'Paid' });
  const server = createServer(store, { info: {} }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, token, body) => {
    const res = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { store, human, agent, url, call };
}

test('an agent can never approve its own request', async (t) => {
  const { call, agent, human } = await boot(t);
  const gate = { kind: 'deploy', action: 'Deploy', because: 'Ready', reversible: false };
  assert.equal((await call('/api/agent/gate', agent.token, gate)).body.status, 'open');
  assert.equal((await call('/api/human/gate', agent.token, { id: 'g1', verdict: 'approved' })).status, 403);
  assert.equal((await call('/api/human/gate', 'nope', { id: 'g1', verdict: 'approved' })).status, 401);
  assert.equal((await call('/api/human/gate', undefined, { id: 'g1', verdict: 'approved' })).status, 401);
  assert.equal((await call('/api/state', agent.token)).status, 403);
  assert.equal((await call('/api/human/gate', human.token, { id: 'g1', verdict: 'approved' })).status, 200);
});

test('wait returns as soon as the human decides', async (t) => {
  const { call, agent, human } = await boot(t);
  await call('/api/agent/gate', agent.token, { kind: 'deploy', action: 'Deploy', because: 'Ready', reversible: true });
  const started = Date.now();
  const waiting = call('/api/agent/wait', agent.token, { id: 'g1', seconds: 20 });
  await new Promise((r) => setTimeout(r, 100));
  await call('/api/human/gate', human.token, { id: 'g1', verdict: 'denied', note: 'Not today' });
  assert.deepEqual((await waiting).body, { id: 'g1', status: 'denied', note: 'Not today', by: 'Lin' });
  assert.ok(Date.now() - started < 3000);
});

test('state never exposes tokens, and odd requests are refused', async (t) => {
  const { call, human, url } = await boot(t);
  assert.ok(!JSON.stringify((await call('/api/state', human.token)).body).includes('tokenHash'));
  assert.equal((await call('/api/human/constructor', human.token, {})).status, 404);
  assert.equal((await call('/api/human/brief', human.token, { title: 'x'.repeat(300_000) })).status, 413);
  const { port } = new URL(url);
  const status = await new Promise((r) => http.get({ port, host: '127.0.0.1', path: '/../package.json' }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(status, 404);
});

test('the MCP bridge works end to end over stdio', async (t) => {
  const { agent, url } = await boot(t);
  const child = spawn(process.execPath, ['bin/aiteam.js', 'mcp'], { env: { ...process.env, AITEAM_URL: url, AITEAM_TOKEN: agent.token }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const rpc = async (method, params) => { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'); return JSON.parse((await lines.next()).value); };
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.equal((await rpc('tools/list')).result.tools.length, TOOLS.length);
  const ok = await rpc('tools/call', { name: 'decide', arguments: { topic: 'price', choice: '$12', why: 'market' } });
  assert.equal(JSON.parse(ok.result.content[0].text).status, 'recorded');
  const bad = await rpc('tools/call', { name: 'gate', arguments: { kind: 'deploy', action: 'x', because: 'y' } });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /reversible/);
  assert.equal((await rpc('nope')).error.code, -32601);
});

test('the demo runs to the end', async (t) => {
  const store = new Store();
  const server = createServer(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  store.on('change', (e) => { if (e.type === 'delivery.made') setTimeout(() => { if (store.gates.get('g1').status === 'open') store.decideGate('m1', { id: 'g1', verdict: 'approved' }); }, 20); });
  await runDemo(store, `http://127.0.0.1:${server.address().port}`, { pace: 1 }).done;
  assert.deepEqual(store.metrics(), { reached: 3, settled: 2, done: 0 });
});

test('MCP over HTTP: works for agents, refuses everyone else', async (t) => {
  const { store, agent, human, url } = await boot(t);
  const rpc = (body, headers = {}) => fetch(`${url}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${agent.token}`, Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
  assert.equal(store.agents.get(agent.id).connected, undefined);
  const init = await (await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2099-01-01' } })).json();
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.ok(store.agents.get(agent.id).connected);
  assert.equal((await rpc({ method: 'notifications/initialized' })).status, 202);
  const call = async (name, args) => (await (await rpc({ id: 2, method: 'tools/call', params: { name, arguments: args } })).json()).result;
  assert.equal(JSON.parse((await call('sync', {})).content[0].text).you, 'Claude');
  assert.equal((await call('checkin', {})).isError, true);
  assert.equal((await rpc({ id: 3, method: 'ping' }, { Authorization: '' })).status, 401);
  assert.equal((await rpc({ id: 3, method: 'ping' }, { Authorization: `Bearer ${human.token}` })).status, 401);
  assert.equal((await rpc({ id: 3, method: 'ping' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${url}/mcp`, { headers: { Authorization: `Bearer ${agent.token}` } })).status, 405);
});

test('windows get the whole view once and then only what changed; older windows always get all of it', async (t) => {
  const { store, human, url } = await boot(t);
  const listen = async (query) => {
    const stop = new AbortController();
    t.after(() => stop.abort());
    const res = await fetch(`${url}/api/events${query}`, { headers: { Authorization: `Bearer ${human.token}` }, signal: stop.signal });
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    return async () => { while (!text.includes('\n\n')) text += (await reader.read()).value; const [first, ...rest] = text.split('\n\n'); text = rest.join('\n\n'); return JSON.parse(first.replace(/^data: /, '')); };
  };
  const now = await listen('?changes&background'), old = await listen('?background');
  const [whole, all] = [await now(), await old()];
  assert.deepEqual(Object.keys(whole).sort(), Object.keys(all).sort());
  store.comment(human.id, { brief: 'b1', text: 'Hello' });
  const [change, again] = [await now(), await old()];
  assert.equal(change.comments[0].text, 'Hello');
  assert.ok(!('briefs' in change) && !('decisions' in change), 'unchanged parts stay away');
  const strip = ({ now: _, ...x }) => x;
  assert.deepEqual(strip({ ...whole, ...change }), strip(again), 'together they are the same');
});

test('waiting for something that is not there, or goes away, is answered and never stops the server', async (t) => {
  const { store, human, agent, call } = await boot(t);
  const wait = (id) => call('/api/agent/wait', agent.token, { id, seconds: 5 });
  assert.equal((await wait('i1')).status, 404);
  assert.equal((await wait('nonsense')).status, 404);
  const { id } = store.ask(agent.id, { to: 'human', question: 'Which one?' });
  const waiting = wait(id);
  await new Promise((r) => setTimeout(r, 100));
  const kept = store.questions.get(id);
  store.questions.delete(id);
  store.comment(human.id, { brief: 'b1', text: 'hello' }); // any change makes the waiting call look again
  assert.equal((await waiting).status, 404);
  store.questions.set(id, kept);
  assert.equal((await call('/api/agent/sync', agent.token, {})).status, 200);
});
