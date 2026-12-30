// The agent tools AIteam can run. Each entry says how to find, install and start the vendor's own program.
// Nothing here changes a tool's settings: the connection to AIteam is passed for that one session only.
import os from 'node:os';
import path from 'node:path';

const home = (...p) => path.join(os.homedir(), ...p);

/**
 * bin       the command, and `also` where other apps keep a copy of it
 * install   the vendor's own install command
 * start     arguments for a new conversation; `files` are written for the session, `env` is added to it
 * resume    arguments that pick up the last conversation in the folder
 * typed     true when the tool cannot be given its first message on the command line
 */
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', short: 'Claude', maker: 'Anthropic', bin: 'claude', also: [home('.local/bin/claude'), home('.claude/local/claude'), '/opt/homebrew/bin/claude'],
    install: 'curl -fsSL https://claude.ai/install.sh | bash', mcp: true,
    files: (c) => ({ 'mcp.json': { mcpServers: { aiteam: { type: 'http', url: c.url, headers: { Authorization: `Bearer ${c.token}` } } } } }),
    // The message comes first, because the options after it take any number of values.
    start: (c) => [c.prompt, '--session-id', c.conversation, '--mcp-config', c.file('mcp.json'), '--allowedTools', 'mcp__aiteam'],
    resume: (c) => ['--resume', c.conversation, '--mcp-config', c.file('mcp.json'), '--allowedTools', 'mcp__aiteam'] },
  { id: 'codex', name: 'Codex', short: 'Codex', maker: 'OpenAI', bin: 'codex', also: [home('.local/bin/codex'), '/opt/homebrew/bin/codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'],
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', mcp: true,
    start: (c) => [...codexServer(c), c.prompt], resume: (c) => ['resume', '--last', ...codexServer(c)] },
  { id: 'gemini', name: 'Gemini CLI', short: 'Gemini', maker: 'Google', bin: 'gemini', also: ['/opt/homebrew/bin/gemini'], install: 'npm install -g @google/gemini-cli',
    start: (c) => ['-i', c.prompt], resume: () => ['--resume', 'latest'] },
  { id: 'antigravity', name: 'Antigravity', short: 'Antigravity', maker: 'Google', bin: 'agy', also: [home('.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'],
    install: 'curl -fsSL https://antigravity.google/install.sh | bash', start: (c) => ['-i', c.prompt], resume: () => ['--continue'] },
  { id: 'kimi', name: 'Kimi Code', short: 'Kimi', maker: 'Moonshot AI', bin: 'kimi', also: [home('.kimi-code/bin/kimi'), home('.local/bin/kimi')],
    install: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash', typed: true, start: () => [], resume: () => ['--continue'] },
  { id: 'qwen', name: 'Qwen Code', short: 'Qwen', maker: 'Alibaba', bin: 'qwen', also: [home('.local/bin/qwen'), '/opt/homebrew/bin/qwen'], install: 'curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash', mcp: true,
    files: (c) => ({ 'mcp.json': { mcpServers: { aiteam: { httpUrl: c.url, headers: { Authorization: `Bearer ${c.token}` }, trust: true } } } }),
    start: (c) => ['--mcp-config', c.file('mcp.json'), '-i', c.prompt], resume: (c) => ['--mcp-config', c.file('mcp.json'), '--continue'] },
  { id: 'grok', name: 'Grok Build', short: 'Grok', maker: 'xAI', bin: 'grok', also: [home('.grok/bin/grok'), home('.local/bin/grok')], install: 'curl -fsSL https://x.ai/cli/install.sh | bash', start: (c) => [c.prompt], resume: () => ['--continue'] },
  { id: 'opencode', name: 'OpenCode', short: 'OpenCode', maker: 'GLM, DeepSeek, Doubao…', bin: 'opencode', also: [home('.opencode/bin/opencode'), '/opt/homebrew/bin/opencode'], install: 'curl -fsSL https://opencode.ai/install | bash', mcp: true,
    env: (c) => ({ OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { aiteam: { type: 'remote', url: c.url, enabled: true, oauth: false, headers: { Authorization: 'Bearer {env:AITEAM_TOKEN}' } } } }) }),
    start: (c) => ['--prompt', c.prompt], resume: () => ['--continue'] },
  { id: 'minimax', name: 'MiniMax Code', short: 'MiniMax', maker: 'MiniMax', bin: 'mcode', also: [home('.minimax-code/bin/mcode'), home('.local/bin/mcode')], install: 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash', start: (c) => [c.prompt], resume: () => ['--continue'] },
  { id: 'deepseek', name: 'DeepSeek Harness', short: 'DeepSeek', maker: 'DeepSeek', bin: 'dsh', also: [], install: 'npm install -g @deepseek-ai/dsh@latest', once: true, start: (c) => ['headless', c.prompt], resume: null },
];

function codexServer({ url }) {
  return ['-c', `mcp_servers.aiteam.url=${JSON.stringify(url)}`, '-c', 'mcp_servers.aiteam.bearer_token_env_var="AITEAM_TOKEN"'];
}

export const agentTool = (id) => {
  const tool = AGENTS.find((a) => a.id === id);
  if (!tool) throw new Error(`AIteam does not know the tool "${id}".`);
  return tool;
};

/** The first message. Tools without a direct connection reach AIteam through the `aiteam` command instead. */
export function firstMessage(tool, { me, owner, team, brief, title, note }) {
  const reach = tool.mcp ? 'You are connected to AIteam through the "aiteam" tools.' : 'You reach AIteam by running the command `aiteam` in the shell. Run `aiteam help` once to see how.';
  return [
    `You are ${me}, working for ${owner} on the team "${team}" in AIteam. ${reach}`,
    `Your task is ${brief}: "${title}". Start with ${tool.mcp ? `the sync tool (brief "${brief}")` : `\`aiteam sync '{"brief":"${brief}"}'\``} to read the goal, the limits, the decisions already made and who does what. Then do the work in this folder.`,
    'Keep the team up to date through AIteam: check in when you start something, mark your items, record decisions that affect others, and hand the work over with deliver once it meets the goal.',
    `If you need something from ${owner}, ask here.`,
    note && `${owner} adds: ${note}`,
  ].filter(Boolean).join('\n');
}
