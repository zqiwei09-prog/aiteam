// The agents AIteam can talk to. Each entry says how to find, install, sign in to and talk with the vendor's own
// program. Nothing here changes a tool's settings: the connection to AIteam is passed for one conversation only.
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const home = (...p) => path.join(os.homedir(), ...p);
const appData = (...p) => path.join(process.env.LOCALAPPDATA ?? home('AppData', 'Local'), ...p);

/**
 * bin      the command, and `also` where installers and other apps put it
 * talk     how to hold a conversation: Claude Code and Codex have their own formats, the others share the
 *          Agent Client Protocol (https://agentclientprotocol.com)
 * login    the vendor's sign-in command, or `method` for a sign-in started through the conversation protocol
 * key      an API key instead of a sign-in: the variable the program reads, and the page where people get one
 * signedIn a command that tells whether the person is signed in, and how to read its answer
 */
const ALL = [
  { id: 'claude', name: 'Claude', product: 'Claude Code', maker: 'Anthropic', bin: 'claude', also: [home('.local/bin/claude'), home('.claude/local/claude'), '/opt/homebrew/bin/claude'],
    install: 'curl -fsSL https://claude.ai/install.sh | bash', talk: 'claude', key: { env: 'ANTHROPIC_API_KEY', page: 'https://platform.claude.com/settings/keys' }, login: ['auth', 'login'], signedIn: { args: ['auth', 'status'], read: (out) => JSON.parse(out.slice(out.indexOf('{'))).loggedIn === true } },
  { id: 'codex', name: 'Codex', product: 'Codex', maker: 'OpenAI', bin: 'codex', also: [home('.local/bin/codex'), '/opt/homebrew/bin/codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'],
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', talk: 'codex', login: ['login'], signedIn: { args: ['login', 'status'], read: (out) => /logged in using|api key configured/i.test(out), byKey: (out) => /api key/i.test(out) } },
  { id: 'deepseek', name: 'DeepSeek', product: 'DeepSeek Harness', maker: 'DeepSeek', bin: 'dsh', also: ['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh', home('.local/bin/dsh'), '/opt/homebrew/bin/dsh'],
    install: 'npm install -g @deepseek-ai/dsh', talk: ['--profile', 'acp'], key: { env: 'DEEPSEEK_API_KEY', page: 'https://platform.deepseek.com/api_keys' } },
  { id: 'gemini', name: 'Gemini', product: 'Gemini CLI', maker: 'Google', bin: 'gemini', also: ['/opt/homebrew/bin/gemini'], install: 'npm install -g @google/gemini-cli', talk: ['--acp'], key: { env: 'GEMINI_API_KEY', page: 'https://aistudio.google.com/apikey' }, method: 'oauth-personal' },
  { id: 'antigravity', name: 'Antigravity', product: 'Antigravity', maker: 'Google', bin: 'agy', also: [home('.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'],
    install: 'curl -fsSL https://antigravity.google/install.sh | bash', talk: ['acp'], login: ['login'], signedIn: { args: ['login', '--status'], read: (_, code) => code === 0 } },
  { id: 'kimi', name: 'Kimi', product: 'Kimi Code', maker: 'Moonshot AI', bin: 'kimi', also: [home('.kimi-code/bin/kimi'), home('.local/bin/kimi')], install: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash', talk: ['acp'], login: ['login'] },
  { id: 'qwen', name: 'Qwen', product: 'Qwen Code', maker: 'Alibaba', bin: 'qwen', also: [home('.local/bin/qwen'), '/opt/homebrew/bin/qwen'],
    install: 'curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash', talk: ['--acp'], login: [], hands: true },
  { id: 'grok', name: 'Grok', product: 'Grok Build', maker: 'xAI', bin: 'grok', also: [home('.grok/bin/grok'), home('.local/bin/grok')], install: 'curl -fsSL https://x.ai/cli/install.sh | bash', talk: ['agent', 'stdio'], login: ['login'] },
  { id: 'minimax', name: 'MiniMax', product: 'MiniMax Code', maker: 'MiniMax', bin: 'mcode', also: [home('.minimax-code/bin/mcode'), home('.local/bin/mcode')], install: 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash', talk: ['acp'], login: ['login'] },
  { id: 'opencode', name: 'OpenCode', product: 'OpenCode', maker: 'GLM, Doubao and others', bin: 'opencode', also: [home('.opencode/bin/opencode'), '/opt/homebrew/bin/opencode'], install: 'curl -fsSL https://opencode.ai/install | bash', talk: ['acp'], login: ['auth', 'login'], hands: true },
];

/** On Windows: the maker's own installer for PowerShell, and where it puts the program. Checked in December 2026. */
const ON_WINDOWS = {
  claude: { install: 'irm https://claude.ai/install.ps1 | iex', also: [home('.local/bin/claude.exe')] },
  codex: { install: 'irm https://chatgpt.com/codex/install.ps1 | iex', also: [appData('Programs/OpenAI/Codex/bin/codex.exe')] },
  antigravity: { install: 'irm https://antigravity.google/cli/install.ps1 | iex', also: [appData('agy/bin/agy.exe')] },
  kimi: { install: 'irm https://code.kimi.com/kimi-code/install.ps1 | iex', also: [home('.kimi-code/bin/kimi.exe'), home('.kimi-code/bin/kimi.cmd')] },
  qwen: { install: 'irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex' },
  grok: { install: 'irm https://x.ai/cli/install.ps1 | iex', also: [home('.grok/bin/grok.exe')] },
  minimax: { install: 'irm https://filecdn.minimax.chat/public/install.ps1 | iex', also: [home('.minimax-code/bin/mcode.cmd')] },
  opencode: { install: 'npm install -g opencode-ai' },
};
export const AGENTS = WINDOWS ? ALL.map((a) => ({ ...a, also: [], ...ON_WINDOWS[a.id] })) : ALL;

export const agentTool = (id) => {
  const tool = AGENTS.find((a) => a.id === id);
  if (!tool) throw new Error(`AIteam does not know the agent "${id}".`);
  return tool;
};

/** What every agent is told before its first message. */
export function introduction({ me, owner, team, brief, others, role, places = [], skills = [], mode }) {
  return [
    `You are ${me}, working for ${owner} on the team "${team}" in AIteam, an app where people and AI agents work on tasks together. You talk with ${owner} in a chat.`,
    `The person you talk with may not be a programmer. Write short, plain messages in the language they use. Do not show commands, code or file paths unless they ask. Say what you did and what they can do next.`,
    'Your working folder belongs to this task. Its subfolder "Materials" holds what people gave you: read it, but do not write there. Save your results directly in the working folder, as ordinary files with clear names, in the format the person needs, such as documents, slides or spreadsheets. If a file you need is missing, say so instead of looking for it elsewhere on the computer.',
    `If something important is missing, ask one question at a time. Otherwise make a sensible choice, say so, and get going.`,
    `This is task ${brief}. You are connected to AIteam through the "aiteam" tools: use sync (brief "${brief}") to see decisions and who does what, item to keep the to-do list current, decide for choices that affect others, gate before spending money, publishing or contacting anyone, and deliver when the work is finished. Do not mention these tools in the chat.`,
    places.length > 0 && `${owner} also gave you folders on this computer. Look there for facts before you ask:\n${places.map((p) => `- ${p.path} (${p.write ? 'you may change files here' : 'read only'})`).join('\n')}`,
    skills.length > 0 && `Skills are written instructions from the team for certain kinds of work. When one fits, read its file first and follow it:\n${skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`).join('\n')}`,
    'The team keeps what it knows in a knowledge base. Use knowledge_search before you research something the team may already know, and knowledge_save for facts that will be useful beyond this task. Link related pages by writing [[their title]].',
    mode === 'read' && 'In this conversation you may only read. Do not change files or run commands; describe what you would do instead.',
    others.length > 0 && `You work on this with ${others.join(' and ')}, in the same folder. Use the to-do list to agree who does what, and do not change files someone else is working on.`,
    role && `Your part in this group: ${role}`,
  ].filter(Boolean).join('\n\n');
}
