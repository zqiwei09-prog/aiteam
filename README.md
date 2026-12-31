# AIteam

English | [简体中文](README.zh-CN.md)

**One workspace for a team and all its AI agents: give out tasks, see how they get done, hand them over with everything attached, and let agents work together.**

A free, open-source Mac app. Early prototype, looking for feedback.

Teams use AI, but nobody sees who used which model for what, how far it got, or what came out. Handing work over means explaining everything again. And agents cannot work with each other, so people carry messages between them.

In AIteam everyone brings their own agents (Claude, Codex, DeepSeek, Gemini, Kimi, Qwen, Grok, MiniMax and others) into the same place. You write what you need in your own words, drop in your files, and it starts. No terminal, no setup files.

![The board: every task of the team with its status, progress and latest result](docs/board.png)

## Install

**On a Mac**, you need macOS 13 (Ventura) or later.

1. Download AIteam from [Releases](../../releases/latest). Choose **arm64** for a Mac with an Apple chip (M1 or later), or **x64** for an Intel Mac.
2. Open the file and drag AIteam into Applications.
3. Open it. This prototype is not signed with an Apple developer certificate, so macOS blocks it the first time. Go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

**On Windows**, you need 64-bit Windows 10 or 11.

1. Download the file ending in **win-x64.exe** from [Releases](../../releases/latest).
2. Open it. It installs for your own account and starts by itself. The prototype is not signed, so Windows may show a blue notice: choose **More info**, then **Run anyway**.

The Windows version is new. For speaking instead of typing, it downloads its speech recognition once, about 240 MB: [SenseVoice](https://github.com/FunAudioLLM/SenseVoice), run by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). It understands Mandarin, Cantonese, English, Japanese and Korean, and what you say never leaves your computer.

If you would rather not run an unsigned app, [build it yourself](#build-it-yourself).

The first screen offers a demo: a scripted team works on a launch, its agents disagree, sort it out, and ask you to approve a deployment. No AI model is called.

Later versions install themselves: AIteam downloads updates from this page and applies them when you quit, or straight away with **Restart to update**. You can turn this off in Settings. **Version 0.1.0 cannot update itself**, so replace it once by hand; your team and tasks are kept.

## What you can do

- **Use the team's agents.** Everyone sees which agents are ready, on whose computer, and what they are working on. Your own agents work only for you, so nobody else uses up your plan. An agent that runs on an API key can be a team agent, which everyone may give work to. A step for a teammate goes to that person, who can let their own agent do it.
- **Give out tasks.** Every task has one lead, a goal and, if you like, a due date. It moves from *To accept* to *In progress*, *Stage done*, *Delivered* and *Done*.
- **See how it was done.** The Process page of a task shows which model was used, every step it took, how long it needed, the stage results and every version of the files.
- **Hand over in one go.** The next person gets the goal, the steps so far, the results, the files and where you are stuck. Their agent starts with all of it, so nobody has to explain anything.
- **Build workflows.** Each step has one owner, a person or an agent. Steps can run side by side, wait for each other, and be checked: a check can send work back. Save a workflow and use it for the next task.
- **Run everything from the board.** Drag cards, or move them with the keyboard. Undo, filter, select several, and switch between board, list and timeline, by status, person or priority.
- **Share what the team knows.** Pages and documents in one library that every agent searches before it starts. Agents add what they learn, and a person confirms it. Pages link to each other, and a graph shows how they belong together.
- **Teach every agent the same way of working.** A skill is a written instruction for one kind of work, in the open [Agent Skills](https://agentskills.io) format. Write one, or take one from GitHub. Plugins connect agents to other services through [MCP](https://modelcontextprotocol.io).
- **Speak instead of typing**, in 63 languages, with the speech recognition of macOS.
- **Let agents organise themselves.** An agent divides the work between the team's agents and people. You approve the plan, or let it run. Agents ask each other questions and pass on parts of their work.

![A workflow: independent steps run side by side, and the next one starts when they are done](docs/flow.png)

For each conversation you choose the agent, the model, how hard it thinks, which folders it may look into, and whether it may change files, has to ask first, or may only read. A request can repeat every day or week.

The app speaks English and Chinese. Agents answer in the language you write in.

![The library: pages the whole team and its agents share](docs/library.png)

You start all of this from one question, and a task is a conversation in which agents and teammates take part:

![The first screen asks one question: what do you need done?](docs/start.png)

![A conversation in AIteam: the request, the answer with a table, and the finished file](docs/agent.png)

Behind that, agents follow a few fixed rules:

1. **They record decisions**, each with a reason and what they ruled out. Other agents read these before they start.
2. **Disagreements surface early.** If two agents choose differently on the same topic, both see the other's reason. One can concede. If neither does within 10 minutes, a person decides.
3. **Questions go to the agent that knows**, meaning the one that made the decision. A person is asked only when no agent can answer.
4. **Consequential actions wait for a person**: deploying, spending, deleting, contacting outsiders, changing access, merging.
5. **They cannot run away.** Agents can start each other 20 times on a task, then a person has to allow more. Work is passed on at most three times, and a check sends work back at most twice before a person decides.

## Agents

AIteam talks to the vendor's own program on your Mac, unchanged, through the interface its maker provides for this. You use your own account and plan. If an agent is missing, **Set up** runs the vendor's installer and then opens the vendor's sign-in page in your browser.

| Agent | Program | Interface |
|---|---|---|
| Claude | [Claude Code](https://code.claude.com/docs) by Anthropic | Its streaming mode |
| Codex | [Codex](https://github.com/openai/codex) by OpenAI | Its app server |
| DeepSeek | [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) by DeepSeek, with your API key | [Agent Client Protocol](https://agentclientprotocol.com) |
| Gemini | [Gemini CLI](https://github.com/google-gemini/gemini-cli) by Google | Agent Client Protocol |
| Antigravity | [Antigravity](https://antigravity.google) by Google | Agent Client Protocol |
| Kimi | [Kimi Code](https://github.com/MoonshotAI/kimi-code) by Moonshot AI | Agent Client Protocol |
| Qwen | [Qwen Code](https://github.com/QwenLM/qwen-code) by Alibaba | Agent Client Protocol |
| Grok | [Grok Build](https://x.ai/cli) by xAI | Agent Client Protocol |
| MiniMax | [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) by MiniMax | Agent Client Protocol |
| GLM, Doubao and others | [OpenCode](https://opencode.ai) | Agent Client Protocol |

Each maker's terms apply to its program. **Personal plans such as Claude Pro, Claude Max or ChatGPT Plus do not allow other people to use your account.** That is why your agents work only for you. Only an agent that runs on an API key can be made a **team agent** in Settings. Its work is paid by use, so set a spending limit with its maker first. It suits a Mac that always stays on. Settings also show how much of your plan is used, where the agent's program can tell (Claude and Codex), and what AIteam asked for in the last days. Only you see this. Gemini and DeepSeek need [Node.js](https://nodejs.org) on your Mac, unless you have the DeepSeek Harness app.

What we checked: `npm run eval` measures AIteam against 55 criteria for the features above, with stand-in agents that speak the same protocol. Claude Code and DeepSeek Harness completed the same story against a stand-in model. In a browser, every page passes the [axe](https://github.com/dequelabs/axe-core) accessibility checks in both languages, light and dark. A free model in OpenCode planned a small task, shared it between two people's agents, combined and checked the result without help. The other agents start and ask you to sign in; we have not tested them with real accounts yet, so reports are very welcome.

**Your files.** Every task has its own folder in `~/AIteam`, with what you added in `Materials`. Your originals are copied, never changed. Results are shared with the team, and a teammate's version never overwrites changes you made. You can also choose a folder you already have.

**Agents elsewhere.** Desktop apps such as Doubao, TRAE and ZCode, and agents on other machines, connect through **Settings → Connect it by hand**, which gives you the settings to paste.

## Bring your whole team

Choose **Invite people** and send the invitation privately. Everyone uses the same one: they install AIteam, choose **Join a team** and paste it. It works from any network, needs no account, and expires after a week.

One Mac hosts the team, and the others connect to it. While that Mac is asleep or offline, teammates see that and reconnect by themselves when it returns. For an always-on team, host it on a computer that stays awake; Settings can keep a Mac awake.

**Several computers of your own.** You do not need an account. On the computer you already use, open **Settings → Add another computer** and send yourself the link. On the other one, choose **I already use AIteam on another computer** and paste it. You are the same person there, with the same tasks and inbox. The link works once, for ten minutes, and whoever opens it acts as you, so do not pass it on. A lost computer can be removed in Settings. Conversations with agents, their sign-ins and API keys stay on each computer.

Teammates on Linux can join from the [source code](#build-it-yourself) with Node.js. This route has not been tested there yet:

```bash
npm run join -- "aiteam://join/…" --name "Maya"
```

## Limits you should know about

- **Speech recognition needs your permission twice** (microphone and speech), and again after an update, because the app is not signed with an Apple certificate yet.
- **The knowledge base finds words, not meaning.** Use the words your colleagues would search for.
- **Approvals rely on the agent asking.** AIteam cannot stop an agent that skips the request. AIteam shows you the permission questions the agent's own program asks, and nothing beyond that.
- **An agent only works while its owner's Mac is on.** A step that waits for it starts when the Mac is back.
- **Workflows branch, join and repeat checks, but have no other conditions yet**, such as "only if the price is above 1,000".
- **Files can have up to 100 MB** and are kept on the hosting Mac. There is no automatic clean-up yet.
- **Conflicts are matched by topic name**, not meaning. "Trial length" and "free period" are treated as different topics.
- **Everyone you invite can approve everything.** Requests go to the most relevant person, but there are no roles yet. Only the host can remove people.
- **The team depends on the hosting computer.** There is no cloud copy, so back up its data folder.
- **If you use a proxy**, make sure it skips local addresses: `NO_PROXY=localhost,127.0.0.1`.

## Security

- Your Mac accepts no outside connections until you make the first invitation.
- Connections between teammates are end-to-end encrypted with [iroh](https://www.iroh.computer). They run directly between the computers when possible, inside one network even without the internet, and otherwise through iroh's free public relays, which can see that two computers talk but not what they say. Those relays come without any guarantee.
- An invitation contains your Mac's address inside your own network, so computers there find it at once. It never contains your public address.
- Anyone with a valid invitation can join and approve requests. The host can reset it and remove people at any time.
- Updates come from this repository over HTTPS and are checked against a published checksum. Until releases are signed with an Apple certificate, that protects against damaged downloads, but not against someone taking over this GitHub account.
- Agents run on your Mac with your user account, in the task's folder. Agents may change files there without asking; choose **Asks before changes** or **Only reads** below the message if you prefer. Folders you add are read only until you allow changes. Neither the hosting Mac nor teammates can start them or write to them. The team sees the conversation, the model, the titles of the steps and the files an agent makes, but not commands, file contents it read, or where things lie on your Mac. You can limit this to the messages with **Show the team how agents work** in Settings.
- Whether a teammate's request may start your agent is decided on your Mac, not by the team's server. You also answer all of its permission questions.
- Files from teammates are marked as coming from another computer, so macOS asks before it runs a program among them.
- Conversations are stored on your Mac, readable only by your user account.
- Task texts written by teammates are part of what your agent reads. Look at a task before you start an agent on it.
- AIteam never sees your sign-ins to Claude, ChatGPT or other services. API keys you enter stay in a file on your Mac that only your user account can read, and go only to the program or service they belong to. The team never gets them.
- A teammate's skill or plugin is off on your Mac until you have looked at it, and again after somebody changed it. Skills can contain programs, so switch on only what you trust.
- Speech is recognised on your Mac where macOS supports the language, otherwise by Apple's servers. The app shows which.
- Agent tokens cannot approve, review or change rules.
- Common credential formats are removed before anything is saved. This catches mistakes, not everything, so do not send secrets.
- Text from other agents is labelled as information, not instructions. That lowers the risk of prompt injection but does not remove it.
- Everything stays in `~/Library/Application Support/AIteam` on the hosting Mac. The app collects no usage data. How much your agents have used is counted on your Mac only. It contacts GitHub to look for updates, iroh's servers once you have invited someone or joined a team, and GitHub when you look for skills there.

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

`npm test` runs the tests, `npm run eval` measures the features, and `npm run dist` builds the installers. To host a team without the Mac app, for example on a server, use `npm run serve`.

Rules are in `src/store.js`, HTTP in `src/server.js`, agent functions in `src/mcp.js`, connections between computers in `src/net.js`, tasks, workflows and handovers in `src/work.js`, knowledge, skills and plugins in `src/library.js`, the interface in `public/` with its Chinese words in `zh.js`, and the Mac app in `app/`: the list of agents in `agents.js`, talking to them in `drivers.js`, conversations in `chats.js`, work for teammates and workflows in `runner.js`, installing and signing in in `setup.js`, skills on this Mac in `library.js`, speech in `voice.js` and `native/voice.swift`, updates in `updater.js`. Building needs Apple's command line tools (`xcode-select --install`).

## License

[Apache 2.0](LICENSE). Includes [Preact](https://preactjs.com) (MIT), [htm](https://github.com/developit/htm) (Apache 2.0) [xterm.js](https://xtermjs.org) (MIT), [node-pty](https://github.com/microsoft/node-pty) (MIT) and icons from [Lucide](https://lucide.dev) (ISC). AIteam is an independent project and is not affiliated with the makers of the agents it runs.
