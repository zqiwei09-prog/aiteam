#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { runCommand, runMcp, TOOLS } from '../src/mcp.js';
import { runDemo } from '../src/demo.js';
import { createGateway, joinTeam, openToTeam, parseInvite, remoteLink } from '../src/net.js';
import { randomBytes } from 'node:crypto';

const HELP = `AIteam: your team's agents align with each other, and only interrupt you when it matters.

  aiteam demo                 See it work with scripted agents. Nothing is saved.
  aiteam serve                Host a team on this computer.
  aiteam join <invitation>    Join a team hosted elsewhere. Run it again without an invitation to reconnect.
  aiteam mcp                  The bridge an agent CLI launches. Reads AITEAM_URL and AITEAM_TOKEN.

Options for serve, join and demo
  --port <n>                   Default 4317
  --host <address>             Default 127.0.0.1 (this computer only)

Options for serve and join
  --data <folder>              Default ~/.aiteam
  --name <your name>           Used the first time only

Options for serve
  --url <address>              Address teammates use, e.g. http://10.0.0.5:4317
  --escalate-after <minutes>   How long agents get before a human is asked. Default 10`;

const self = fileURLToPath(import.meta.url);

function fail(message) { console.error(message); process.exit(1); }

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. Choose another with --port.`) : err));
    server.listen(port, host, () => resolve(server.address().port));
  });
}

async function join(invitation, opt, port) {
  const file = path.join(opt.data, 'joined.json');
  let team, dialer;
  if (invitation) {
    const invite = parseInvite(invitation);
    if (!invite) fail('This does not contain an invitation. Put the link in quotes after "aiteam join".');
    console.log('Joining, this can take up to a minute…');
    ({ team, dialer } = await joinTeam(invite, opt.name === 'Owner' ? os.userInfo().username : opt.name));
    fs.mkdirSync(opt.data, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(team), { mode: 0o600 });
  } else {
    if (!fs.existsSync(file)) fail('Add the invitation your teammate sent: aiteam join "aiteam://join/…" --name "Your name"');
    team = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const actual = await listen(createGateway(team, dialer), port, '127.0.0.1');
  console.log(`\nConnected to ${team.name}. Your personal link (it signs you in, so do not share it):\n\n  http://localhost:${actual}/#token=${team.token}\n\nKeep this running while you and your agents work.`);
}

async function main() {
  // Inside a session that AIteam started, this command is how agents without MCP talk to the team.
  const { AITEAM_URL: at, AITEAM_TOKEN: as } = process.env;
  const [first, ...rest] = process.argv.slice(2);
  if (at && as && (first === 'help' || !first || TOOLS.some((t) => t.name === first))) {
    process.exitCode = await runCommand(first ?? 'help', rest.join(' '), { url: at, token: as });
    return undefined;
  }

  const { values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: '4317' }, host: { type: 'string', default: '127.0.0.1' },
      data: { type: 'string', default: path.join(os.homedir(), '.aiteam') }, name: { type: 'string', default: 'Owner' },
      url: { type: 'string' }, 'escalate-after': { type: 'string', default: '10' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (opt.help || !command) return console.log(HELP);

  if (command === 'mcp') {
    const { AITEAM_URL: url, AITEAM_TOKEN: token } = process.env;
    if (!url || !token) fail('Set AITEAM_URL and AITEAM_TOKEN. Copy both from "Connect an agent" in AIteam.');
    return runMcp({ url, token });
  }
  if (!['serve', 'join', 'demo'].includes(command)) fail(`Unknown command "${command}".\n\n${HELP}`);

  const port = Number(opt.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be a number from 0 to 65535.');
  const minutes = Number(opt['escalate-after']);
  if (!(minutes > 0)) fail('--escalate-after must be a number of minutes above 0.');

  if (command === 'join') return await join(positionals.slice(1).join(' '), opt, port);

  const demo = command === 'demo';
  const store = new Store({ file: demo ? null : path.join(opt.data, 'events.jsonl'), escalateAfterMs: minutes * 60_000 });
  const info = { demo, mcp: ['node', self, 'mcp'] };
  // The first invitation opens this team to teammates elsewhere; it stays open so they can reconnect.
  const networkKey = path.join(opt.data, 'network-key');
  let net;
  const remote = () => {
    if (!fs.existsSync(networkKey)) fs.writeFileSync(networkKey, randomBytes(32), { mode: 0o600 });
    net ??= openToTeam(server, fs.readFileSync(networkKey), (reachable) => { info.reachable = reachable; store.emit('presence'); });
    info.reachable ??= false;
    return net;
  };
  const inviteLink = async (secret) => { return remoteLink((await remote()).id, secret); };
  const server = createServer(store, { info, inviteLink: demo ? undefined : inviteLink });
  const actual = await listen(server, port, opt.host);
  const local = `http://${['127.0.0.1', '0.0.0.0', '::'].includes(opt.host) ? 'localhost' : opt.host}:${actual}`;
  info.url = opt.url ?? local;

  if (demo) {
    const { token, done } = runDemo(store, local);
    console.log(`\nAIteam demo. The agents are scripted and nothing is saved.\n\n  ${local}/#token=${token}\n\nPress Ctrl+C to stop.`);
    return done.catch((err) => console.error('The demo story stopped:', err.message));
  }

  const keyFile = path.join(opt.data, 'owner-token');
  if (!store.members.size) fs.writeFileSync(keyFile, store.addMember(opt.name).token, { mode: 0o600 });
  if (fs.existsSync(networkKey)) remote().catch((err) => console.error('Teammates elsewhere cannot connect:', err.message));
  console.log(`\nAIteam is running. Your personal link (it signs you in, so do not share it):\n\n  ${info.url}/#token=${fs.readFileSync(keyFile, 'utf8')}\n\nData: ${opt.data}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(opt.host)) {
    console.log('\nWarning: other computers can reach this server, and traffic is not encrypted.\nUse it only on a private network or VPN, or behind an HTTPS proxy.');
  }
}

main().catch((err) => fail(err.message));
