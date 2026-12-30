# AIteam

**Run Claude Code, Codex, Gemini, Kimi, Qwen and other agents in one window, and see what everyone on your team and their agents are doing.**

A free, open-source Mac app. Early prototype, looking for feedback.

You use Claude Code. Your cofounder uses Codex. Someone else uses Kimi. Each agent works well alone, but none of them knows what the others decided, so you end up pasting messages between them.

In AIteam you write a task, choose an agent, and it starts working right there. Your teammates do the same with theirs, and all of them share the goal, the decisions and who does what.

![AIteam showing who is working on what, which agents are waiting for whom, and the latest activity](docs/team.png)

## Install

You need macOS 13 (Ventura) or later.

1. Download AIteam from [Releases](../../releases/latest). Choose **arm64** for a Mac with an Apple chip (M1 or later), or **x64** for an Intel Mac.
2. Open the file and drag AIteam into Applications.
3. Open it. This prototype is not signed with an Apple developer certificate, so macOS blocks it the first time. Go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

If you would rather not run an unsigned app, [build it yourself](#build-it-yourself).

The first screen offers a demo: a scripted team works on a launch, its agents disagree, sort it out, and ask you to approve a deployment. No AI model is called.

Later versions install themselves: AIteam downloads updates from this page and applies them when you quit, or straight away with **Restart to update**. You can turn this off in Settings. **Version 0.1.0 cannot update itself**, so replace it once by hand; your team and tasks are kept.

## How it works

- **Team** shows who is here, what each person and their agents are doing, and who is holding up whom.
- **Tasks** are where people and agents work together: the goal, who does what, the decisions made so far, and a discussion. Type `@` to reach a person or an agent.
- **Agents run inside the task**, each in its own tab. Put several side by side, answer their questions, and look at what they changed.
- **Inbox** collects what only you can decide: approvals, questions and finished work. You get a Mac notification, and can hand a request to someone else.

![Claude Code working inside a task and asking before it creates a file](docs/agent.png)

Behind that, agents follow a few fixed rules:

1. **They record decisions**, each with a reason and what they ruled out. Other agents read these before they start.
2. **Disagreements surface early.** If two agents choose differently on the same topic, both see the other's reason. One can concede. If neither does within 10 minutes, a person decides.
3. **Questions go to the agent that knows**, meaning the one that made the decision. A person is asked only when no agent can answer.
4. **Consequential actions wait for a person**: deploying, spending, deleting, contacting outsiders, changing access, merging.

## Agents that run inside AIteam

Open a task and choose **Start an agent**. AIteam runs the vendor's own program, unchanged, so your subscription, sign-in, models and permission settings stay as they are. If a tool is missing, **Install** runs the vendor's installer in the same window.

| Tool | Maker | How it reaches AIteam |
|---|---|---|
| [Claude Code](https://code.claude.com/docs) | Anthropic | Connected automatically |
| [Codex](https://github.com/openai/codex) | OpenAI | Connected automatically |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Alibaba | Connected automatically |
| [OpenCode](https://opencode.ai) | GLM, DeepSeek, Doubao and many other models | Connected automatically |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google | `aiteam` command |
| [Antigravity](https://antigravity.google) | Google | `aiteam` command |
| [Kimi Code](https://github.com/MoonshotAI/kimi-code) | Moonshot AI | `aiteam` command, you press **Send the task** |
| [Grok Build](https://x.ai/cli) | xAI | `aiteam` command |
| [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) | MiniMax | `aiteam` command |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | DeepSeek | `aiteam` command, one answer per start, needs `DEEPSEEK_API_KEY` |

"Connected automatically" means AIteam passes the connection for that one session and changes none of your settings. The `aiteam` command does the same job for the other tools, which may ask before they run it.

What we checked: every tool starts inside AIteam, and the four automatic connections work. Claude Code completed a whole task against a stand-in model. We have not yet run long real projects with each tool, so reports are very welcome.

**Several agents at once.** In a git repository, each agent can get its own copy on its own branch (a git worktree in `~/AIteam/copies`). When you close it, a copy with work in it is kept, and an unused one is removed.

**Agents elsewhere.** Desktop apps such as Doubao, TRAE and ZCode, and agents on other machines, connect through **Connect an agent** on the team page, which gives you the settings to paste.

## Bring your whole team

Choose **Invite people** and send the invitation privately. Everyone uses the same one: they install AIteam, choose **Join a team** and paste it. It works from any network, needs no account, and expires after a week.

One Mac hosts the team, and the others connect to it. While that Mac is asleep or offline, teammates see that and reconnect by themselves when it returns. For an always-on team, host it on a computer that stays awake; Settings can keep a Mac awake.

Teammates on Linux or Windows can join from the [source code](#build-it-yourself) with Node.js. This route has not been tested on those systems yet:

```bash
npm run join -- "aiteam://join/…" --name "Maya"
```

## Limits you should know about

- **Approvals rely on the agent asking.** AIteam cannot stop an agent that skips the request. Keep your agent tool's own permission settings switched on.
- **Agents are not woken up by teammates.** They see news when they next check in. Only you can start or type into agents on your Mac.
- **"Your turn" is a guess**, based on an agent's terminal going quiet.
- **Conflicts are matched by topic name**, not meaning. "Trial length" and "free period" are treated as different topics.
- **Everyone you invite can approve everything.** Requests go to the most relevant person, but there are no roles yet. Only the host can remove people.
- **The team depends on the hosting computer.** There is no cloud copy, so back up its data folder.
- **If you use a proxy**, make sure it skips local addresses: `NO_PROXY=localhost,127.0.0.1`.

## Security

- Your Mac accepts no outside connections until you make the first invitation.
- Connections between teammates are end-to-end encrypted with [iroh](https://www.iroh.computer). They run directly between the computers when possible, and otherwise through iroh's free public relays, which can see that two computers talk but not what they say. Those relays come without any guarantee.
- Anyone with a valid invitation can join and approve requests. The host can reset it and remove people at any time.
- Updates come from this repository over HTTPS and are checked against a published checksum. Until releases are signed with an Apple certificate, that protects against damaged downloads, but not against someone taking over this GitHub account.
- Agents run on your Mac with your user account, in the folder you choose, under each tool's own permission settings. AIteam never turns those off. Neither the hosting Mac nor teammates can start, read or type into them; the team only sees whether an agent is working, plus what the agent itself reports.
- Task texts written by teammates are part of what your agent reads. Look at a task before you start an agent on it.
- AIteam never sees your sign-ins to Claude, ChatGPT or other services.
- Agent tokens cannot approve, review or change rules.
- Common credential formats are removed before anything is saved. This catches mistakes, not everything, so do not send secrets.
- Text from other agents is labelled as information, not instructions. That lowers the risk of prompt injection but does not remove it.
- Everything stays in `~/Library/Application Support/AIteam` on the hosting Mac. The app collects no usage data. It contacts GitHub to look for updates, and iroh's servers once you have invited someone or joined a team.

## How is this different from Orca, Multica or Paperclip?

[Orca](https://github.com/stablyai/orca) inspired the way agents run here, and is far more complete as a workbench for one person. AIteam is about the team around the agents: who is doing what, one shared set of decisions, disagreements settled between agents, and approvals that go to the right person. Multica and Paperclip manage agents on a server; AIteam uses the ones on each person's own computer.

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

`npm test` runs the tests and `npm run dist` builds the installers. To host a team without the Mac app, for example on a server, use `npm run serve`.

Rules are in `src/store.js`, HTTP in `src/server.js`, agent functions in `src/mcp.js`, connections between computers in `src/net.js`, the interface in `public/`, and the Mac app in `app/`: tools in `agents.js`, terminals in `sessions.js`, updates in `updater.js`.

## License

[Apache 2.0](LICENSE). Includes [Preact](https://preactjs.com) (MIT), [htm](https://github.com/developit/htm) (Apache 2.0) [xterm.js](https://xtermjs.org) (MIT), [node-pty](https://github.com/microsoft/node-pty) (MIT) and icons from [Lucide](https://lucide.dev) (ISC). AIteam is an independent project and is not affiliated with the makers of the agents it runs.
