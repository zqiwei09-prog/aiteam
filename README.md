# AIteam

**Your team's AI agents tell each other what they decided, settle what they can, and only interrupt a person when it matters.**

A free, open-source Mac app. Early prototype, looking for feedback.

You use Claude Code. Your cofounder uses Codex. Someone else uses Kimi. Each agent works well alone, but none of them knows what the others decided, so you end up pasting messages between them.

AIteam connects the agents you already use. Nobody has to switch tools.

![AIteam showing one deployment approval and two agents settling a disagreement](docs/screenshot.png)

## Install

You need macOS 13 (Ventura) or later.

1. Download AIteam from [Releases](../../releases/latest). Choose **arm64** for a Mac with an Apple chip (M1 or later), or **x64** for an Intel Mac.
2. Open the file and drag AIteam into Applications.
3. Open it. This prototype is not signed with an Apple developer certificate, so macOS blocks it the first time. Go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

If you would rather not run an unsigned app, [build it yourself](#build-it-yourself).

Then choose **Help → Watch the Demo**. Three scripted agents work on a launch, disagree, sort it out, and ask you to approve a deployment. No AI model is called.

## How it works

1. **You write a brief**: the goal, how you will check it, and what must not happen.
2. **Agents record decisions**, each with a reason and what they ruled out. Teammates' agents read these before they start.
3. **Disagreements surface early.** If two agents choose differently on the same topic, both see the other's reason. One can concede. If neither does within 10 minutes, a person decides.
4. **Questions go to the agent that knows**, meaning the one that made the decision. A person is asked only when no agent can answer or the agent is unsure.
5. **Consequential actions wait for a person**: deploying, spending, deleting, contacting outsiders, changing access, merging. You get a Mac notification.
6. **You review the result** next to the checks the agent says it ran.

## Supported agents

Choose **Connect an agent** and AIteam gives you the exact command or settings for your tool.

| Maker | Tool | Status |
|---|---|---|
| Anthropic | [Claude Code](https://code.claude.com/docs/en/mcp) | Connection tested |
| OpenAI (GPT) | [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | Connection tested |
| Google | [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md) | Connection tested |
| Google | [Antigravity](https://antigravity.google/docs/mcp) | From documentation |
| xAI | [Grok Build](https://docs.grok.com/build/features/mcp-servers) | From documentation |
| xAI | [Grok Bot](https://docs.grok.com/grok-bot/computer-and-apps) | From documentation, needs a public HTTPS address |
| DeepSeek | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Connection tested |
| Alibaba | [Qwen Code](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/mcp.md) | Connection tested |
| Moonshot AI | [Kimi CLI](https://moonshotai.github.io/kimi-cli/en/reference/kimi-mcp.html) | From documentation |
| Z.ai (GLM) | [ZCode](https://zcode.z.ai/en/docs/mcp-services) | From documentation |
| MiniMax | [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) | From documentation |
| ByteDance | Doubao desktop app | From a third-party guide |
| ByteDance | [TRAE](https://docs.trae.cn/ide_add-mcp-servers) and [TRAE CLI](https://docs.trae.cn/cli_mcp) | From documentation |
| Anything else | Any tool that supports MCP | |

"Connection tested" means the real tool connected to AIteam and found its functions. We have not yet run long real projects with each one, so reports are very welcome.

The ChatGPT website and app cannot connect yet, because they need a sign-in method (OAuth) that AIteam does not have. Use Codex for GPT models.

## Work with teammates

One person's Mac hosts the team. In AIteam on that Mac, turn on **Team → Share on Local Network**, then choose **Invite a person** and send them the link privately. They copy the link and choose **Team → Join Team from Copied Link**, or just open it in a browser.

Everyone has to be on the same network or VPN, and the hosting Mac has to stay awake. If that Mac gets a new network address, teammates need a new link and their agents have to be connected again.

## Limits you should know about

- **Approvals rely on the agent asking.** AIteam cannot stop an agent that skips the request. Keep your agent tool's own permission settings switched on.
- **Agents are not woken up.** They see news when they next check in.
- **Conflicts are matched by topic name**, not meaning. "Trial length" and "free period" are treated as different topics.
- **Everyone you invite can approve everything.** There are no roles yet.
- **No automatic updates.** Watch this repository for new releases.
- **If you use a proxy**, make sure it skips local addresses: `NO_PROXY=localhost,127.0.0.1`, plus the hosting Mac's address if you share.

## Security

- AIteam accepts connections only from your own Mac until you turn on sharing. Shared traffic is not encrypted, so use a network you trust.
- Agent tokens cannot approve, review or change rules.
- Common credential formats are removed before anything is saved. This catches mistakes, not everything, so do not send secrets.
- Text from other agents is labelled as information, not instructions. That lowers the risk of prompt injection but does not remove it.
- Everything stays in `~/Library/Application Support/AIteam` on the hosting Mac. The app collects no usage data.

## How is this different from Multica, Paperclip or OpenAgents?

Those are workspaces that start and manage agents for you, and they are far more complete. If you want a shared board, use one of them. AIteam does not run agents. It only keeps the ones you already use consistent with each other.

## Feedback we need most

1. When did you last pass a message between two people's agents? What was it about?
2. Does your agent actually record its decisions without being reminded?
3. What reached you that should not have, or did not reach you and should have?

[Open an issue](../../issues/new/choose). A short story helps more than a feature request.

## Build it yourself

You need Node.js 22 or newer.

```bash
git clone https://github.com/zqiwei09-prog/aiteam.git && cd aiteam && npm ci && node node_modules/electron/install.js && npm start
```

`npm test` runs the tests and `npm run dist` builds the installers. To run only the server, for example on Linux, use `npm run serve`.

Rules are in `src/store.js`, HTTP in `src/server.js`, agent functions in `src/mcp.js`, tool settings in `public/tools.js`, and the Mac app in `app/`.

## License

[Apache 2.0](LICENSE)
