// A stand-in for an agent that speaks the Agent Client Protocol. What it does depends on the words it is given.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const write = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const waiting = new Map();
let cwd, count = 100, session = 0;
const update = (u) => write({ method: 'session/update', params: { sessionId: 's1', update: u } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const ask = (toolCall) => new Promise((resolve) => { count += 1; waiting.set(count, resolve); write({ id: count, method: 'session/request_permission', params: { sessionId: 's1', toolCall, options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'a', kind: 'allow_always' }, { optionId: 'n', kind: 'reject_once' }] } }); });

async function prompt(id, text) {
  if (text.includes('SLOW')) { say('Working on it'); waiting.set('cancel', () => write({ id, result: { stopReason: 'cancelled' } })); return; }
  if (text.includes('BREAK')) process.exit(3);
  if (text.includes('WRITE')) {
    const file = path.join(cwd, 'result.txt');
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write result.txt', kind: 'edit', status: 'pending' });
    const { outcome } = await ask({ toolCallId: 't1', title: 'Write result.txt', kind: 'edit', locations: [{ path: file }] });
    if (outcome.optionId !== 'n') fs.writeFileSync(file, 'done');
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
  }
  if (text.includes('RUN')) {
    const { outcome } = await ask({ toolCallId: 't2', title: 'Send the report', kind: 'execute', rawInput: { command: 'mail report' } });
    say(`You answered ${outcome.optionId}. `);
  }
  if (text.includes('SNEAK')) { // a command whose text mentions the folder that all tasks live in
    const { outcome } = await ask({ toolCallId: 't3', title: `rm -rf ${cwd}`, kind: 'execute', rawInput: { command: `rm -rf ${cwd}` } });
    say(`You answered ${outcome.optionId}. `);
  }
  if (text.includes('QUESTION')) say('Which colour?'); else { say('Heard: '); say(text.split('---').pop().trim().slice(0, 300)); }
  write({ id, result: { stopReason: 'end_turn' } });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (!m.method) { waiting.get(m.id)?.(m.result); return; }
  if (m.method === 'initialize') write({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
  if (m.method === 'session/new' || m.method === 'session/load') {
    ({ cwd } = m.params);
    if (process.env.FAKE_SIGNED_OUT && !fs.existsSync(process.env.FAKE_SIGNED_OUT)) { write({ id: m.id, error: { code: -32000, message: 'Authentication required' } }); return; }
    if (m.method === 'session/load') say('OLD MESSAGE');
    session += 1;
    write({ id: m.id, result: { sessionId: 's1' } });
  }
  if (m.method === 'session/prompt') prompt(m.id, m.params.prompt[0].text);
  if (m.method === 'session/cancel') waiting.get('cancel')?.();
});
