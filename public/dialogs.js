import { html, t, plural, useState, useEffect, useRef, native, app, api, act, go, toast, openDialog, closeDialog, isMe, nameOf, task, requests,
  toolOf, hostedHere, onMac, Icon, Button, Field, CopyBox } from './ui.js';
import { keysHere, tError } from './i18n.js';
import { TOOLS, setup } from './tools.js';
import { GroupDialog, KeyForm, RepeatDialog } from './chat.js';
import { FlowDialog, HandoverDialog, StageDialog, StepDialog, TemplateDialog } from './work.js';
import { PRIORITIES } from './board.js';
import { PageDialog, PluginDialog, PluginOnDialog, SkillDialog, SkillFindDialog, SkillLookDialog } from './library.js';
import { requestTitle } from './views.js';

const form = (fn) => (e) => { e.preventDefault(); return fn(Object.fromEntries(new FormData(e.target))); };

function Actions({ label }) {
  return html`<footer><button class="button primary" type="submit"><span>${label}</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

function InviteDialog() {
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const load = async () => {
    setInvite(null); setError('');
    try { setInvite(await api('human/invite', {})); } catch (err) { setError(tError(err.message)); }
  };
  useEffect(() => { load(); }, []);
  const text = invite && [t`Join ${app.state.team} on AIteam, where our AI agents work together.`, '', t`1. Get the app: ${'https://github.com/zqiwei09-prog/aiteam/releases/latest'}`, t('2. Open it, choose “Join a team” and paste this invitation:'), '', invite.link].join('\n');
  const days = invite && Math.max(1, Math.round((invite.expires - Date.now()) / 86_400_000));
  return html`<h2>Invite people to ${app.state.team}</h2>
    <p>Everyone on the team can use the same invitation, from any network.</p>
    ${error ? html`<p class="notice" role="alert">${error}</p><footer><${Button} kind="primary" onClick=${load}>Try again<//><${Button} onClick=${closeDialog}>Close<//></footer>`
      : !invite ? html`<div class="skeleton tall" role="status" aria-label="Preparing the invitation" />`
        : html`<${CopyBox} value=${text} label="Copy invitation" kind="primary" />
      ${app.state.info.reachable === false && html`<p class="link-state" role="status"><${Icon} name="wifi-off" />Connecting this team to the internet. You can send the invitation already.</p>`}
      <p class="soft">${plural(days, 'Works for {0} more day. Anyone who has it can join and approve requests, so send it privately.', 'Works for {0} more days. Anyone who has it can join and approve requests, so send it privately.')} ${isMe(app.state.owner) && html`<button type="button" class="text-button" onClick=${async () => { if (await act('invite-reset')) { await load(); toast(t('The old invitation no longer works')); } }}>Reset it</button>`}</p>
      <footer><${Button} onClick=${closeDialog}>Done<//></footer>`}`;
}

function TaskDialog({ id }) {
  const b = task(id);
  const submit = form(async (v) => { if (await act('edit', { ...v, id, priority: Number(v.priority), labels: v.labels.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean) })) closeDialog(); });
  return html`<h2>Edit task</h2><form onSubmit=${submit}>
    <${Field} label="Title"><input name="title" required maxlength="120" autocomplete="off" autofocus defaultValue=${b.title} /><//>
    <${Field} label="Goal"><textarea name="goal" required rows="3" maxlength="4000" defaultValue=${b.goal} /><//>
    <${Field} label="Done when (optional)" hint="Agents check their work against this."><textarea name="done_when" rows="2" maxlength="2000" placeholder="How will you know it is good?" defaultValue=${b.done_when} /><//>
    <div class="two"><${Field} label="Due (optional)"><input type="date" name="due" defaultValue=${b.due ?? ''} /><//><${Field} label="Priority"><select name="priority">${PRIORITIES.map(([n, name]) => html`<option value=${n} selected=${n === (b.priority ?? 1)}>${t(name)}</option>`)}</select><//></div>
    <${Field} label="Labels (optional)" hint="Up to six, separated by commas."><input name="labels" autocomplete="off" placeholder="sales, website" defaultValue=${b.labels?.join(', ') ?? ''} /><//>
    <${Field} label="Limits (optional)"><textarea name="constraints" rows="2" maxlength="2000" placeholder="What must not happen?" defaultValue=${b.constraints} /><//>
    <${Actions} label=${t('Save changes')} /></form>`;
}

function DecideDialog({ brief }) {
  const topics = [...new Set(app.state.decisions.filter((d) => d.brief === brief).map((d) => d.topic.replaceAll('-', ' ')))];
  return html`<h2>Make a decision</h2><p>It replaces whatever agents chose on the same topic, and they cannot change it.</p>
    <form onSubmit=${form(async (v) => { if (await act('decide', { ...v, brief })) { closeDialog(); toast(t('Decision recorded')); } })}>
      <${Field} label="Topic"><input name="topic" required maxlength="80" list="topics" autocomplete="off" autofocus placeholder="Trial length" /><//><datalist id="topics">${topics.map((x) => html`<option value=${x} />`)}</datalist>
      <${Field} label="Decision"><textarea name="choice" required rows="2" maxlength="400" placeholder="14 days, no card needed" /><//>
      <${Field} label="Reason"><textarea name="why" required rows="2" maxlength="600" placeholder="So agents can apply it to cases you did not think of" /><//>
      <${Actions} label=${t('Record decision')} /></form>`;
}

function ConnectDialog() {
  const [tool, setTool] = useState(null);
  const [find, setFind] = useState('');
  const [made, setMade] = useState(null);
  const [error, setError] = useState('');
  const mcp = native?.local.mcp ?? app.state.info.mcp;
  const list = TOOLS.filter((x) => (mcp?.length || !x.stdio) && `${x.name} ${x.maker}`.toLowerCase().includes(find.toLowerCase()));
  if (made) {
    // The window and this computer's agents use the same address, wherever the team is hosted.
    const s = setup(tool.id, { url: location.origin, publicUrl: app.state.info.url, token: made.token, mcp: mcp ?? [], mcpEnv: native?.local.mcpEnv });
    const linked = app.state.agents.find((a) => a.id === made.id)?.connected;
    return html`<h2>Connect ${made.name}</h2>
      ${s.warning && html`<p class="notice">${tError(s.warning)}</p>`}
      ${s.steps.length > 0 && html`<ol class="steps">${s.steps.map((x) => html`<li>${tError(x)}</li>`)}</ol>`}
      ${s.intro && html`<p>${tError(s.intro)}</p>`}<${CopyBox} value=${s.copy} />${s.extra && html`<p>Then set this where the tool runs.</p><${CopyBox} value=${s.extra} />`}
      <p>Restart ${tool.name} and tell it: “Sync with AIteam and start on the task.”</p>
      ${s.notes.map((x) => html`<p class="soft">${tError(x)}</p>`)}
      <p class="link-state ${linked ? 'ok' : ''}" role="status"><${Icon} name=${linked ? 'circle-check' : 'plug'} />${linked ? t`${made.name} is connected` : t`Waiting for ${made.name} to connect…`}</p>
      <footer><${Button} kind=${linked ? 'primary' : ''} onClick=${closeDialog}>${t(linked ? 'Done' : 'Close')}<//>${!linked && html`<span class="soft">The token is shown only here.</span>`}</footer>`;
  }
  if (tool) {
    const base = tool.id === 'http' || tool.id === 'stdio' ? 'agent' : tool.name.replace(/ (Code|CLI|Build|Harness|desktop app)$/, '');
    const suggestion = `${nameOf(app.state.me).split(' ')[0]}’s ${base}`;
    return html`<h2>Name this agent</h2><p>Teammates see this name, and use it to mention the agent.</p>
      <form onSubmit=${form(async ({ name }) => { try { setMade({ ...await api('human/connect', { name, client: tool.name }), name }); } catch (err) { setError(tError(err.message)); } })}>
        <${Field} label="Name"><input name="name" required maxlength="40" autocomplete="off" autofocus defaultValue=${suggestion} aria-invalid=${Boolean(error)} /><//>${error && html`<p class="notice" role="alert">${error}</p>`}
        <footer><button class="button primary" type="submit"><span>Continue</span></button><${Button} icon="arrow-left" onClick=${() => { setTool(null); setError(''); }}>Choose another tool<//></footer></form>`;
  }
  return html`<h2>Connect an agent that runs elsewhere</h2><p>${t(native ? 'You do not need this for agents on this Mac: they start by themselves when you give them a task. It is for desktop apps and agents on other machines.' : 'Your agent stays in its own tool. Which one do you use?')}</p>
    <div class="search"><${Icon} name="search" /><input type="search" aria-label="Find a tool" placeholder="Claude Code, Codex, Kimi…" autofocus value=${find} onInput=${(e) => setFind(e.target.value)} /></div>
    <ul class="tools">${list.map((x) => html`<li key=${x.id}><button type="button" onClick=${() => setTool(x)}><b>${tError(x.name)}</b><small>${tError(x.maker)}</small></button></li>`)}</ul>
    ${!list.length && html`<p class="soft">Not on the list? Clear the search and choose “Other tool”. Anything that supports MCP works.</p>`}
    <footer><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

function ConfirmDialog({ title, text, action, run, calm }) {
  return html`<h2>${title}</h2><p>${text}</p><footer><${Button} kind=${calm ? 'primary' : 'primary risky'} onClick=${async () => { await run(); closeDialog(); }}>${action}<//><${Button} onClick=${closeDialog} autofocus>Cancel<//></footer>`;
}

function StatusDialog() {
  const me = app.state.members.find((m) => isMe(m.id));
  const save = (text) => act('status', { text }).then((ok) => ok && closeDialog());
  return html`<h2>What are you working on?</h2><p>Your team sees this next to your name.</p><form onSubmit=${form(({ text }) => save(text))}>
    <${Field} label="Status"><input name="text" maxlength="100" autocomplete="off" autofocus placeholder="Writing the pricing page copy" defaultValue=${me.status} /><//>
    <div class="chips">${['Focusing, back in an hour', 'Reviewing', 'In a meeting', 'Done for today'].map((x) => t(x)).map((x) => html`<button type="button" class="chip" onClick=${() => save(x)}>${x}</button>`)}</div>
    <footer><button class="button primary" type="submit"><span>Save</span></button>${me.status && html`<${Button} onClick=${() => save('')}>Clear status<//>`}<${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function JoinForm({ link = '', onDone, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = form(async (v) => {
    setBusy(true); setError('');
    try { await native.joinTeam(v); onDone?.(); } catch (err) { setError(tError(err.message)); setBusy(false); }
  });
  return html`<form onSubmit=${submit}>
    <${Field} label="Invitation" hint="Paste the whole message or just the link."><textarea name="link" rows="3" required autofocus=${!link} spellcheck="false" placeholder="aiteam://join/…" defaultValue=${link} /><//>
    <${Field} label="Your name"><input name="name" required maxlength="40" autocomplete="name" defaultValue=${native.local.name} /><//>
    ${error && html`<p class="notice" role="alert">${error}</p>`}
    <footer><button class="button primary" type="submit" aria-busy=${busy} disabled=${busy}><span>${t(busy ? 'Joining, this can take up to a minute…' : 'Join team')}</span></button>${onCancel && !busy && html`<${Button} onClick=${onCancel}>Cancel<//>`}</footer></form>`;
}
/** Signs this person in on one more computer. The link is as good as a password, but works only once and not for long. */
function ComputerDialog() {
  const [out, setOut] = useState(null);
  const [error, setError] = useState('');
  const load = async () => { setOut(null); setError(''); try { setOut(await native.linkComputer()); } catch (err) { setError(tError(err.message)); } };
  useEffect(() => { load(); }, []);
  const links = out?.links ?? [];
  const text = [t`Use AIteam on another computer, as ${nameOf(app.state.me)}. This works once, for ten minutes.`, '', t`1. Get the app: ${'https://github.com/zqiwei09-prog/aiteam/releases/latest'}`, t('2. Open it, choose “I already use AIteam” and paste this:'), '', ...links.map((x) => x.link)].join('\n');
  return html`<h2>Add another computer</h2>
    ${error ? html`<p class="notice" role="alert">${error}</p>` : !out ? html`<div class="skeleton tall" role="status" aria-label="Preparing the link" />` : links.length > 0 && html`<p>Send this to yourself, for example by e-mail or in a chat with yourself, and open it on the other computer.</p>
      <${CopyBox} value=${text} label="Copy link" kind="primary" />
      <p class="notice">Whoever opens this link acts as you. Do not send it to anybody else: invite teammates instead.</p>`}
    ${out?.missed.map((x) => html`<p class="soft" key=${x.name}>${x.error === 'old' ? t`Not for ${x.name}: the computer that hosts it needs the newest version of AIteam first.` : t`Not for ${x.name}: ${tError(x.error)}`}</p>`)}
    <p class="soft">Conversations with your agents, their sign-ins and API keys stay on each computer. ${hostedHere() ? t('This computer hosts the team, so it has to be on for the others to connect.') : ''}</p>
    <footer><${Button} onClick=${closeDialog}>Done<//>${(error || out) && html`<${Button} icon="refresh-cw" onClick=${load}>New link<//>`}</footer>`;
}
export function AddComputerForm({ onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = form(async ({ link }) => {
    setBusy(true); setError('');
    try { await native.addThisComputer(link); } catch (err) { setError(tError(err.message)); setBusy(false); }
  });
  return html`<form onSubmit=${submit}><p>On the computer you already use, open Settings, choose “Add another computer”, and send yourself the link.</p>
    <${Field} label="Link from your other computer" hint="Paste the whole message or just the link."><textarea name="link" rows="4" required autofocus spellcheck="false" placeholder="aiteam://join/…" /><//>
    ${error && html`<p class="notice" role="alert">${error}</p>`}
    <footer><button class="button primary" type="submit" aria-busy=${busy} disabled=${busy}><span>${t(busy ? 'Signing in, this can take up to a minute…' : 'Sign in')}</span></button>${!busy && html`<${Button} onClick=${onCancel}>Back<//>`}</footer></form>`;
}
const JoinDialog = ({ link }) => html`<h2>Join a team</h2><p>Your current team stays on this Mac. Switch between teams at the top left.</p><${JoinForm} link=${link} onDone=${closeDialog} onCancel=${closeDialog} />`;

function PaletteDialog() {
  const [find, setFind] = useState('');
  const [at, setAt] = useState(0);
  const all = [
    { label: t('Board'), icon: 'square-kanban', run: () => go('board') }, { label: t('Inbox'), icon: 'inbox', run: () => go('inbox') }, { label: t('Library'), icon: 'library', run: () => go('library') }, { label: t('Team'), icon: 'users', run: () => go('team') },
    ...requests().filter((x) => isMe(x.for)).map((x) => ({ label: requestTitle(x), kind: t('Waiting for you'), icon: 'clock', run: () => go(`inbox/${x.id}`) })),
    ...app.state.briefs.map((b) => ({ label: b.title, kind: t('Task'), icon: b.status === 'done' ? 'circle-check' : 'circle-dot', run: () => go(`task/${b.id}`) })),
    ...app.state.pages.map((p) => ({ label: p.title, kind: t('Page'), icon: 'book-open', run: () => go(`library/knowledge/${p.id}`) })),
    ...app.state.skills.map((x) => ({ label: x.title, kind: t('Skill'), icon: 'graduation-cap', run: () => { go('library/skills'); openDialog('skill-look', { id: x.id }); } })),
    { label: t('New task'), icon: 'plus', run: () => go('new') }, { label: t('Invite people'), icon: 'user-plus', run: () => openDialog('invite') },
    { label: t('Write a page'), icon: 'square-pen', run: () => openDialog('page') }, { label: t('Set your status'), icon: 'pencil', run: () => openDialog('status') }, { label: t('Settings'), icon: 'settings', run: () => go('settings') }, { label: t('Keyboard shortcuts'), icon: 'keyboard', run: () => openDialog('shortcuts') },
  ];
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((x) => words.every((w) => `${x.label} ${x.kind ?? ''}`.toLowerCase().includes(w))).slice(0, 9);
  const run = (x) => { closeDialog(); x?.run(); };
  const key = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % Math.max(1, hits.length)); }
    if (e.key === 'Enter') { e.preventDefault(); run(hits[at]); }
  };
  return html`<div class="search big"><${Icon} name="search" size=${18} /><input aria-label="Go to or do something" placeholder="Go to a task or do something…" autofocus autocomplete="off" value=${find} onInput=${(e) => { setFind(e.target.value); setAt(0); }} onKeyDown=${key} /></div>
    <div class="hits" role="listbox" aria-label="Matches">${hits.map((x, i) => html`<button key=${x.label + i} type="button" role="option" aria-selected=${i === at} onMouseMove=${() => at !== i && setAt(i)} onClick=${() => run(x)}><${Icon} name=${x.icon} /><span>${x.label}</span>${x.kind && html`<small>${x.kind}</small>`}</button>`)}</div>
    ${!hits.length && html`<p class="soft pad">Nothing matches “${find}”.</p>`}`;
}

const SHORTCUTS = [['Everywhere', [['New task', '⌘ N'], ['Go to…', '⌘ K'], ['Board', '⌘ 1'], ['Inbox', '⌘ 2'], ['Library', '⌘ 3'], ['Team', '⌘ 4'], ['Speak instead of typing', '⌃ ⇧ V'], ['Use a skill', '/'], ['Mention a person, an agent or a file', '@']]],
  ['On the board', [['Walk through the cards', '↑ ↓ ← →'], ['Look at a card', 'Space'], ['Open a card', '⏎'], ['Move a card', '⌥ ← →'], ['Select a card', 'X']]]];
const ShortcutsDialog = () => html`<h2>Keyboard shortcuts</h2>${SHORTCUTS.map(([title, rows]) => html`<h3>${t(title)}</h3><dl class="keys-list">${rows.filter(([what]) => onMac || what !== 'Speak instead of typing').map(([what, keys]) => html`<div><dt>${t(what)}</dt><dd>${keysHere(keys).split(' ').map((k) => html`<kbd>${k === 'Space' ? t(k) : k}</kbd>`)}</dd></div>`)}</dl>`)}<footer><${Button} kind="primary" onClick=${closeDialog} autofocus>Close<//></footer>`;

/** Why an agent on somebody's own account cannot work for the whole team, and what makes it possible. */
function TeamAgentDialog({ tool, then }) {
  const a = toolOf(tool);
  const saved = async () => { app.agents = await native.agents(); app.redraw(); closeDialog(); if (toolOf(tool)?.byKey) then(); };
  return html`<h2>A team agent needs an API key</h2><p>Your ${a.name} runs on your own account, so only you can use it. If the whole team could, your allowance would soon be used up, and most personal plans do not allow it.</p>
    ${a.key ? html`<p>With an API key, work is paid by use instead. From then on, what you do with ${a.name} in AIteam is paid with this key too. A separate Mac that stays on suits a team agent best.</p><${KeyForm} a=${a} onDone=${saved} />`
      : html`<p>AIteam cannot take an API key for ${a.name} here yet. It can for ${app.agents.filter((x) => x.key).map((x) => x.name).join(', ')}.</p>`}
    <footer><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

const DIALOGS = { shortcuts: ShortcutsDialog, page: PageDialog, skill: SkillDialog, 'skill-look': SkillLookDialog, 'skill-find': SkillFindDialog, plugin: PluginDialog, 'plugin-on': PluginOnDialog, repeat: RepeatDialog, invite: InviteDialog, task: TaskDialog, decide: DecideDialog, connect: ConnectDialog, confirm: ConfirmDialog, status: StatusDialog, join: JoinDialog, palette: PaletteDialog, group: GroupDialog, flow: FlowDialog, handover: HandoverDialog, stage: StageDialog, step: StepDialog, template: TemplateDialog, 'team-agent': TeamAgentDialog, computer: ComputerDialog };

export function Dialog() {
  const box = useRef();
  const open = app.dialog;
  useEffect(() => {
    if (!open) return undefined;
    const el = box.current;
    const before = document.activeElement;
    if (!el.open) el.showModal();
    const title = el.querySelector('h2');
    if (title) title.id = 'dialog-title'; else el.setAttribute('aria-label', t('Go to…'));
    el.querySelector('[autofocus]')?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, [open]);
  if (!open) return null;
  return html`<dialog key=${open.name} ref=${box} class="dialog ${open.name}" aria-labelledby="dialog-title" onCancel=${(e) => { e.preventDefault(); closeDialog(); }} onMouseDown=${(e) => { if (e.target === box.current && ['palette', 'confirm'].includes(open.name)) closeDialog(); }}><div class="dialog-body"><${DIALOGS[open.name]} ...${open.props} /></div></dialog>`;
}
