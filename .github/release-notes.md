AIteam for Mac, an early prototype. Needs macOS 13 (Ventura) or later.

> **中文：** 界面支持中英文切换，新增 DeepSeek、团队资料库（知识库、技能、插件）、语音输入和全新的看板。Apple 芯片请下载 `arm64.dmg`，Intel 芯片请下载 `x64.dmg`。说明见 [README.zh-CN](https://github.com/zqiwei09-prog/aiteam/blob/main/README.zh-CN.md)。

**New in 0.6.2: joining a team works from more networks.** Computers in the same network now find each other directly, without the internet. Where only a proxy gets out, as in many offices, AIteam uses the proxy of your Mac. When joining fails, AIteam says whether your network or the other computer is the reason. Both sides need this version, and a new invitation works best.

> **0.6.2 中文：** 更容易加入团队。同一个 Wi-Fi 下直接互连；只能用代理上网的网络会自动走系统代理；失败时会说明是网络问题还是对方电脑没开。两边都要更新到这个版本，并重新发一次邀请。

**New in 0.6:** Chinese and English, DeepSeek, a shared library, and speaking instead of typing.

- **Chinese and English.** Switch in Settings or on the first screen. It follows your Mac by default.
- **DeepSeek** as an agent of its own, with your API key. Claude and Gemini accept API keys too.
- **A library for the whole team:** a knowledge base that agents search and add to, a graph of how pages belong together, skills every agent follows, and plugins (MCP servers) with each person's own keys.
- **Voice input** in 63 languages. Speech stays on your Mac where macOS has the language installed, such as Mandarin or US English on ours.
- **More control for each conversation:** the model, how hard it thinks, what it may change, more folders, and requests that repeat.
- **A new board:** drag cards, undo, filter, select several, and switch between board, list and timeline.

**New since 0.2:** talk to agents in plain language inside AIteam, use teammates' agents with their consent, hand tasks over with all files and history, and build workflows that run over several people's computers.

**Fixed:** a form could lose what you typed when news from the team arrived.

- **Apple chip (M1 or later):** download the file ending in `arm64.dmg`
- **Intel Mac:** download the file ending in `x64.dmg`. This version has not been tested on a real Intel Mac.

**Coming from 0.2?** AIteam updates itself. **Coming from 0.1.0?** Quit AIteam, then replace it with this version. Your team, tasks and connected agents are kept.

The `.zip` files and `latest.json` are for automatic updates.
