import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, setup } from '../public/tools.js';

const at = { url: 'https://team.example.com/', token: 'TOKEN', mcp: ['node', '/x/aiteam.js', 'mcp'] };

test('every tool gets the address and the token', () => {
  assert.equal(new Set(TOOLS.map((t) => t.id)).size, TOOLS.length);
  for (const tool of TOOLS) {
    const s = setup(tool.id, at);
    assert.ok(`${s.copy}${s.extra ?? ''}`.includes('TOKEN'), tool.id);
    assert.ok(s.copy.includes(tool.stdio ? 'https://team.example.com' : 'https://team.example.com/mcp'), tool.id);
    assert.ok(s.intro || s.steps.length, tool.id);
    assert.equal(s.warning, undefined, tool.id);
  }
});

test('JSON configurations are valid JSON', () => {
  for (const id of ['minimax', 'trae', 'http', 'stdio']) assert.ok(JSON.parse(setup(id, at).copy).mcpServers.aiteam, id);
});

test('cloud agents are warned about addresses they cannot reach', () => {
  assert.match(setup('grokbot', { ...at, url: 'http://localhost:4317' }).warning, /public https/);
  assert.match(setup('grokbot', { ...at, url: 'http://10.0.0.5:4317' }).warning, /public https/);
  assert.equal(setup('claude', { ...at, url: 'http://localhost:4317' }).warning, undefined);
});

test('Claude Code is connected for every folder, with help for the errors people hit', () => {
  const s = setup('claude', at);
  assert.match(s.copy, /^claude mcp add --scope user /);
  assert.doesNotMatch(s.intro, /project folder/);
  assert.ok(s.notes.some((n) => n.includes('command not found')));
  assert.ok(s.notes.some((n) => n.includes('already exists')));
});

test('notes are separate sentences, never lists or single letters', () => {
  for (const tool of TOOLS) for (const n of setup(tool.id, at).notes) assert.ok(typeof n === 'string' && n.length > 10, tool.id);
});
