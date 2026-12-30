// The heart of the app: say what you need, and talk with agents and teammates about it.
import { html, useState, useEffect, useRef, native, app, act, go, toast, openDialog, closeDialog, isAgent, isMe, nameOf, fullName, You, agent, task, worker, startable, chatsOf, toolOf, outputsOf, ago,
  Icon, Avatar, Button, IconButton, Field, Menu, MenuItem } from './ui.js';
import { Markdown } from './markdown.js';
import { Chip, fileIcon, look } from './work.js';

const remembered = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`aiteam-${key}`)) ?? fallback; } catch { return fallback; } };
const remember = (key, value) => localStorage.setItem(`aiteam-${key}`, JSON.stringify(value));
/** Who did the last task. There is always somebody, unless the person chose the team on purpose for this one task. */
const lastWho = () => { const who = remembered('who', null); return who?.group || who?.tools?.length ? who : { tools: ['claude'], group: null }; };
const drafts = new Map(); // what was typed stays while the person looks at something else

/** A short name for a task, taken from the first words of what the person wrote. */
export function titleFrom(text) {
  const first = text.trim().split(/\n|(?<=[。！？!?])|(?<=\.)\s/)[0].trim().replace(/[。.!！?？,，:：;；]+$/, '');
  if (first.length <= 60) return first || 'New task';
  const cut = first.slice(0, 58);
  return `${/\s/.test(cut) ? cut.replace(/\s+\S*$/, '') : cut}…`;
}

/** What a planning agent is asked to do before any work starts. */
const PLAN = 'Before doing any of this yourself, plan it with the team. Use the aiteam "team" tool to see which agents and people there are, then the "plan" tool to divide the work into 2 to 6 steps. Give each step one owner who fits it, clear instructions, and only the earlier steps it really needs, so independent steps run side by side. End with a step of the kind "check", by a different agent if there is one. Then tell the person in two or three sentences how you divided it, and stop. The work itself: ';
/** Words for the box of a conversation, for when the person gets there. */
export const draft = (id, text) => { drafts.set(id, { text, files: [] }); };
const isRemote = (id) => String(id).includes('/');
/** Your own agents are known by their tool, wherever they were picked. */
const local = (id) => (isRemote(id) && isMe(id.split('/')[0]) ? id.split('/')[1] : id);

// ---- choosing agents -------------------------------------------------------

/** Who does the work: any number of agents, or a saved group. `value` is { tools, group }. */
function Who({ value, onChange }) {
  const [more, setMore] = useState(false);
  useEffect(() => { app.pickGroup = (id) => onChange({ group: id, tools: [] }); return () => { app.pickGroup = null; }; });
  if (native && !app.agents) return html`<span class="soft">Looking for agents…</span>`;
  const known = app.agents ?? [];
  const theirs = startable().filter((w) => !isMe(w.member));
  const first = known.filter((a) => a.needs !== 'install' || value.tools.includes(a.id) || a.id === 'claude');
  const shown = more ? known : first;
  const nobody = !value.group && !value.tools.length;
  // Clicking the only one chosen keeps it: people click a name to choose it, not to be left with nobody.
  const toggle = (id) => { const rest = value.tools.filter((x) => x !== id); onChange({ group: null, tools: value.group ? [id] : rest.length === value.tools.length ? [...rest, id] : rest.length ? rest : [id] }); };
  return html`<div class="who-picks" role="group" aria-label="Who does it">
    ${app.groups.map((g) => html`<button type="button" class="pick" key=${g.id} aria-pressed=${value.group === g.id} title=${g.members.map((m) => `${toolOf(m.tool)?.name}: ${m.role}`).join('\n')} onClick=${() => onChange(value.group === g.id ? { group: null, tools: ['claude'] } : { group: g.id, tools: [] })}><${Icon} name="users" size=${14} />${g.name}</button>`)}
    ${shown.map((a) => html`<button type="button" class="pick" key=${a.id} aria-pressed=${!value.group && value.tools.includes(a.id)} title=${`${a.product}, ${a.maker}`} onClick=${() => toggle(a.id)}>${a.name}${a.needs && html`<small>set up</small>`}</button>`)}
    ${theirs.map((w) => html`<button type="button" class="pick" key=${w.id} aria-pressed=${!value.group && value.tools.includes(w.id)} title=${w.share === 'team' ? 'Starts right away' : `Starts when ${nameOf(w.member)} agrees`} onClick=${() => toggle(w.id)}>${w.name}${w.share !== 'team' && html`<small>asks first</small>`}</button>`)}
    ${app.state.members.length > 1 && html`<button type="button" class="pick" aria-pressed=${nobody} onClick=${() => onChange({ group: null, tools: [] })}>Just my team</button>`}
    ${known.length > first.length && html`<button type="button" class="pick quiet" onClick=${() => setMore(!more)}>${more ? 'Fewer' : `${known.length - first.length} more`}</button>`}
    ${native && html`<button type="button" class="pick quiet" onClick=${() => openDialog('group')}><${Icon} name="plus" size=${13} />Group</button>`}</div>`;
}

const members = (who) => (who.group ? app.groups.find((g) => g.id === who.group)?.members ?? [] : who.tools.map((tool) => ({ tool })));

export function GroupDialog({ id }) {
  const old = app.groups.find((g) => g.id === id);
  const [name, setName] = useState(old?.name ?? 'Write and check');
  const [relay, setRelay] = useState(old?.relay ?? true);
  const [list, setList] = useState(old?.members ?? [{ tool: 'claude', role: 'Write the first complete version.' }, { tool: 'codex', role: 'Check facts, numbers and wording. List what should change and why.' }]);
  const change = (n, part) => setList(list.map((m, i) => (i === n ? { ...m, ...part } : m)));
  const save = async (e) => {
    e.preventDefault();
    const made = id ?? crypto.randomUUID();
    app.groups = await native.groups([...app.groups.filter((g) => g.id !== id), { id: made, name, relay, members: list }]);
    closeDialog();
    app.pickGroup?.(made);
    toast('Group saved');
  };
  const remove = async () => { app.groups = await native.groups(app.groups.filter((g) => g.id !== id)); closeDialog(); };
  return html`<h2>${old ? 'Edit group' : 'New group'}</h2><p>A group is a set of agents that work on a task together, each with its own part.</p><form onSubmit=${save}>
    <${Field} label="Name"><input name="name" required maxlength="40" autocomplete="off" value=${name} onInput=${(e) => setName(e.target.value)} /><//>
    <ol class="group-members">${list.map((m, n) => html`<li key=${n}><select aria-label="Agent ${n + 1}" value=${m.tool} onChange=${(e) => change(n, { tool: e.target.value })}>${app.agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select>
      <textarea rows="1" aria-label="Its part" placeholder="What is its part?" maxlength="500" value=${m.role} onInput=${(e) => change(n, { role: e.target.value })} />${list.length > 2 ? html`<${IconButton} icon="x" label="Remove" onClick=${() => setList(list.filter((_, i) => i !== n))} />` : html`<span />`}</li>`)}</ol>
    ${list.length < 6 && html`<${Button} icon="plus" kind="small" onClick=${() => setList([...list, { tool: 'claude', role: '' }])}>Add an agent<//>`}
    <fieldset class="choice-list"><legend>How they work</legend>
      <label class="check"><input type="radio" name="how" checked=${relay} onChange=${() => setRelay(true)} /><span>One after another<small>Each one continues where the last stopped. At the end, the first one puts it all together.</small></span></label>
      <label class="check"><input type="radio" name="how" checked=${!relay} onChange=${() => setRelay(false)} /><span>At the same time<small>They split the work between them. Faster, and uses more of your plans.</small></span></label></fieldset>
    <footer><button class="button primary" type="submit"><span>Save group</span></button><${Button} onClick=${closeDialog}>Cancel<//>${old && html`<span class="push"><${Button} onClick=${remove}>Delete<//></span>`}</footer></form>`;
}

// ---- writing ---------------------------------------------------------------

/** One place to write, with files, for new tasks and running ones. */
function Composer({ id, big, placeholder, onSend, children, people = [], label }) {
  const [text, setText] = useState(drafts.get(id)?.text ?? '');
  const [files, setFiles] = useState(drafts.get(id)?.files ?? []);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);
  const box = useRef();
  useEffect(() => { drafts.set(id, { text, files }); }, [id, text, files]);
  useEffect(() => { if (matchMedia('(pointer: fine)').matches) box.current?.focus(); }, [id]);
  useEffect(() => { app.write = (words) => { setText(words); box.current?.focus(); }; }, []);
  const add = async (list) => { const more = await list; if (more?.length) setFiles((now) => [...now, ...more]); };
  const typed = /(?:^|\s)@([^@\n]{0,30})$/.exec(text)?.[1].toLowerCase();
  const names = typed === undefined ? [] : people.filter((x) => x.name.toLowerCase().includes(typed)).slice(0, 6);
  const mention = (x) => { setText(text.replace(/@[^@\n]{0,30}$/, `@${x.name} `)); setPick(0); box.current.focus(); };
  const send = async () => {
    if ((!text.trim() && !files.length) || busy) return;
    setBusy(true);
    try { if (await onSend(text.trim(), files) !== false) { setText(''); setFiles([]); drafts.delete(id); } } finally { setBusy(false); box.current?.focus(); }
  };
  const key = (e) => {
    if (e.isComposing || e.keyCode === 229) return undefined; // choosing Chinese or Japanese characters
    if (names.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key)) {
      e.preventDefault();
      if (e.key.startsWith('Arrow')) return setPick((pick + (e.key === 'ArrowDown' ? 1 : names.length - 1)) % names.length);
      return mention(names[pick] ?? names[0]);
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    return undefined;
  };
  const drop = (e) => { e.preventDefault(); setOver(false); if (native && e.dataTransfer.files.length) add(native.receive([...e.dataTransfer.files])); };
  const paste = (e) => { if (native && e.clipboardData.files.length) { e.preventDefault(); add(native.receive([...e.clipboardData.files])); } };
  return html`<div class="writer ${big ? 'big' : ''} ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}>
    ${names.length > 0 && html`<div class="mention-list" role="listbox" aria-label="People and agents">${names.map((x, i) => html`<button type="button" role="option" aria-selected=${i === pick} key=${x.id} onClick=${() => mention(x)}><${Avatar} id=${x.id} size=${22} />${x.name}</button>`)}</div>`}
    ${files.length > 0 && html`<ul class="attached">${files.map((f) => html`<li key=${f.id}><${Icon} name="file-text" size=${14} /><span>${f.name}</span><button type="button" aria-label="Remove ${f.name}" onClick=${() => setFiles(files.filter((x) => x !== f))}><${Icon} name="x" size=${13} /></button></li>`)}</ul>`}
    <textarea ref=${box} name="message" rows=${big ? 3 : 1} maxlength="4000" aria-label=${label} placeholder=${placeholder} value=${text} onInput=${(e) => { setText(e.target.value); setPick(0); }} onKeyDown=${key} onPaste=${paste} />
    <div class="writer-bar">${native && html`<${IconButton} icon="paperclip" label="Add files" onClick=${() => add(native.pickFiles())} />`}${children}
      <button type="button" class="send" aria-label="Send" title="Send" disabled=${(!text.trim() && !files.length) || busy} onClick=${send}><${Icon} name="arrow-up" size=${18} /></button></div></div>`;
}

// ---- starting something new ------------------------------------------------

const IDEAS = [['presentation', 'Turn my material into a sales deck', 'Make a sales presentation of about 10 slides from the material I attached. Audience: '], ['globe', 'Research something and compare', 'Research and compare the options for … and summarize them in one table with a recommendation.'], ['file-text', 'Check and improve a document', 'Read the attached document. Point out mistakes, gaps and unclear parts, then make an improved version.']];

export function NewView() {
  const [who, setWho] = useState(() => { const next = app.pickNext; app.pickNext = null; return next ? { tools: [local(next)], group: null } : lastWho(); });
  const [folder, setFolder] = useState(null);
  const [to, setTo] = useState(null); // someone else's task
  const [due, setDue] = useState('');
  const [plan, setPlan] = useState(null); // null, 'ask' or 'free'
  const choose = (next) => { setWho(next); if (next.group || next.tools.length) remember('who', next); };
  const valid = who.group && !app.groups.some((g) => g.id === who.group) ? { tools: ['claude'], group: null } : who;
  const team = members(valid);
  const start = async (text, files) => {
    const title = titleFrom(text || files[0].name);
    const goal = text || `See the attached files: ${files.map((f) => f.name).join(', ')}`;
    const out = await act('brief', { title, goal, due, autonomy: plan ?? 'ask', ...(to && { lead: to }) });
    if (!out) return false;
    const ids = files.map((f) => f.id);
    if (native) {
      if (folder) await native.usePicked(out.id);
      if (to && ids.length) await native.addFiles({ task: out.id, title, files: ids }).catch((err) => toast(err.message));
    }
    if (to) toast(`Sent to ${nameOf(to)}`);
    else if (team.length) begin({ task: out.id, title, text: text || 'Please look at the files I added and tell me what you can do with them.', files, plan: Boolean(plan), team: plan ? team.slice(0, 1) : team, relay: !plan && app.groups.find((g) => g.id === valid.group)?.relay });
    else if (native && ids.length) await native.addFiles({ task: out.id, title, files: ids }).catch((err) => toast(err.message));
    go(`task/${out.id}`);
    return true;
  };
  const people = app.state.members.filter((m) => !isMe(m.id));
  const first = team[0] && (toolOf(team[0].tool)?.name ?? nameOf(team[0].tool));
  return html`<div class="scroll new"><h1>What do you need done?</h1>
    <${Composer} id="new" big label="Describe what you need" placeholder="Say it in your own words. Drop files here if they help." onSend=${start}>${native && html`<${Menu} up label=${`${folder ?? 'New folder'}: where the files go`} trigger=${html`<${Icon} name="folder" size=${15} /><span>${folder ?? 'New folder'}</span>`}>
        <${MenuItem} icon="folder" checked=${!folder} hint="Recommended" onClick=${() => { native.forgetPicked(); setFolder(null); }}>A new folder for this task<//><${MenuItem} icon="folder-open" onClick=${async () => { const f = await native.pickFolder(); if (f) setFolder(f); }}>A folder I already have…<//><//>`}<//>
    ${people.length > 0 && html`<div class="who-row-new"><span>Whose task</span><div class="who-picks" role="group" aria-label="Whose task it is">${[{ id: null, name: 'Mine' }, ...people].map((m) => html`<button type="button" class="pick" key=${m.id} aria-pressed=${to === m.id} onClick=${() => setTo(m.id)}>${m.id && html`<${Avatar} id=${m.id} size=${18} />`}${m.name}</button>`)}</div><label class="due">Due <input type="date" class="date" aria-label="Due date (optional)" value=${due} min=${new Date().toLocaleDateString('sv')} onInput=${(e) => setDue(e.target.value)} /></label></div>`}
    ${to ? html`<p class="soft new-hint">${nameOf(to)} gets it in the inbox and accepts it, then works on it with their own agents.</p>`
      : (native || startable().length > 0) && html`<div class="who-row-new"><span>Who does it</span><${Who} value=${valid} onChange=${choose} /></div>`}
    ${!to && team.length > 0 && html`<div class="who-row-new"><span>How</span><div class="who-picks" role="group" aria-label="How they work">
      ${[[null, 'Start right away', ''], ['ask', 'Plan first, I approve', `${first} divides the work between agents and people. Nothing starts before you agree.`], ['free', 'Let agents organise themselves', `${first} plans, and the steps start by themselves. Agents still ask before anything risky, and stop after 20 automatic starts.`]].map(([v, label, title]) => html`<button type="button" class="pick" key=${label} title=${title} aria-pressed=${plan === v} onClick=${() => setPlan(v)}>${label}</button>`)}</div></div>`}
    ${plan && !to && team.length > 0 && html`<p class="soft new-hint">${plan === 'ask' ? `${first} divides the work between the team’s agents and people. You see the plan and start it.` : `${first} plans, and the agents start each other. They still ask before anything risky, and stop after 20 automatic starts until you allow more.`}</p>`}
    ${native && !to && [...new Set(team.map((m) => m.tool))].filter((id) => toolOf(id)?.needs).map((id) => html`<${SetUp} key=${id} tool=${id} />`)}
    <ul class="ideas">${IDEAS.map(([icon, title, words]) => html`<li><button type="button" onClick=${() => app.write(words)}><${Icon} name=${icon} size=${18} />${title}</button></li>`)}</ul>
    ${!to && !team.length && html`<p class="soft">Without an agent, this becomes a task for you and your team.</p>`}</div>`;
}

/** Puts agents on a task and gives them the first message. Problems show up in the conversation. */
async function begin({ task: id, title, text, files, team, relay, plan }) {
  const shown = text;
  if (plan) text = PLAN + text;
  try {
    const here = team.filter((m) => !isRemote(local(m.tool))).map((m) => ({ ...m, tool: local(m.tool) }));
    if (!here.length && files.length) await native.addFiles({ task: id, title, files: files.map((f) => f.id) });
    for (const m of team.filter((x) => isRemote(local(x.tool)))) await act('request', { brief: id, worker: m.tool, text });
    if (!here.length) return;
    const made = await native.startWork({ task: id, title, owner: nameOf(app.state.me), members: here, text, shown, files: files.map((f) => f.id), relay });
    const theirs = app.chats.filter((c) => made.includes(c.id)).map((c) => c.agent);
    act('edit', { id, agents: [...new Set([...(task(id)?.agents ?? []), ...theirs])] });
  } catch (err) { toast(err.message); }
}

/** Asks this person's agent to divide a task that is already there. */
export function planTask(b) {
  const tool = lastWho().tools.map(local).find((id) => !isRemote(id)) ?? app.agents?.find((a) => !a.needs)?.id ?? 'claude';
  begin({ task: b.id, title: b.title, text: b.goal, files: [], team: [{ tool }], plan: true });
  go(`task/${b.id}`);
}

// ---- setting an agent up ---------------------------------------------------

/** Installs and signs in with one click. The person only ever sees the vendor's own sign-in page. */
export function SetUp({ tool, compact }) {
  const a = toolOf(tool);
  const job = app.jobs[tool];
  const [code, setCode] = useState('');
  const [details, setDetails] = useState(false);
  if (!a) return null;
  const running = job?.state === 'running';
  const start = () => { app.wanted = tool; return a.needs === 'install' ? native.installAgent(tool) : native.signInAgent(tool); };
  const stop = () => { app.wanted = null; native.cancelSetup(tool); delete app.jobs[tool]; app.redraw(); };
  if (!running) {
    return html`<div class="setup">${!compact && html`<p><b>${a.needs === 'install' ? `${a.name} is not on this Mac yet.` : `Sign in to ${a.name} to continue.`}</b> ${a.needs === 'install' ? `AIteam can add ${a.maker}’s ${a.product} for you, then you sign in with your own account.` : (a.hands ? `${a.name} asks here how you want to connect.` : `You use your own ${a.maker} account. The page opens in your browser, and AIteam never sees your password.`)}</p>`}
      ${job?.state === 'failed' && html`<p class="notice" role="alert">That did not work: ${job.message}</p>`}
      <${Button} kind=${compact ? 'small' : 'primary'} onClick=${start}>${job?.state === 'failed' ? 'Try again' : a.needs === 'install' ? `Set up ${a.name}` : 'Sign in'}<//></div>`;
  }
  return html`<div class="setup" role="status"><p class="busy"><i class="spin" /><b>${job.kind === 'install' ? `Adding ${a.name} to this Mac…` : `Waiting for you to sign in to ${a.name}…`}</b></p>
    ${job.kind === 'install' ? html`<p class="soft">This usually takes about a minute.</p>` : job.hands ? html`<p>Finish it here. ${a.name} asks how you want to connect.</p>` : html`<p>Your browser shows the sign-in page. Come back here when it says you are done.</p>
      ${job.code && html`<p>Make sure the page shows this code: <strong class="code">${job.code}</strong></p>`}
      ${job.wantsCode && html`<form class="paste" onSubmit=${(e) => { e.preventDefault(); native.setupCode({ id: tool, code }); setCode(''); }}><input aria-label="Code from the page" placeholder="Only if the page gives you a code, paste it here" autocomplete="off" value=${code} onInput=${(e) => setCode(e.target.value)} />${code && html`<button class="button small" type="submit"><span>Continue</span></button>`}</form>`}`}
    ${(details || job.hands) && html`<${Terminal} id=${tool} />`}
    <div class="row">${job.link && html`<${Button} kind="small" onClick=${() => native.openLink(job.link)}>Open the page again<//>`}${job.kind === 'install' && html`<${Button} kind="small" onClick=${() => setDetails(!details)}>${details ? 'Hide details' : 'Show details'}<//>`}<${Button} kind="small" onClick=${stop}>Cancel<//></div></div>`;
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
  return html`<details class="steps-done"><summary>${live && now ? html`<i class="spin" /><span>${now.title}</span>` : html`<${Icon} name="check" size=${14} /><span>${list.length === 1 ? list[0].title : `${list.length} steps`}${failed > 0 && list.length > 1 ? `, ${failed} did not work` : ''}</span>`}</summary>
    <ol>${list.map((s) => html`<li key=${s.id} class=${s.status}><${Icon} name=${STEP_ICONS[s.kind] ?? 'circle-dot'} size=${14} /><div>${s.title}${s.status === 'failed' && html` <small>did not work</small>`}${s.detail && html`<details><summary>Details</summary><pre>${s.detail}</pre></details>`}</div></li>`)}</ol></details>`;
}

export function AskCard({ chat, item }) {
  const say = (answer) => native.answerAsk({ chat: chat.id, ask: item.id, answer });
  if (item.answer === 'gone') return html`<p class="answered"><${Icon} name="x" size=${14} />Not answered: ${item.title}</p>`;
  if (item.answer) return html`<p class="answered"><${Icon} name=${item.answer === 'no' ? 'x' : 'check'} size=${14} />${item.answer === 'no' ? 'You said no' : 'You allowed'}: ${item.title}</p>`;
  const what = { run: 'wants to run something on this Mac', edit: 'wants to change files', web: 'wants to use the internet', read: 'wants to read a file outside the task folder' }[item.kind] ?? 'needs your permission';
  return html`<div class="ask" role="group" aria-label="Permission"><p><b>${nameOf(chat.agent)}</b> ${what}</p><h3>${item.title}</h3>
    ${item.detail && html`<details><summary>Show exactly what</summary><pre>${item.detail}</pre></details>`}
    <footer><${Button} kind="primary" onClick=${() => say('yes')}>Allow<//>${item.always && html`<${Button} onClick=${() => say('always')}>Always allow this here<//>`}<${Button} onClick=${() => say('no')}>Don’t allow<//></footer></div>`;
}

const FileChip = ({ id, name }) => html`<button type="button" class="file-chip" title="Look at ${name}" onClick=${() => native.previewFile({ task: id, name }).catch((err) => toast(err.message))}><${Icon} name=${/\.(png|jpe?g|gif|webp|svg|heic)$/i.test(name) ? 'image' : /\.(pptx?|key)$/i.test(name) ? 'presentation' : /\.(xlsx?|csv|numbers)$/i.test(name) ? 'table-2' : 'file-text'} size=${16} /><span>${name.split('/').pop()}</span></button>`;

/** Marks names after "@". */
function words(n) {
  return n.mentions.reduce((parts, id) => parts.flatMap((p) => (typeof p !== 'string' ? [p] : p.split(new RegExp(`(@${fullName(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i')).map((x, i) => (i % 2 ? html`<mark class=${isMe(id) ? 'to-you' : ''}>${x}</mark>` : x)))), [n.text]);
}

/** Everything that happened on a task, in order: shared messages, and what agents on this Mac do. */
function entries(b, chats) {
  const mirrored = new Set(chats.flatMap((c) => c.items.map((i) => i.comment).filter(Boolean)));
  const out = [{ key: 'goal', at: b.at, by: b.by, text: b.goal, mentions: [] }];
  for (const n of app.state.comments) if (n.brief === b.id && !mirrored.has(n.id)) out.push({ key: n.id, comment: n, at: n.at, by: n.by, text: n.text, mentions: n.mentions });
  for (const c of chats) c.items.forEach((i, n) => { if (i.type !== 'turn' || i.files?.length || i.stopped) out.push({ key: `${c.id}-${i.id}`, at: i.at + app.skew, by: c.agent, chat: c, item: i, live: n === c.items.length - 1 }); });
  for (const h of app.state.handovers) if (h.brief === b.id) {
    out.push({ key: h.id, at: h.at, by: h.from, event: html`${h.first ? 'gave this task to' : 'handed this task to'} <b>${nameOf(h.to)}</b>${h.note && html`<br />“${h.note}”`}` });
    if (h.answeredAt) out.push({ key: `${h.id}a`, at: h.answeredAt, by: h.to, event: h.status === 'accepted' ? 'took it on' : 'did not take it on' });
  }
  for (const s of app.state.stages) if (s.brief === b.id) out.push({ key: s.id, at: s.at, by: s.by, event: html`finished <b>${s.title}</b>${!s.item && s.note && html`<br />${s.note}`}`, outputs: s.outputs });
  for (const e of app.state.feed) if ((e.type === 'gate.decided' || e.type === 'member.joined') && app.state.gates.find((g) => g.id === e.id)?.brief === b.id) out.push({ key: `e${e.seq}`, at: e.at, by: e.by, event: `${e.note === 'approved' ? 'approved' : 'declined'}: ${app.state.gates.find((g) => g.id === e.id).action}` });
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
  else if (item.type === 'problem') body = item.signIn ? (e.live && chat.state === 'signin' ? html`<${SetUp} tool=${chat.tool} />` : null) : html`<div class="setup"><p class="notice">${item.text}</p>${e.live && html`<${Button} kind="small" icon="rotate-ccw" onClick=${() => native.retryChat(chat.id)}>Try again<//>`}</div>`;
  else if (item.type === 'turn') body = html`${item.stopped && html`<p class="answered">Stopped</p>`}${item.files?.length > 0 && html`<div class="made">${item.files.map((f) => html`<${FileChip} key=${f} id=${b.id} name=${f} />`)}</div>`}`;
  if (!body) return null;
  return html`<li class="message ${same ? 'same' : ''} ${isMe(e.by) ? 'mine' : ''}">${same ? html`<span class="gap" />` : html`<${Avatar} id=${e.by} size=${30} presence=${false} />`}<div>${!same && html`<p class="by"><b>${You(e.by)}</b>${chat?.role && html`<small>${chat.role}</small>`}<time>${ago(e.at)}</time></p>`}${body}
    ${mineToPass && mineToPass.map((c) => html`<${Button} kind="small" onClick=${() => { native.say({ task: b.id, title: b.title, owner: nameOf(app.state.me), to: [c.id], text: `${nameOf(e.by)} writes: ${e.text}`, files: [] }); toast(`Passed on to ${nameOf(c.agent)}`); }}>Pass on to ${nameOf(c.agent)}<//>`)}</div></li>`;
}

export function Conversation({ b, Requests }) {
  const chats = chatsOf(b.id);
  const list = useRef();
  const stick = useRef(true);
  const [to, setTo] = useState(null);
  // Answering in a teammate's task must not start an agent of your own unless you choose one.
  const [who, setWho] = useState(isMe(b.lead) && !b.agents.some((id) => isMe(agent(id)?.owner)) ? lastWho() : { tools: [], group: null });
  // Teammates' agents that were asked something here, or were just added.
  const theirs = [...new Set([...(app.remotes[b.id] ?? []), ...app.state.jobs.filter((j) => j.brief === b.id && !j.item).map((j) => j.worker)])].filter((id) => worker(id)?.ready && !isMe(id.split('/')[0]));
  const all = entries(b, chats);
  const active = chats.filter((c) => ['starting', 'working'].includes(c.state));
  const tail = all.at(-1);
  useEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [all.length, tail?.item?.text?.length, tail?.item?.list?.length, active.length]);
  const all4 = [...chats.map((c) => c.id), ...theirs];
  const chosen = to === null ? (chats.length ? [...chats.map((c) => c.id), ...theirs.filter((id) => app.remotes[b.id]?.has(id))] : theirs) : to.filter((id) => all4.includes(id));
  const closed = b.status === 'done';
  const people = [...app.state.members, ...app.state.agents].filter((x) => !isMe(x.id));
  const away = app.state.runs.filter((r) => r.brief === b.id && r.status === 'running' && !chats.some((c) => c.agent === r.by));
  const asked = app.state.jobs.filter((j) => j.brief === b.id && j.needsOk && !isMe(j.to));

  const send = async (text, files) => {
    const names = files.map((f) => f.name);
    const shared = text || `Added ${names.join(', ')}`;
    if (!await act('comment', { brief: b.id, text: names.length && text ? `${text}\n\n${names.length === 1 ? 'File' : 'Files'}: ${names.join(', ')}` : shared })) return false;
    stick.current = true;
    if (app.state.info.demo) return true;
    const say = text || 'I added files to the Materials folder. Please take them into account.';
    // Naming an agent sends it to that one only.
    const named = chats.filter((c) => [nameOf(c.agent), fullName(c.agent)].some((n) => text.toLowerCase().includes(`@${n.toLowerCase()}`))).map((c) => c.id);
    const target = named.length ? named : chosen.filter((id) => !isRemote(id));
    const remote = named.length ? [] : chosen.filter(isRemote);
    if (remote.length) {
      if (files.length && !target.length) await native?.addFiles({ task: b.id, title: b.title, files: files.map((f) => f.id) }).catch((err) => toast(err.message));
      for (const id of remote) await act('request', { brief: b.id, worker: id, text: say });
    }
    if (target.length) await native.say({ task: b.id, title: b.title, owner: nameOf(app.state.me), to: target, text: say, files: files.map((f) => f.id) }).catch((err) => toast(err.message));
    else if (!remote.length && !chats.length && members(who).length) await begin({ task: b.id, title: b.title, text: `${b.goal.includes(b.title.replace(/…$/, '')) ? '' : `${b.title}\n`}${b.goal}\n\n${say}`, files, team: members(who), relay: app.groups.find((g) => g.id === who.group)?.relay });
    return true;
  };
  return html`<div class="conversation"><ul class="scroll thread" ref=${list} aria-live="polite" onScroll=${(e) => { stick.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 80; }}>
      ${all.map((e, n) => html`<${Entry} key=${e.key} e=${e} b=${b} before=${all[n - 1]} />`)}
      <${Requests} b=${b} />
      ${active.map((c) => html`<li class="status" key=${c.id}><i class="spin" /><span>${nameOf(c.agent)} ${c.state === 'starting' ? 'is getting ready' : 'is working'}…</span><${Button} kind="small" icon="square" onClick=${() => native.stopChat(c.id)}>Stop<//></li>`)}
      ${away.map((r) => html`<li class="status" key=${r.id}><i class="spin" /><span>${nameOf(r.by)}: ${r.live?.at(-1)?.title ?? 'working'}…</span></li>`)}
      ${asked.map((j) => html`<li class="status" key=${j.id}><${Icon} name="clock" size=${14} /><span>Waiting for ${nameOf(j.to)} to start ${nameOf(j.worker)}</span>${isMe(agent(j.by)?.owner ?? j.by) && html`<${Button} kind="small" onClick=${() => act('job-cancel', { id: j.id })}>Cancel<//>`}</li>`)}</ul>
    ${closed ? html`<p class="closed">This task is done. <button type="button" class="text-button" onClick=${() => act('finish', { id: b.id, done: false })}>Continue it</button></p>`
      : html`<div class="write-area"><${Composer} key=${b.id} id=${b.id} people=${people} label="Message" placeholder=${chats.length || chosen.length ? 'Reply, ask for changes, or add files…' : native && !app.state.info.demo && members(who).length ? 'Write a message to start…' : 'Write to your team…'} onSend=${send}>
          ${all4.length > 0 && html`<div class="who-picks" role="group" aria-label="Send to">${chats.map((c) => html`<button type="button" class="pick" key=${c.id} aria-pressed=${chosen.includes(c.id)} title=${chosen.includes(c.id) ? 'Gets your message' : 'Does not get your message'} onClick=${() => setTo(chosen.includes(c.id) ? chosen.filter((x) => x !== c.id) : [...chosen, c.id])}>${toolOf(c.tool)?.name ?? nameOf(c.agent)}</button>`)}${theirs.map((id) => html`<button type="button" class="pick" key=${id} aria-pressed=${chosen.includes(id)} onClick=${() => setTo(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])}>${nameOf(id)}</button>`)}</div>`}<//>
        ${!all4.length && (native || startable().length > 0) && !app.state.info.demo && html`<div class="who-row-new"><span>${members(who).length ? 'Who does it' : 'Ask an agent of yours'}</span><${Who} value=${who} onChange=${setWho} /></div>`}
        ${app.state.members.length > 1 && html`<p class="shared">Your team sees this conversation, the steps agents take, and the files they make.</p>`}</div>`}</div>`;
}

/** Adds an agent to a running conversation. */
export function AddAgent({ b }) {
  if (!native || app.state.info.demo || !app.agents) return null;
  const others = startable().filter((w) => !isMe(w.member));
  const add = (tool) => begin({ task: b.id, title: b.title, files: [], team: [{ tool }], text: `You are joining this task. The goal: ${b.goal}\n\nCatch up with sync and the files in the folder, then say in one or two sentences how you can help, and wait for an answer.` });
  return html`<${Menu} align="right" label="Add an agent" trigger=${html`<${Icon} name="user-plus" /><span>Add</span>`}>${app.agents.map((a) => html`<${MenuItem} key=${a.id} icon="bot" hint=${a.needs ? 'Set up' : ''} onClick=${() => add(a.id)}>${a.name}<//>`)}
    ${others.length > 0 && html`<hr />${others.map((w) => html`<${MenuItem} key=${w.id} icon="users" hint=${w.share === 'team' ? '' : 'Asks first'} onClick=${() => { (app.remotes[b.id] ??= new Set()).add(w.id); app.redraw(); }}>${w.name}<//>`)}`}<//>`;
}

// ---- files -----------------------------------------------------------------

/** What the team has for this task, with older versions one click away. */
export function Files({ b }) {
  const files = outputsOf(b.id);
  const older = (o) => { const out = []; for (let p = o.replaces; p; p = app.state.outputs.find((x) => x.id === p)?.replaces) { const x = app.state.outputs.find((y) => y.id === p); if (!x) break; out.push(x); } return out; };
  const row = (o) => html`<li key=${o.id}><button type="button" title="Look at ${o.name}" onClick=${() => look(o)}><${Icon} name=${fileIcon(o.name)} size=${16} /><span>${o.name}<small>${nameOf(o.by)}, ${ago(o.at)}${o.version > 1 ? `, version ${o.version}` : ''}</small></span></button>
    ${(o.version > 1 || native) && html`<${Menu} align="right" label="More for ${o.name}" trigger=${html`<${Icon} name="ellipsis" />`}>${native && html`<${MenuItem} icon="folder-open" onClick=${() => native.revealShared({ id: o.id, name: o.name }).catch((err) => toast(err.message))}>Show in Finder<//>`}${older(o).map((x) => html`<${MenuItem} key=${x.id} icon="history" onClick=${() => look(x)}>Version ${x.version}, ${ago(x.at)}<//>`)}<//>`}</li>`;
  const made = files.filter((o) => o.kind === 'result').reverse(), given = files.filter((o) => o.kind === 'material').reverse();
  return html`<section><h2>Files ${native && !app.state.info.demo && chatsOf(b.id).length > 0 && html`<span class="push"><${Button} kind="small" onClick=${() => native.showFolder(b.id)}>Open folder<//></span>`}</h2>
    ${made.length ? html`<ul class="files">${made.map(row)}</ul>` : html`<p class="soft">Results will appear here.</p>`}
    ${given.length > 0 && html`<h3>Material</h3><ul class="files">${given.map(row)}</ul>`}</section>`;
}
