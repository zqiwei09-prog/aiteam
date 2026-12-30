// How each agent tool connects. Formats follow each vendor's documentation (links in the README).
// `tested` means we ran the real tool against AIteam, not only read its documentation.
const generic = (url, auth, extra = {}) => JSON.stringify({ mcpServers: { aiteam: { ...extra, url, headers: { Authorization: auth } } } }, null, 2);

export const TOOLS = [
  { id: 'claude', maker: 'Anthropic', name: 'Claude Code', command: (u, a) => `claude mcp add --scope user --transport http aiteam ${u} --header "Authorization: ${a}"`,
    note: ['Terminal says “command not found”? The Claude desktop app does not add the claude command. Install it from code.claude.com/docs/en/setup, run the line above in a new terminal window, then start a new session in the app.',
      'Terminal says “already exists”? Run claude mcp remove aiteam, then run the line above again.'] },
  { id: 'codex', maker: 'OpenAI (GPT)', name: 'Codex', file: '~/.codex/config.toml', text: (u, a) => `[mcp_servers.aiteam]\nurl = "${u}"\nhttp_headers = { "Authorization" = "${a}" }` },
  { id: 'gemini', maker: 'Google', name: 'Gemini CLI', command: (u, a) => `gemini mcp add --scope user --transport http --header "Authorization: ${a}" aiteam ${u}` },
  { id: 'antigravity', maker: 'Google', name: 'Antigravity', command: (u, a) => `agy mcp add --type http -H "Authorization: ${a}" aiteam ${u}`,
    note: 'Using the Antigravity app without the agy command? Add the same address and header under "serverUrl" and "headers" in ~/.gemini/config/mcp_config.json.' },
  { id: 'grok', maker: 'xAI', name: 'Grok Build', command: (u, a) => `grok mcp add --transport http aiteam ${u} --header "Authorization: ${a}"` },
  { id: 'grokbot', maker: 'xAI', name: 'Grok Bot', cloud: true, steps: ['In Grok Bot, open Connect apps and choose Add a custom connector.', 'Name it aiteam and set Type to Remote HTTPS.', 'Paste the server URL and add the header below.'], text: (u, a) => `Server URL: ${u}\nHeader name: Authorization\nHeader value: ${a}` },
  { id: 'kimi', maker: 'Moonshot AI', name: 'Kimi CLI', command: (u, a) => `kimi mcp add --transport http --header "Authorization: ${a}" aiteam ${u}` },
  { id: 'deepseek', maker: 'DeepSeek', name: 'DeepSeek Harness', file: 'aiteam.cordis.yml', after: 'Then start it with: npx @deepseek-ai/dsh@latest web --patch ./aiteam.cordis.yml', secretFile: true,
    text: (u, a) => `- insert:\n    - id: mcp-aiteam\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: aiteam\n        transport: streamable-http\n        url: ${u}\n        headers:\n          Authorization: ${a}` },
  { id: 'qwen', maker: 'Alibaba', name: 'Qwen Code', command: (u, a) => `qwen mcp add --transport http aiteam ${u} --header "Authorization: ${a}"` },
  { id: 'zcode', maker: 'Z.ai (GLM)', name: 'ZCode', steps: ['In ZCode, open Settings, then MCP, and add a server.', 'Name it aiteam and set Type to HTTP.', 'Paste the URL, and paste the second line into Headers.'], text: (u, a) => `${u}\n${JSON.stringify({ Authorization: a })}` },
  { id: 'minimax', maker: 'MiniMax', name: 'MiniMax Code', file: '.mcp.json in your project folder', secretFile: true, text: (u, a) => generic(u, a, { type: 'http' }) },
  { id: 'doubao', maker: 'ByteDance', name: 'Doubao desktop app', steps: ['In Doubao, open Skills, Connectors and Partners, then choose New and Custom connector.', 'Name it aiteam and set the type to HTTP.', 'Paste the URL and add the header below under Custom headers.'], text: (u, a) => `URL: ${u}\nHeader name: Authorization\nHeader value: ${a}` },
  { id: 'trae', maker: 'ByteDance', name: 'TRAE', steps: ['In TRAE, open Settings, then MCP.', 'Choose Add, then Add manually, and paste this.'], text: (u, a) => generic(u, a) },
  { id: 'traecli', maker: 'ByteDance', name: 'TRAE CLI', file: '~/.trae/traecli.toml', text: (u) => `[mcp_servers.aiteam]\nurl = "${u}"\nbearer_token_env_var = "AITEAM_TOKEN"`, env: true },
  { id: 'http', maker: 'Anything else', name: 'Other tool (HTTP)', text: (u, a) => generic(u, a, { type: 'http' }), note: 'Works with tools that support MCP over Streamable HTTP and custom headers. The key names differ slightly between tools.' },
  { id: 'stdio', maker: 'Anything else', name: 'Other tool (local command)', stdio: true, note: 'For tools that can only start a local command.' },
];

/** Turns a tool, an address and a token into what the person has to copy. */
export function setup(id, { url, publicUrl, token, mcp, mcpEnv }) {
  const tool = TOOLS.find((t) => t.id === id);
  if (!tool) throw new Error(`Unknown tool "${id}"`);
  const reach = tool.cloud && publicUrl?.startsWith('https:') ? publicUrl : url;
  const address = `${reach.replace(/\/+$/, '')}/mcp`;
  const auth = `Bearer ${token}`;
  const out = { tool, copy: '', intro: '', steps: tool.steps ?? [], notes: [] };
  if (tool.stdio) {
    out.intro = 'Add this to the tool\'s MCP settings.';
    out.copy = JSON.stringify({ mcpServers: { aiteam: { command: mcp[0], args: mcp.slice(1), env: { ...mcpEnv, AITEAM_URL: url, AITEAM_TOKEN: token } } } }, null, 2);
  } else if (tool.command) {
    out.copy = tool.command(address, auth);
    out.intro = out.copy.includes('--scope user') ? 'Run this once in your terminal. It works for all your projects.' : 'Run this once in your project folder.';
  } else {
    out.copy = tool.text(address, auth);
    if (tool.file) out.intro = `Add this to ${tool.file}.`;
    else if (!tool.steps) out.intro = 'Add this to the tool\'s MCP settings.';
  }
  if (tool.env) out.extra = `export AITEAM_TOKEN=${token}`;
  if (tool.after) out.notes.push(tool.after);
  if (tool.note) out.notes.push(...[tool.note].flat());
  if (tool.secretFile) out.notes.push('This file contains your token, so do not commit it.');
  if (tool.cloud && !reach.startsWith('https:')) out.warning = `${tool.name} runs in the cloud, so it can only reach a team hosted at a public https:// address. This team is not.`;
  return out;
}
