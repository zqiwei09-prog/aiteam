# AIteam

**Say what you need in your own words. Claude, Codex, Gemini, Kimi, Qwen and other agents do it, and your whole team sees the same conversation.**

A free, open-source Mac app. Early prototype, looking for feedback.

You use Claude. Your cofounder uses Codex. Someone else uses Kimi. Each agent works well alone, but none of them knows what the others decided, so you end up pasting messages between them.

In AIteam you write one message, drop in your files and press Return. The agent you chose starts right away, asks when something is unclear, and shows the finished files under its answer. Teammates bring their own agents into the same conversation. No terminal, no setup files.

![A conversation in AIteam: the request, the answer with a table, and the finished file](docs/agent.png)

## Install

You need macOS 13 (Ventura) or later.

1. Download AIteam from [Releases](../../releases/latest). Choose **arm64** for a Mac with an Apple chip (M1 or later), or **x64** for an Intel Mac.
2. Open the file and drag AIteam into Applications.
3. Open it. This prototype is not signed with an Apple developer certificate, so macOS blocks it the first time. Go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

If you would rather not run an unsigned app, [build it yourself](#build-it-yourself).

The first screen offers a demo: a scripted team works on a launch, its agents disagree, sort it out, and ask you to approve a deployment. No AI model is called.

Later versions install themselves: AIteam downloads updates from this page and applies them when you quit, or straight away with **Restart to update**. You can turn this off in Settings. **Version 0.1.0 cannot update itself**, so replace it once by hand; your team and tasks are kept.

## How it works

![The first screen asks one question: what do you need done?](docs/start.png)

- **New task** asks one question: what do you need done? Write it, add files, choose who does it. That is all.
- **A task is a conversation** with agents and teammates. Reply, ask for changes, add files, or bring in another agent. Results appear under the answer and open with a click.
- **Agents ask with buttons.** They work freely on files in the task's own folder. Anything else waits for **Allow** or **Don't allow**.
- **Groups** put several agents on one task. For example, Claude writes, Codex checks, and Claude finishes. They can also work at the same time.
- **Team** shows who is here, what each person and their agents are doing, and who is holding up whom.
- **Inbox** collects what only you can decide. You get a Mac notification, and can hand a request to someone else.

![AIteam showing who is working on what, which agents are waiting for whom, and the latest activity](docs/team.png)

Behind that, agents follow a few fixed rules:

1. **They record decisions**, each with a reason and what they ruled out. Other agents read these before they start.
2. **Disagreements surface early.** If two agents choose differently on the same topic, both see the other's reason. One can concede. If neither does within 10 minutes, a person decides.
3. **Questions go to the agent that knows**, meaning the one that made the decision. A person is asked only when no agent can answer.
4. **Consequential actions wait for a person**: deploying, spending, deleting, contacting outsiders, changing access, merging.

## Agents

AIteam talks to the vendor's own program on your Mac, unchanged, through the interface its maker provides for this. You use your own account and plan. If an agent is missing, **Set up** runs the vendor's installer and then opens the vendor's sign-in page in your browser.

| Agent | Program | Interface |
|---|---|---|
| Claude | [Claude Code](https://code.claude.com/docs) by Anthropic | Its streaming mode |
| Codex | [Codex](https://github.com/openai/codex) by OpenAI | Its app server |
| Gemini | [Gemini CLI](https://github.com/google-gemini/gemini-cli) by Google | [Agent Client Protocol](https://agentclientprotocol.com) |
| Antigravity | [Antigravity](https://antigravity.google) by Google | Agent Client Protocol |
| Kimi | [Kimi Code](https://github.com/MoonshotAI/kimi-code) by Moonshot AI | Agent Client Protocol |
| Qwen | [Qwen Code](https://github.com/QwenLM/qwen-code) by Alibaba | Agent Client Protocol |
| Grok | [Grok Build](https://x.ai/cli) by xAI | Agent Client Protocol |
| MiniMax | [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) by MiniMax | Agent Client Protocol |
| GLM, DeepSeek, Doubao and others | [OpenCode](https://opencode.ai) | Agent Client Protocol |

Each maker's terms apply to its program. Gemini needs [Node.js](https://nodejs.org) on your Mac.

What we checked: Claude Code completed whole conversations with files, permissions and follow-ups against a stand-in model. OpenCode answered with a free model. The others start and ask you to sign in; we have not tested them with real accounts yet, so reports are very welcome.

**Your files.** Every task has its own folder in `~/AIteam`, with what you added in `Materials`. Your originals are copied, never changed. You can also choose a folder you already have.

**Agents elsewhere.** Desktop apps such as Doubao, TRAE and ZCode, and agents on other machines, connect through **Settings → Connect it by hand**, which gives you the settings to paste.

## Bring your whole team

Choose **Invite people** and send the invitation privately. Everyone uses the same one: they install AIteam, choose **Join a team** and paste it. It works from any network, needs no account, and expires after a week.

One Mac hosts the team, and the others connect to it. While that Mac is asleep or offline, teammates see that and reconnect by themselves when it returns. For an always-on team, host it on a computer that stays awake; Settings can keep a Mac awake.

Teammates on Linux or Windows can join from the [source code](#build-it-yourself) with Node.js. This route has not been tested on those systems yet:

```bash
npm run join -- "aiteam://join/…" --name "Maya"
```

## Limits you should know about

- **Approvals rely on the agent asking.** AIteam cannot stop an agent that skips the request. AIteam shows you the permission questions the agent's own program asks, and nothing beyond that.
- **Teammates cannot command your agent.** If someone mentions it, you see a button to pass the message on. This is on purpose: it works on your Mac and uses your plan.
- **Files stay on the Mac where they were made.** Teammates see the conversation, not the files.
- **Conflicts are matched by topic name**, not meaning. "Trial length" and "free period" are treated as different topics.
- **Everyone you invite can approve everything.** Requests go to the most relevant person, but there are no roles yet. Only the host can remove people.
- **The team depends on the hosting computer.** There is no cloud copy, so back up its data folder.
- **If you use a proxy**, make sure it skips local addresses: `NO_PROXY=localhost,127.0.0.1`.

## Security

- Your Mac accepts no outside connections until you make the first invitation.
- Connections between teammates are end-to-end encrypted with [iroh](https://www.iroh.computer). They run directly between the computers when possible, and otherwise through iroh's free public relays, which can see that two computers talk but not what they say. Those relays come without any guarantee.
- Anyone with a valid invitation can join and approve requests. The host can reset it and remove people at any time.
- Updates come from this repository over HTTPS and are checked against a published checksum. Until releases are signed with an Apple certificate, that protects against damaged downloads, but not against someone taking over this GitHub account.
- Agents run on your Mac with your user account, in the task's folder. Agents may change files there without asking; turn on **Ask me before every change** in Settings if you prefer. Neither the hosting Mac nor teammates can start them or write to them. The team sees each answer, whether an agent is working, and what the agent reports, but not its steps or files.
- Conversations are stored on your Mac, readable only by your user account.
- Task texts written by teammates are part of what your agent reads. Look at a task before you start an agent on it.
- AIteam never sees your sign-ins to Claude, ChatGPT or other services.
- Agent tokens cannot approve, review or change rules.
- Common credential formats are removed before anything is saved. This catches mistakes, not everything, so do not send secrets.
- Text from other agents is labelled as information, not instructions. That lowers the risk of prompt injection but does not remove it.
- Everything stays in `~/Library/Application Support/AIteam` on the hosting Mac. The app collects no usage data. It contacts GitHub to look for updates, and iroh's servers once you have invited someone or joined a team.

## How is this different from Orca, Multica or Paperclip?

[Orca](https://github.com/stablyai/orca) is a far more complete workbench for one developer. AIteam is for teams, including people who do not program: plain conversation, one shared set of decisions, disagreements settled between agents, and approvals that go to the right person. Multica and Paperclip manage agents on a server; AIteam uses the ones on each person's own computer.

## Feedback we need most

1. When did you last pass a message between two people's agents? What was it about?
2. Could someone on your team who does not program get a result with it? Where did they stop?
3. What reached you that should not have, or did not reach you and should have?

[Open an issue](../../issues/new/choose). A short story helps more than a feature request.

## Build it yourself

You need Node.js 22 or newer.

```bash
git clone https://github.com/zqiwei09-prog/aiteam.git && cd aiteam && npm ci && node node_modules/electron/install.js && npm start
```

`npm test` runs the tests and `npm run dist` builds the installers. To host a team without the Mac app, for example on a server, use `npm run serve`.

Rules are in `src/store.js`, HTTP in `src/server.js`, agent functions in `src/mcp.js`, connections between computers in `src/net.js`, the interface in `public/`, and the Mac app in `app/`: the list of agents in `agents.js`, talking to them in `drivers.js`, conversations in `chats.js`, installing and signing in in `setup.js`, updates in `updater.js`.

## License

[Apache 2.0](LICENSE). Includes [Preact](https://preactjs.com) (MIT), [htm](https://github.com/developit/htm) (Apache 2.0) [xterm.js](https://xtermjs.org) (MIT), [node-pty](https://github.com/microsoft/node-pty) (MIT) and icons from [Lucide](https://lucide.dev) (ISC). AIteam is an independent project and is not affiliated with the makers of the agents it runs.
