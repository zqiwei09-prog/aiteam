AIteam for Mac and Windows, an early prototype. Needs macOS 13 (Ventura) or later, or 64-bit Windows 10 or 11.

> **中文：** 界面支持中英文切换，新增 DeepSeek、团队资料库（知识库、技能、插件）、语音输入和全新的看板。Apple 芯片请下载 `arm64.dmg`，Intel 芯片请下载 `x64.dmg`，Windows 请下载 `win-x64.exe`。说明见 [README.zh-CN](https://github.com/zqiwei09-prog/aiteam/blob/main/README.zh-CN.md)。

**New in 0.6.4: Windows, several computers of your own, and PDFs.**

- **AIteam for Windows**, 64-bit. This first version passed our checks on a Windows computer in the cloud. It has not been used on people's own computers yet, so reports are very welcome.
- **Use AIteam on several computers, without an account.** Open **Settings → Add another computer** and send yourself the link. On the other computer, choose **I already use AIteam on another computer** and paste it. The link works once, for ten minutes, and whoever opens it acts as you, so keep it to yourself. Every computer needs this version.
- **The library reads PDFs** on both systems, and scanned pages with the text recognition of macOS or Windows. For PDFs you added before, choose **Try to read it again**. Windows reads Chinese scans only when Chinese is installed in Windows.
- **Speaking instead of typing on Windows** in Mandarin, Cantonese, English, Japanese and Korean. It downloads its speech recognition once, about 240 MB, and what you say stays on your computer.

> **0.6.4 中文：** 推出 Windows 64 位版（刚推出，只在云端的 Windows 电脑上测过，欢迎反馈）。不用注册账号就能在多台电脑上使用：在“设置 → 添加另一台电脑”里生成链接，在新电脑上粘贴。链接十分钟内有效，只能用一次，不要发给别人；每台电脑都要更新到这个版本。资料库可以读取 PDF 和扫描件的文字，以前加的 PDF 点“重新读取文字”即可；Windows 要装有中文语言才能识别中文扫描件。Windows 也可以用语音输入，第一次使用会下载约 240 MB，说的话只留在自己的电脑上。

**New in 0.6.3: your agents work only for you, and you see what they use.** Nobody on the team can start an agent that runs on your own account any more, so nobody uses up your plan. An agent that runs on an API key can be made a team agent, which everyone may give work to. **If you had opened an agent to the team, it is private again unless it runs on an API key.** Settings show what each agent has used, and for Claude and Codex how much of your plan; only you see it. Everyone on the team should update.

**Fixed in 0.6.3:** Codex answers with another model when your account cannot use its newest one. A connection problem says what to do. "Always allow" covers the same folder, website or command, not everything. Three rare problems that could stop the server, damage the team's log or replace an agent are gone.

> **0.6.3 中文：** 自己的智能体只为自己工作，团队里其他人不能再启动它，也就不会用掉你的用量。用 API key 运行的智能体可以设为“团队智能体”，每个人都能派任务。**以前向团队开放、但用的是个人账号的智能体，会自动变回仅自己使用。** 设置里可以看到每个智能体的用量，Claude 和 Codex 还会显示套餐已用百分比，只有你自己看得到。Codex 的新模型不能用时会自动换一个，连不上网时会说明怎么处理。请全队都更新到这个版本。

**New in 0.6.2: joining a team works from more networks.** Computers in the same network now find each other directly, without the internet. Where only a proxy gets out, as in many offices, AIteam uses the proxy of your Mac. When joining fails, AIteam says whether your network or the other computer is the reason. Both sides need this version, and a new invitation works best.

> **0.6.2 中文：** 更容易加入团队。同一个 Wi-Fi 下直接互连；只能用代理上网的网络会自动走系统代理；失败时会说明是网络问题还是对方电脑没开。两边都要更新到这个版本，并重新发一次邀请。

**New in 0.6:** Chinese and English, DeepSeek, a shared library, and speaking instead of typing.

- **Chinese and English.** Switch in Settings or on the first screen. It follows your Mac by default.
- **DeepSeek** as an agent of its own, with your API key. Claude and Gemini accept API keys too.
- **A library for the whole team:** a knowledge base that agents search and add to, a graph of how pages belong together, skills every agent follows, and plugins (MCP servers) with each person's own keys.
- **Voice input** in 63 languages. Speech stays on your Mac where macOS has the language installed, such as Mandarin or US English on ours.
- **More control for each conversation:** the model, how hard it thinks, what it may change, more folders, and requests that repeat.
- **A new board:** drag cards, undo, filter, select several, and switch between board, list and timeline.

**New since 0.2:** talk to agents in plain language inside AIteam, hand tasks over with all files and history, and build workflows that run over several people's computers.

**Fixed:** a form could lose what you typed when news from the team arrived.

- **Apple chip (M1 or later):** download the file ending in `arm64.dmg`
- **Intel Mac:** download the file ending in `x64.dmg`. This version has not been tested on a real Intel Mac.
- **Windows:** download the file ending in `win-x64.exe`. It is not signed, so Windows may show a blue notice: choose **More info**, then **Run anyway**.

**Coming from 0.2?** AIteam updates itself. **Coming from 0.1.0?** Quit AIteam, then replace it with this version. Your team, tasks and connected agents are kept.

Installed copies update themselves. The `.zip` files and `latest.json` are for automatic updates.
