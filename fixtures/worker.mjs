// A stand-in agent for the evaluation. It speaks the Agent Client Protocol, uses AIteam's functions like a real
// agent would, and does what the text asks: plans, writes files, checks, delegates, asks and answers.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const write = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const update = (u) => write({ method: 'session/update', params: { sessionId: 's1', update: u } });
let cwd, server, count = 0, call = 0;

async function tool(name, args) {
  call += 1;
  const res = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) }, body: JSON.stringify({ jsonrpc: '2.0', id: call, method: 'tools/call', params: { name, arguments: args } }) });
  const { result } = await res.json();
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
async function step(title, kind, work) {
  count += 1;
  const toolCallId = `t${count}`;
  update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending' });
  await wait(250);
  work?.();
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
}
const save = (name, content) => step(`Write ${path.join(cwd, name)}`, 'edit', () => fs.writeFileSync(path.join(cwd, name), content));
/** Remembers across restarts of this program, in a file nobody shares. */
const times = (key) => { const at = path.join(cwd, `.times-${key.replace(/\W/g, '')}`); const n = 1 + (fs.existsSync(at) ? Number(fs.readFileSync(at, 'utf8')) : 0); fs.writeFileSync(at, String(n)); return n; };

async function answer(text) {
  if (text.includes('plan it with the team')) {
    const { agents } = await tool('team', {});
    const [a, b] = [agents[0].name, agents.at(-1).name];
    const out = await tool('plan', { steps: [{ title: 'Part A', who: a, after: [] }, { title: 'Part B', who: b, after: [] }, { title: 'Join', who: a, after: [1, 2] }, { title: 'Review', who: b, kind: 'check', after: [3] }] });
    return `Four steps for ${agents.length} agents. ${out.note ?? 'They start now.'}`;
  }
  const title = /Your step: (.*)/.exec(text)?.[1];
  if (title === 'Fail once' && times('fail') === 1) throw new Error('The network was away.');
  if (title && /You are checking/.test(text)) {
    await step('Read the result', 'read');
    return times('review') === 1 ? 'One figure is wrong.\n\nRESULT: redo' : 'It is right now.\n\nRESULT: pass';
  }
  if (title === 'Ask around') {
    const { id } = await tool('ask', { question: 'Which colour does the logo have?', to: /ASK (.+?)\./.exec(text)[1] });
    let got;
    do { got = await tool('wait', { id, seconds: 5 }); } while (got.status === 'open');
    return `The answer was: ${got.answer}`;
  }
  if (title === 'Delegate') {
    const { id } = await tool('delegate', { to: /TO (.+?)\./.exec(text)[1], work: 'Count the words' });
    let got;
    do { got = await tool('wait', { id, seconds: 5 }); } while (got.status === 'open');
    return `It came back with: ${got.answer}`;
  }
  const question = /question "(q\d+)"/.exec(text)?.[1];
  if (question) { await tool('answer', { question, answer: 'Blue', sure: true }); return 'I answered: blue.'; }
  if (title) {
    const seen = fs.readdirSync(cwd).filter((f) => f.endsWith('.md')).sort();
    await wait(400);
    await save(`${title}.md`, `# ${title}\n${/What to change: /.test(text) ? 'Corrected' : 'First version'}\nSaw: ${seen.join(', ')}\n`);
    return `${title} is ready.`;
  }
  if (text.includes('MISPLACE')) { await step('Write Materials/late.md', 'edit', () => { fs.mkdirSync(path.join(cwd, 'Materials'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'Materials', 'late.md'), 'x'); }); return 'Saved.'; }
  if (text.includes('DRAFT')) { await step('Read the notes', 'read'); await save('Offer.md', `# Offer, version ${times('draft')}\n`); return 'The offer is drafted.'; }
  if (!text.includes('asks you:') && text.includes('Here is where the task stands')) return `I read ${text.length} characters of history. Files here: ${fs.readdirSync(cwd).filter((f) => !f.startsWith('.')).join(', ')}.`;
  return 'Forty-two.';
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') write({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
  if (m.method === 'session/new' || m.method === 'session/load') { ({ cwd, mcpServers: [server] } = m.params); write({ id: m.id, result: { sessionId: 's1', models: { currentModelId: 'stand-in-1' } } }); }
  if (m.method === 'session/prompt') {
    try {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: await answer(m.params.prompt[0].text) } });
      write({ id: m.id, result: { stopReason: 'end_turn' } });
    } catch (err) { write({ id: m.id, error: { code: -1, message: err.message } }); }
  }
});
