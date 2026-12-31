// The heart of the app: say what you need, and talk with agents and teammates about it.
import { html, t, plural, useState, useEffect, useRef, native, app, act, go, toast, openDialog, closeDialog, isAgent, isMe, isHere, nameOf, fullName, You, agent, task, worker, startable, chatsOf, toolOf, outputsOf, ago,
  Icon, Avatar, Button, IconButton, Field, Menu, MenuItem } from './ui.js';
import { AgentMenu, Composer, RecipientMenu, agentName, draft, isRemote, local, spellOut, usable } from './composer.js';
import { tError } from './i18n.js';
import { Markdown } from './markdown.js';
import { Chip, fileIcon, look } from './work.js';

export { draft };
const remembered = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`aiteam-${key}`)) ?? fallback; } catch { return fallback; } };
const remember = (key, value) => localStorage.setItem(`aiteam-${key}`, JSON.stringify(value));

/** What the person chose last time. usable() makes sure it can really start. */
const lastWho = () => { const who = remembered('who', null); return who?.group || who?.tools?.length ? who : { tools: ['claude'], group: null }; };

/** A short name for a task, taken from the first words of what the person wrote. */
export function titleFrom(text) {
  const first = text.trim().replace(/(^|\s)\/[a-z0-9-]+(?=\s|$)/g, '').trim().split(/\n|(?<=[。！？!?])|(?<=\.)\s/)[0].trim().replace(/[。.!！?？,，:：;；]+$/, '');
  if (first.length <= 60) return first || t('New task');
  const cut = first.slice(0, 58);
  return `${/\s/.test(cut) ? cut.replace(/\s+\S*$/, '') : cut}…`;
}

/** What a planning agent is asked to do before any work starts. Agents read this, so it stays in English. */
const PLAN = 'Before doing any of this yourself, plan it with the team. Use the aiteam "team" tool to see which agents and people there are, then the "plan" tool to divide the work into 2 to 6 steps. Give each step one owner who fits it, clear instructions, and only the earlier steps it really needs, so independent steps run side by side. End with a step of the kind "check", by a different agent if there is one. Then tell the person in two or three sentences how you divided it, and stop. The work itself: ';
const members = (who) => (who.group ? app.groups.find((g) => g.id === who.group)?.members ?? [] : who.tools.map((tool) => ({ tool })));

export function GroupDialog({ id }) {
  const old = app.groups.find((g) => g.id === id);
  const [name, setName] = useState(old?.name ?? t('Write and check'));
  const [relay, setRelay] = useState(old?.relay ?? true);
  const [list, setList] = useState(old?.members ?? [{ tool: 'claude', role: t('Write the first complete version.') }, { tool: 'codex', role: t('Check facts, numbers and wording. List what should change and why.') }]);
  const change = (n, part) => setList(list.map((m, i) => (i === n ? { ...m, ...part } : m)));
  const save = async (e) => {
    e.preventDefault();
    const made = id ?? crypto.randomUUID();
    app.groups = await native.groups([...app.groups.filter((g) => g.id !== id), { id: made, name, relay, members: list }]);
    closeDialog();
    app.pickGroup?.(made);
    toast(t('Group saved'));
  };
  const remove = async () => { app.groups = await native.groups(app.groups.filter((g) => g.id !== id)); closeDialog(); };
  return html`<h2>${old ? t('Edit group') : t('New group')}</h2><p>A group is a set of agents that work on a task together, each with its own part.</p><form onSubmit=${save}>
    <${Field} label="Name"><input name="name" required maxlength="40" autocomplete="off" value=${name} onInput=${(e) => setName(e.target.value)} /><//>
    <ol class="group-members">${list.map((m, n) => html`<li key=${n}><select aria-label="Agent ${n + 1}" value=${m.tool} onChange=${(e) => change(n, { tool: e.target.value })}>${app.agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select>
      <textarea rows="1" aria-label="Its part" placeholder="What is its part?" maxlength="500" value=${m.role} onInput=${(e) => change(n, { role: e.target.value })} />${list.length > 2 ? html`<${IconButton} icon="x" label="Remove" onClick=${() => setList(list.filter((_, i) => i !== n))} />` : html`<span />`}</li>`)}</ol>
    ${list.length < 6 && html`<${Button} icon="plus" kind="small" onClick=${() => setList([...list, { tool: 'claude', role: '' }])}>Add an agent<//>`}
    <fieldset class="choice-list"><legend>How they work</legend>
      <label class="check"><input type="radio" name="how" checked=${relay} onChange=${() => setRelay(true)} /><span>One after another<small>Each one continues where the last stopped. At the end, the first one puts it all together.</small></span></label>
      <label class="check"><input type="radio" name="how" checked=${!relay} onChange=${() => setRelay(false)} /><span>At the same time<small>They split the work between them. Faster, and uses more of your plans.</small></span></label></fieldset>
    <footer><button class="button primary" type="submit"><span>Save group</span></button><${Button} onClick=${closeDialog}>Cancel<//>${old && html`<span class="push"><${Button} onClick=${remove}>Delete<//></span>`}</footer></form>`;
}

// ---- starting something new ------------------------------------------------

const IDEAS = [['presentation', 'Turn my material into a sales deck', 'Make a sales presentation of about 10 slides from the material I attached. Audience: '], ['globe', 'Research something and compare', 'Research and compare the options for … and summarize them in one table with a recommendation.'], ['file-text', 'Check and improve a document', 'Read the attached document. Point out mistakes, gaps and unclear parts, then make an improved version.']];
const HOW = [[null, 'zap', 'Start right away', 'The agent begins as soon as you send.'], ['ask', 'waypoints', 'Plan first, I approve', 'It divides the work between the team’s agents and people. You see the plan and start it.'], ['free', 'workflow', 'Let agents organise themselves', 'It plans, and the steps start by themselves. Agents still ask before anything risky, and stop after 20 automatic starts.']];

export function NewView() {
  const [who, setWho] = useState(() => { const next = app.pickNext; app.pickNext = null; return next ? { tools: [local(next)], group: null } : lastWho(); });
  const [to, setTo] = useState(null); // someone else's task
  const [due, setDue] = useState('');
  const [plan, setPlan] = useState(null); // null, 'ask' or 'free'
  const [mode, setMode] = useState(app.defaults.mode);
  useEffect(() => { app.pickGroup = (id) => choose({ group: id, tools: [] }); return () => { app.pickGroup = null; }; });
  const [chose, setChose] = useState(false); // somebody who picks a missing agent here wants to set it up
  const choose = (next) => { setChose(true); setWho(next); if (next.group || next.tools.length) remember('who', next); };
  const valid = chose && !(who.group && !app.groups.some((g) => g.id === who.group)) ? who : usable(who);
  const team = members(valid).map((m) => ({ ...app.defaults.choices[local(m.tool)], ...m }));
  const people = app.state.members.filter((m) => !isMe(m.id));
  const start = async (text, files, { places, main }) => {
    const title = titleFrom(text || files[0].name);
    const out = await act('brief', { title, goal: text || t`See the attached files: ${files.map((f) => f.name).join(', ')}`, due, autonomy: plan ?? 'ask', ...(to && { lead: to }) });
    if (!out) return false;
    const ids = files.map((f) => f.id);
    if (native && main) await native.usePicked(out.id);
    if (to || !team.length) {
      if (native && ids.length) await native.addFiles({ task: out.id, title, files: ids }).catch((err) => toast(err.message));
      if (to) toast(t`Sent to ${nameOf(to)}`);
    } else begin({ task: out.id, title, text: text || t('Please look at the files I added and tell me what you can do with them.'), files, places, mode, plan: Boolean(plan), team: plan ? team.slice(0, 1) : team, relay: !plan && app.groups.find((g) => g.id === valid.group)?.relay });
    go(`task/${out.id}`);
    return true;
  };
  const how = HOW.find(([v]) => v === plan);
  const missing = native && !to && [...new Set(team.map((m) => local(m.tool)))].filter((id) => toolOf(id)?.needs);
  return html`<div class="scroll new"><h1>What do you need done?</h1>
    <${Composer} id="new" big label="Describe what you need" placeholder="Say it in your own words. Drop files here if they help." onSend=${start} people=${app.state.members} mode=${!to && team.length > 0 && mode} onMode=${async (m) => { setMode(m); app.defaults = await native.defaults({ mode: m }); }}
      right=${!to && (native || startable().length > 0) && html`<${AgentMenu} value=${valid} onChange=${choose} />`} />
    <div class="new-more">
      ${people.length > 0 && html`<${Menu} label=${t`${to ? nameOf(to) : t('My task')}: whose task it is`} trigger=${html`${to ? html`<${Avatar} id=${to} size=${18} presence=${false} />` : html`<${Icon} name="user-plus" size=${15} />`}<span>${to ? nameOf(to) : t('My task')}</span>`}><${MenuItem} checked=${!to} onClick=${() => setTo(null)}><${Avatar} id=${app.state.me} size=${20} presence=${false} />My task<//>${people.map((m) => html`<${MenuItem} key=${m.id} checked=${to === m.id} onClick=${() => setTo(m.id)}><${Avatar} id=${m.id} size=${20} />${m.name}<//>`)}<//>`}
      ${!to && team.length > 0 && html`<${Menu} label=${t`${t(how[2])}: how the work starts`} trigger=${html`<${Icon} name=${how[1]} size=${15} /><span>${t(how[2])}</span>`}>${HOW.map(([v, icon, name, about]) => html`<button type="button" role="menuitem" class="menu-item tall" key=${name} onClick=${() => setPlan(v)}><${Icon} name=${icon} /><span><b>${t(name)}</b><small>${t(about)}</small></span>${v === plan && html`<${Icon} name="check" />`}</button>`)}<//>`}
      ${(people.length > 0 || due) && html`<label class="due"><${Icon} name="calendar" size=${15} /><span>Due</span><input type="date" aria-label="Due date (optional)" value=${due} min=${new Date().toLocaleDateString('sv')} onInput=${(e) => setDue(e.target.value)} /></label>`}</div>
    ${to && html`<p class="soft new-hint">${nameOf(to)} gets it in the inbox and accepts it, then works on it with their own agents.</p>`}
    ${missing && missing.map((id) => html`<${SetUp} key=${id} tool=${id} />`)}
    ${!missing?.length && html`<ul class="ideas">${IDEAS.map(([icon, title, words]) => html`<li><button type="button" onClick=${() => app.write(t(words))}><${Icon} name=${icon} size=${18} />${t(title)}</button></li>`)}</ul>`}
    ${!to && !team.length && html`<p class="soft">Without an agent, this becomes a task for you and your team.</p>`}</div>`;
}

/** Puts agents on a task and gives them the first message. Problems show up in the conversation. */
async function begin({ task: id, title, text, files, places, mode, team, relay, plan }) {
  const shown = text;
  text = (plan ? PLAN : '') + spellOut(text);
  try {
    const here = team.filter((m) => !isRemote(local(m.tool))).map((m) => ({ ...m, tool: local(m.tool) }));
    if (!here.length && files.length) await native.addFiles({ task: id, title, files: files.map((f) => f.id) });
    for (const m of team.filter((x) => isRemote(local(x.tool)))) await act('request', { brief: id, worker: m.tool, text });
    if (!here.length) return;
    const made = await native.startWork({ task: id, title, owner: nameOf(app.state.me), members: here, text, shown, files: files.map((f) => f.id), relay, mode, ...(places?.length && { places }) });
    const theirs = app.chats.filter((c) => made.includes(c.id)).map((c) => c.agent);
    act('edit', { id, agents: [...new Set([...(task(id)?.agents ?? []), ...theirs])] });
  } catch (err) { toast(err.message); }
}

/** Asks this person's agent to divide a task that is already there. */
export function planTask(b) {
  const tool = usable({ group: null, tools: lastWho().tools.length ? lastWho().tools : ['claude'] }).tools[0];
  begin({ task: b.id, title: b.title, text: b.goal, files: [], team: [{ tool, ...app.defaults.choices[tool] }], plan: true });
  go(`task/${b.id}`);
}

// ---- setting an agent up ---------------------------------------------------

/** For agents that run on an API key. The key stays on this Mac. */
export function KeyForm({ a, onDone }) {
  const [value, setValue] = useState('');
  const save = async (e) => { e.preventDefault(); if (!value.trim()) return; try { await native.setKey({ id: a.id, value }); setValue(''); onDone?.(); } catch (err) { toast(err.message); } };
  return html`<form class="paste" onSubmit=${save}><input type="password" aria-label="API key for ${a.name}" placeholder="Paste your API key" autocomplete="off" value=${value} onInput=${(e) => setValue(e.target.value)} /><button class="button primary" type="submit" disabled=${!value.trim()}><span>Save</span></button></form>
    <p class="soft small"><button type="button" class="text-button" onClick=${() => native.openLink(a.key.page)}>Get a key from ${a.maker}</button> It stays on this Mac, in a file only your account can read. Your team never sees it.</p>`;
}

/** Installs and signs in with one click. The person only ever sees the vendor's own sign-in page. */
export function SetUp({ tool, compact }) {
  const a = toolOf(tool);
  const job = app.jobs[tool];
  const [code, setCode] = useState('');
  const [details, setDetails] = useState(false);
  const [byKey, setByKey] = useState(false);
  if (!a) return null;
  const running = job?.state === 'running';
  const start = () => { app.wanted = tool; return a.needs === 'install' ? native.installAgent(tool) : native.signInAgent(tool); };
  const stop = () => { app.wanted = null; native.cancelSetup(tool); delete app.jobs[tool]; app.redraw(); };
  if (!running) {
    const key = a.needs !== 'install' && a.key && (a.key.only || byKey);
    if (compact && key) return html`<div class="setup"><${KeyForm} a=${a} onDone=${() => setByKey(false)} /></div>`;
    return html`<div class="setup">${!compact && html`<p><b>${a.needs === 'install' ? t`${a.name} is not on this Mac yet.` : key ? t`${a.name} needs your API key.` : t`Sign in to ${a.name} to continue.`}</b> ${a.needs === 'install' ? t`AIteam can add ${a.maker}’s ${a.product} for you, then you connect your own account.` : key ? '' : a.hands ? t`${a.name} asks here how you want to connect.` : t`You use your own ${a.maker} account. The page opens in your browser, and AIteam never sees your password.`}</p>`}
      ${job?.state === 'failed' && html`<p class="notice" role="alert">${t`That did not work: ${job.message}`}</p>`}
      ${key ? html`<${KeyForm} a=${a} />` : html`<div class="row"><${Button} kind=${compact ? 'small' : 'primary'} onClick=${start}>${job?.state === 'failed' ? t('Try again') : a.needs === 'install' ? t`Set up ${a.name}` : t('Sign in')}<//>${a.key && a.needs !== 'install' && html`<button type="button" class="text-button" onClick=${() => setByKey(true)}>Use an API key instead</button>`}</div>`}</div>`;
  }
  return html`<div class="setup" role="status"><p class="busy"><i class="spin" /><b>${job.kind === 'install' ? t`Adding ${a.name} to this Mac…` : t`Waiting for you to sign in to ${a.name}…`}</b></p>
    ${job.kind === 'install' ? html`<p class="soft">This usually takes about a minute.</p>` : job.hands ? html`<p>Finish it here. ${a.name} asks how you want to connect.</p>` : html`<p>Your browser shows the sign-in page. Come back here when it says you are done.</p>
      ${job.code && html`<p>Make sure the page shows this code: <strong class="code">${job.code}</strong></p>`}
      ${job.wantsCode && html`<form class="paste" onSubmit=${(e) => { e.preventDefault(); native.setupCode({ id: tool, code }); setCode(''); }}><input aria-label="Code from the page" placeholder="Only if the page gives you a code, paste it here" autocomplete="off" value=${code} onInput=${(e) => setCode(e.target.value)} />${code && html`<button class="button small" type="submit"><span>Continue</span></button>`}</form>`}`}
    ${(details || job.hands) && html`<${Terminal} id=${tool} />`}
    <div class="row">${job.link && html`<${Button} kind="small" onClick=${() => native.openLink(job.link)}>Open the page again<//>`}${job.kind === 'install' && html`<${Button} kind="small" onClick=${() => setDetails(!details)}>${details ? t('Hide details') : t('Show details')}<//>`}<${Button} kind="small" onClick=${stop}>Cancel<//></div></div>`;
}

/** Only used while an installer or a sign-in needs answers that have no page of their own. */
function Terminal({ id }) {
  const box = useRef();
  useEffect(() => {
    let term, stop;
    (async () => {
      const [{ Terminal: Screen }, { FitAddon }] = await Promise.all([import('./xterm.js'), import('./xterm-fit.js')]);
      if (!box.current) return;
      term = new Screen({ fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace', theme: { background: '#10142b', foreground: '#e6e9fb' }, cursorBlink: true });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(box.current);
      term.onData((d) => native.type(id, d));
      term.onResize(({ cols, rows }) => native.size(id, cols, rows));
      fit.fit();
      term.write(await native.setupScreen(id));
      const hear = ({ detail }) => { if (detail.id === id) term.write(detail.data); };
      window.addEventListener('setup-screen', hear);
      stop = () => window.removeEventListener('setup-screen', hear);
      term.focus();
    })();
    return () => { stop?.(); term?.dispose(); };
  }, [id]);
  return html`<div class="setup-screen" ref=${box} />`;
}

// ---- the conversation ------------------------------------------------------

const STEP_ICONS = { read: 'book-open', edit: 'square-pen', search: 'search', run: 'zap', web: 'globe', think: 'sparkles', other: 'circle-dot' };

function Steps({ list, live }) {
  const now = list.findLast((s) => s.status === 'working');
  const failed = list.filter((s) => s.status === 'failed').length;
  return html`<details class="steps-done"><summary>${live && now ? html`<i class="spin" /><span>${now.title}</span>` : html`<${Icon} name="check" size=${14} /><span>${list.length === 1 ? tError(list[0].title) : failed > 0 ? t`${list.length} steps, ${failed} did not work` : t`${list.length} steps`}</span>`}</summary>
    <ol>${list.map((s) => html`<li key=${s.id} class=${s.status}><${Icon} name=${STEP_ICONS[s.kind] ?? 'circle-dot'} size=${14} /><div>${tError(s.title)}${s.status === 'failed' && html` <small>did not work</small>`}${s.detail && html`<details><summary>Details</summary><pre>${s.detail}</pre></details>`}</div></li>`)}</ol></details>`;
}

export function AskCard({ chat, item }) {
  const say = (answer) => native.answerAsk({ chat: chat.id, ask: item.id, answer });
  if (item.answer === 'gone') return html`<p class="answered"><${Icon} name="x" size=${14} />${t`Not answered: ${item.title}`}</p>`;
  if (item.answer) return html`<p class="answered"><${Icon} name=${item.answer === 'no' ? 'x' : 'check'} size=${14} />${item.answer === 'no' ? t`You said no: ${item.title}` : t`You allowed: ${item.title}`}</p>`;
  const what = { run: 'wants to run something on this Mac', edit: 'wants to change files', web: 'wants to use the internet', read: 'wants to read a file outside the task folder' }[item.kind] ?? 'needs your permission';
  return html`<div class="ask" role="group" aria-label="Permission"><p><b>${nameOf(chat.agent)}</b> ${t(what)}</p><h3 aria-level="2">${item.title}</h3>
    ${item.detail && html`<details><summary>Show exactly what</summary><pre>${item.detail}</pre></details>`}
    <footer><${Button} kind="primary" onClick=${() => say('yes')}>Allow<//>${item.always && html`<${Button} onClick=${() => say('always')}>Always allow this here<//>`}<${Button} onClick=${() => say('no')}>Don’t allow<//></footer></div>`;
}

const FileChip = ({ id, name }) => html`<button type="button" class="file-chip" title="Look at ${name}" onClick=${() => native.previewFile({ task: id, name }).catch((err) => toast(err.message))}><${Icon} name=${fileIcon(name)} size=${16} /><span>${name.split('/').pop()}</span></button>`;

/** Marks names after "@". */
function words(n) {
  return n.mentions.reduce((parts, id) => parts.flatMap((p) => (typeof p !== 'string' ? [p] : p.split(new RegExp(`(@${fullName(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i')).map((x, i) => (i % 2 ? html`<mark class=${isMe(id) ? 'to-you' : ''}>${x}</mark>` : x)))), [n.text]);
}

/** Everything that happened on a task, in order: shared messages, and what agents on this Mac do. */
function entries(b, chats) {
  const mirrored = new Set(chats.flatMap((c) => c.items.map((i) => i.comment).filter(Boolean)));
  const out = [{ key: 'goal', at: b.at, by: b.by, text: b.goal, mentions: [] }];
  for (const n of app.state.comments) if (n.brief === b.id && !mirrored.has(n.id)) out.push({ key: n.id, comment: n, at: n.at, by: n.by, text: n.text, mentions: n.mentions });
  for (const c of chats) c.items.forEach((i, n) => {
    const live = n === c.items.length - 1;
    if (i.type === 'turn' ? i.files?.length || i.stopped : !(i.type === 'problem' && i.signIn) || (live && c.state === 'signin')) out.push({ key: `${c.id}-${i.id}`, at: i.at + app.skew, by: c.agent, chat: c, item: i, live });
  });
  for (const h of app.state.handovers) if (h.brief === b.id) {
    out.push({ key: h.id, at: h.at, by: h.from, event: html`${h.first ? t`gave this task to ${nameOf(h.to)}` : t`handed this task to ${nameOf(h.to)}`}${h.note && html`<br />“${h.note}”`}` });
    if (h.answeredAt) out.push({ key: `${h.id}a`, at: h.answeredAt, by: h.to, event: h.status === 'accepted' ? t('took it on') : t('did not take it on') });
  }
  for (const s of app.state.stages) if (s.brief === b.id) out.push({ key: s.id, at: s.at, by: s.by, event: html`${t`finished “${s.title}”`}${!s.item && s.note && html`<br />${s.note}`}`, outputs: s.outputs });
  for (const e of app.state.feed) if ((e.type === 'gate.decided' || e.type === 'member.joined') && app.state.gates.find((g) => g.id === e.id)?.brief === b.id) out.push({ key: `e${e.seq}`, at: e.at, by: e.by, event: e.note === 'approved' ? t`approved: ${app.state.gates.find((g) => g.id === e.id).action}` : t`declined: ${app.state.gates.find((g) => g.id === e.id).action}` });
  return out.sort((x, y) => x.at - y.at);
}

function Entry({ e, b, before }) {
  const same = before && before.by === e.by && !before.event && !e.event && e.at - before.at < 10 * 60_000;
  if (e.event) return html`<li class="event"><p><b>${You(e.by)}</b> ${e.event}</p>${e.outputs?.length > 0 && html`<div class="made">${e.outputs.map((id) => html`<${Chip} key=${id} id=${id} />`)}</div>`}</li>`;
  const { item, chat } = e;
  const mineToPass = e.comment && !isMe(e.by) && !isAgent(e.by) && native && chatsOf(b.id).filter((c) => e.comment.mentions.includes(c.agent));
  let body;
  if (!item) body = isAgent(e.by) ? html`<${Markdown} text=${e.text} />` : html`<p class="plain">${words(e)}</p>`;
  else if (item.type === 'said') body = html`<${Markdown} text=${item.text} />`;
  else if (item.type === 'steps') body = html`<${Steps} list=${item.list} live=${e.live && chat.state === 'working'} />`;
  else if (item.type === 'ask') body = html`<${AskCard} chat=${chat} item=${item} />`;
  else if (item.type === 'problem') body = item.signIn ? html`<${SetUp} tool=${chat.tool} />` : html`<div class="setup"><p class="notice">${tError(item.text)}</p>${e.live && html`<${Button} kind="small" icon="rotate-ccw" onClick=${() => native.retryChat(chat.id)}>Try again<//>`}</div>`;
  else if (item.type === 'turn') body = html`${item.stopped && html`<p class="answered">Stopped</p>`}${item.files?.length > 0 && html`<div class="made">${item.files.map((f) => html`<${FileChip} key=${f} id=${b.id} name=${f} />`)}</div>`}`;
  if (!body) return null;
  return html`<li class="message ${same ? 'same' : ''} ${isMe(e.by) ? 'mine' : ''}">${same ? html`<span class="gap" />` : html`<${Avatar} id=${e.by} size=${30} presence=${false} />`}<div>${!same && html`<p class="by"><b>${You(e.by)}</b>${chat?.role && html`<small>${chat.role}</small>`}<time>${ago(e.at)}</time></p>`}${body}
    ${mineToPass && mineToPass.map((c) => html`<${Button} kind="small" onClick=${() => { native.say({ task: b.id, title: b.title, owner: nameOf(app.state.me), to: [c.id], text: `${nameOf(e.by)} writes: ${e.text}`, files: [] }); toast(t`Passed on to ${nameOf(c.agent)}`); }}>Pass on to ${nameOf(c.agent)}<//>`)}</div></li>`;
}

export function Conversation({ b, Requests }) {
  const chats = chatsOf(b.id);
  const list = useRef();
  const stick = useRef(true);
  const [to, setTo] = useState(null);
  // Answering in a teammate's task must not start an agent of your own unless you choose one.
  const [chose, setWho] = useState(null);
  const who = chose ?? usable(isMe(b.lead) && !b.agents.some((id) => isMe(agent(id)?.owner)) ? lastWho() : { tools: [], group: null });
  // Team agents that were asked something here, or were just added.
  const theirs = [...new Set([...(app.remotes[b.id] ?? []), ...app.state.jobs.filter((j) => j.brief === b.id && !j.item).map((j) => j.worker)])].filter((id) => worker(id)?.ready && (worker(id).share === 'team' || isMe(worker(id).member)) && !isHere(id));
  const all = entries(b, chats);
  const active = chats.filter((c) => ['starting', 'working'].includes(c.state));
  const tail = all.at(-1);
  useEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [all.length, tail?.item?.text?.length, tail?.item?.list?.length, active.length]);
  const everyone = [...chats.map((c) => c.id), ...theirs];
  const chosen = to === null ? (chats.length ? [...chats.map((c) => c.id), ...theirs.filter((id) => app.remotes[b.id]?.has(id))] : theirs) : to.filter((id) => everyone.includes(id));
  const closed = b.status === 'done';
  const people = [...app.state.members, ...app.state.agents].filter((x) => !isMe(x.id));
  const away = app.state.runs.filter((r) => r.brief === b.id && r.status === 'running' && !chats.some((c) => c.agent === r.by));
  const asked = app.state.jobs.filter((j) => j.brief === b.id && j.needsOk && !isMe(j.to));
  const talking = chats.filter((c) => chosen.includes(c.id));
  const mode = everyone.length ? talking[0]?.mode : members(who).length > 0 && app.defaults.mode;

  const add = (tool) => {
    if (isRemote(tool)) { (app.remotes[b.id] ??= new Set()).add(tool); setTo([...chosen, tool]); app.redraw(); return; }
    begin({ task: b.id, title: b.title, files: [], team: [{ tool, ...app.defaults.choices[tool] }], text: `You are joining this task. The goal: ${b.goal}\n\nCatch up with sync and the files in the folder, then say in one or two sentences how you can help, and wait for an answer.` });
  };
  const send = async (text, files) => {
    const names = files.map((f) => f.name);
    const shared = text || t`Added ${names.join(', ')}`;
    if (!await act('comment', { brief: b.id, text: names.length && text ? `${text}\n\n${names.length === 1 ? t('File') : t('Files')}: ${names.join(', ')}` : shared })) return false;
    stick.current = true;
    if (app.state.info.demo) return true;
    const say = text ? spellOut(text) : 'I added files to the Materials folder. Please take them into account.';
    // Naming an agent sends it to that one only.
    const named = chats.filter((c) => [nameOf(c.agent), fullName(c.agent)].some((n) => text.toLowerCase().includes(`@${n.toLowerCase()}`))).map((c) => c.id);
    const target = named.length ? named : chosen.filter((id) => !isRemote(id));
    const remote = named.length ? [] : chosen.filter(isRemote);
    if (remote.length) {
      if (files.length && !target.length) await native?.addFiles({ task: b.id, title: b.title, files: files.map((f) => f.id) }).catch((err) => toast(err.message));
      for (const id of remote) await act('request', { brief: b.id, worker: id, text: say });
    }
    if (target.length) await native.say({ task: b.id, title: b.title, owner: nameOf(app.state.me), to: target, text: say, files: files.map((f) => f.id) }).catch((err) => toast(err.message));
    else if (!remote.length && !chats.length && members(who).length) await begin({ task: b.id, title: b.title, text: `${b.goal.includes(b.title.replace(/…$/, '')) ? '' : `${b.title}\n`}${b.goal}\n\n${text || say}`, files, mode: app.defaults.mode, team: members(who).map((m) => ({ ...app.defaults.choices[local(m.tool)], ...m })), relay: app.groups.find((g) => g.id === who.group)?.relay });
    else if (!remote.length && files.length) await native?.addFiles({ task: b.id, title: b.title, files: files.map((f) => f.id) }).catch((err) => toast(err.message));
    return true;
  };
  return html`<div class="conversation"><ul class="scroll thread" ref=${list} aria-live="polite" onScroll=${(e) => { stick.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 80; }}>
      ${all.map((e, n) => html`<${Entry} key=${e.key} e=${e} b=${b} before=${all[n - 1]} />`)}
      <${Requests} b=${b} />
      ${active.map((c) => html`<li class="status" key=${c.id}><i class="spin" /><span>${c.state === 'starting' ? t`${nameOf(c.agent)} is getting ready…` : t`${nameOf(c.agent)} is working…`}</span><${Button} kind="small" icon="square" onClick=${() => native.stopChat(c.id)}>Stop<//></li>${c.waiting?.map((w, n) => html`<li class="status waiting-line" key=${n}><${Icon} name="clock" size=${14} /><span>${t`Next: ${w.slice(0, 120)}`}</span></li>`)}`)}
      ${away.map((r) => html`<li class="status" key=${r.id}><i class="spin" /><span>${nameOf(r.by)}: ${r.live?.at(-1)?.title ?? t('Working')}…</span></li>`)}
      ${asked.map((j) => html`<li class="status" key=${j.id}><${Icon} name="clock" size=${14} /><span>${t`Waiting for ${nameOf(j.to)} to start ${nameOf(j.worker)}`}</span>${isMe(agent(j.by)?.owner ?? j.by) && html`<${Button} kind="small" onClick=${() => act('job-cancel', { id: j.id })}>Cancel<//>`}</li>`)}</ul>
    ${closed ? html`<p class="closed">This task is done. <button type="button" class="text-button" onClick=${() => act('finish', { id: b.id, done: false })}>Continue it</button>${isMe(b.lead) && !app.state.pages.some((p) => p.brief === b.id) && html` <button type="button" class="text-button" onClick=${() => openDialog('page', { brief: b.id })}>Keep what you learned</button>`}</p>`
      : html`<div class="write-area"><${Composer} key=${b.id} id=${b.id} task=${b.id} people=${people} label="Message" mode=${mode} onMode=${(m) => { if (talking.length) Promise.all(talking.map((c) => native.adjust({ chat: c.id, mode: m }))).catch((err) => toast(err.message)); else native.defaults({ mode: m }).then((d) => { app.defaults = d; app.redraw(); }); }}
          placeholder=${everyone.length ? t('Reply, ask for changes, or add files…') : members(who).length ? t('Write a message to start…') : t('Write to your team…')} onSend=${send}
          right=${!app.state.info.demo && (native || startable().length > 0) && (everyone.length ? html`<${RecipientMenu} b=${b} chats=${chats} theirs=${theirs} chosen=${chosen} onChange=${setTo} onAdd=${add} />` : html`<${AgentMenu} value=${who} onChange=${setWho} />`)} /></div>`}</div>`;
}

// ---- files -----------------------------------------------------------------

/** What the team has for this task, with older versions one click away. */
export function Files({ b }) {
  const files = outputsOf(b.id);
  const older = (o) => { const out = []; for (let p = o.replaces; p; p = app.state.outputs.find((x) => x.id === p)?.replaces) { const x = app.state.outputs.find((y) => y.id === p); if (!x) break; out.push(x); } return out; };
  const row = (o) => html`<li key=${o.id}><button type="button" title="Look at ${o.name}" onClick=${() => look(o)}><${Icon} name=${fileIcon(o.name)} size=${16} /><span>${o.name}<small>${nameOf(o.by)}, ${ago(o.at)}${o.version > 1 ? `, ${t`version ${o.version}`}` : ''}</small></span></button>
    ${(o.version > 1 || native) && html`<${Menu} align="right" label="More for ${o.name}" trigger=${html`<${Icon} name="ellipsis" />`}>${native && html`<${MenuItem} icon="folder-open" onClick=${() => native.revealShared({ id: o.id, name: o.name }).catch((err) => toast(err.message))}>Show in Finder<//>`}${older(o).map((x) => html`<${MenuItem} key=${x.id} icon="history" onClick=${() => look(x)}>${t`Version ${x.version}, ${ago(x.at)}`}<//>`)}<//>`}</li>`;
  const made = files.filter((o) => o.kind === 'result').reverse(), given = files.filter((o) => o.kind === 'material').reverse();
  return html`<section><h2>Files ${native && !app.state.info.demo && chatsOf(b.id).length > 0 && html`<span class="push"><${Button} kind="small" onClick=${() => native.showFolder(b.id)}>Open folder<//></span>`}</h2>
    ${made.length ? html`<ul class="files">${made.map(row)}</ul>` : html`<p class="soft">Results will appear here.</p>`}
    ${given.length > 0 && html`<h3>Material</h3><ul class="files">${given.map(row)}</ul>`}</section>`;
}

// ---- repeating -------------------------------------------------------------

const EVERY = [['day', 'Every day'], ['weekday', 'Monday to Friday'], ['week', 'Every week'], ['hour', 'Every hour']];
const dayName = (n) => new Date(2024, 0, 7 + n).toLocaleDateString(document.documentElement.lang || 'en', { weekday: 'long' });
export const repeatLine = (r) => `${t(EVERY.find(([k]) => k === r.every)[1])}${r.every === 'week' ? ` (${dayName(r.day)})` : ''}${r.every === 'hour' ? '' : `, ${r.at}`}`;

export function RepeatDialog({ task: id, text = '', old }) {
  const [every, setEvery] = useState(old?.every ?? 'day');
  const tools = [...new Set([...chatsOf(id).map((c) => c.tool), ...(app.agents ?? []).filter((a) => !a.needs).map((a) => a.id)])];
  const save = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    try { await native.setRepeat({ id: old?.id, task: id, tool: v.tool, text: v.text, every, at: v.at || '09:00', day: Number(v.day ?? 1) }); app.repeats = await native.repeats(); closeDialog(); toast(t('It will run by itself while AIteam is open.')); } catch (err) { toast(err.message); }
  };
  return html`<h2>Repeat this regularly</h2><p>The agent does it in this conversation, so it remembers the last time.</p><form onSubmit=${save}>
    <${Field} label="What should be done?"><textarea name="text" rows="3" required maxlength="4000" autofocus placeholder="Look for new tenders and add them to the table.">${old?.text ?? text}</textarea><//>
    <div class="two"><${Field} label="How often"><select value=${every} onChange=${(e) => setEvery(e.target.value)}>${EVERY.map(([k, name]) => html`<option value=${k}>${t(name)}</option>`)}</select><//>
      ${every === 'week' && html`<${Field} label="Day"><select name="day">${[1, 2, 3, 4, 5, 6, 0].map((n) => html`<option value=${n} selected=${n === (old?.day ?? 1)}>${dayName(n)}</option>`)}</select><//>`}
      ${every !== 'hour' && html`<${Field} label="Time"><input type="time" name="at" required defaultValue=${old?.at ?? '09:00'} /><//>`}
      <${Field} label="Who"><select name="tool">${tools.map((x) => html`<option value=${x} selected=${x === old?.tool}>${agentName(x)}</option>`)}</select><//></div>
    <footer><button class="button primary" type="submit"><span>Save</span></button><${Button} onClick=${closeDialog}>Cancel<//>${old && html`<span class="push"><${Button} onClick=${async () => { await native.dropRepeat(old.id); app.repeats = await native.repeats(); closeDialog(); }}>Stop repeating<//></span>`}</footer></form>`;
}
