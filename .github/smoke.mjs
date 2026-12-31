// Opens the installed app like a person would, and checks that the main things work on this system. Needs no account.
// Usage: node .github/smoke.mjs <program> [arguments…]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [program, ...more] = process.argv.slice(2);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-smoke-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, test, ms = 60_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await test(); if (v) return v; } catch (err) { last = err; } await wait(250); } throw new Error(`Waited too long for: ${what}${last ? ` (${last.message})` : ''}`); };
const steps = [];
const ok = (what) => { steps.push(what); console.log(`ok  ${what}`); };

/** One copy of the app with its own data, driven through the debugging port of its window. */
async function open(name, port) {
  const child = spawn(program, [...more, `--remote-debugging-port=${port}`], { env: { ...process.env, AITEAM_DATA: path.join(root, name) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
  const page = await until(`the window of ${name}`, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p) => p.type === 'page' && p.url.startsWith('http://localhost')));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map(), errors = [];
  let count = 0;
  socket.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
  const send = (method, params = {}) => new Promise((resolve) => { count += 1; waiting.set(count, resolve); socket.send(JSON.stringify({ id: count, method, params })); });
  await send('Runtime.enable');
  const run = async (code) => { const { result } = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed'); return result.result.value; };
  const shot = async (file) => { const { result } = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('smoke', { recursive: true }); fs.writeFileSync(path.join('smoke', `${file}.png`), Buffer.from(result.data, 'base64')); };
  return { run, shot, errors, log: () => log, body: () => run('return document.body.innerText'), close: () => { try { child.kill(); } catch { /* gone */ } } };
}

let one, two;
try {
  one = await open('first', 9341);
  await until('the first screen', async () => (await one.run('return document.querySelectorAll(".choice button").length')) === 2);
  await one.shot('1-welcome');
  ok('the app opens');
  if (process.platform === 'win32') { const words = await one.body(); if (/\bMac\b/.test(words)) throw new Error(`It speaks of a Mac: ${words}`); ok('no word about a Mac'); }
  await one.run('await window.aiteam.createTeam({ team: "Harbor", name: "Lin" })');
  await until('the team', async () => /Harbor/.test(await one.body()));
  ok('a team can be started');
  const agents = await one.run('return window.aiteam.agents()');
  if (agents.length < 10) throw new Error('Not all agents are known.');
  console.log(`    agents here: ${agents.map((a) => `${a.id} ${a.needs ?? 'ready'}`).join(', ')}`);
  ok('it looks for agents');
  await one.run('location.hash = "settings"');
  await wait(800);
  await one.shot('2-settings');
  const made = await one.run('return window.aiteam.linkComputer()');
  if (made.links.length !== 1) throw new Error(`No link: ${JSON.stringify(made)}`);
  ok('it can be reached from outside, and gives out a link');

  two = await open('second', 9342);
  await until('the second first screen', async () => (await two.run('return document.querySelectorAll(".choice button").length')) === 2);
  const joined = await two.run(`return window.aiteam.addThisComputer(${JSON.stringify(made.links[0].link)})`);
  await until('the team on the second computer', async () => /Harbor/.test(await two.body()));
  ok(`a second computer signs in as the same person (${joined.teams.join()})`);
  await two.run('location.hash = "settings"');
  await until('both computers in the list', async () => (await two.run('return document.querySelectorAll(".members li").length')) > 2);
  await two.shot('3-second-computer');

  // The terminal is needed to install agents and to sign in.
  await one.run('window.jobs = []; window.aiteam.onJob((j) => window.jobs.push(j))');
  const failed = [...one.errors, ...two.errors];
  if (failed.length) throw new Error(`Errors in the window: ${failed.join('\n')}`);
  ok('no errors in the window');
  console.log(`\n${steps.length} checks passed`);
} catch (err) {
  console.error(`\nFAILED: ${err.message}`);
  for (const x of [one, two]) if (x) { await x.shot(`failed-${x === one ? 1 : 2}`).catch(() => {}); console.error(x.log().slice(-3000)); }
  process.exitCode = 1;
} finally { one?.close(); two?.close(); setTimeout(() => process.exit(), 1500); }
