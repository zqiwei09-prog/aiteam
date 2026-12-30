import { html, useState, useEffect, useRef, native, app, api, act, go, toast, openDialog, closeDialog, isMe, nameOf, task, requests, sessionsOf,
  Icon, Avatar, Button, Field, CopyBox, PersonMenu } from './ui.js';
import { TOOLS, setup } from './tools.js';
import { StartDialog } from './sessions.js';

const form = (fn) => (e) => { e.preventDefault(); return fn(Object.fromEntries(new FormData(e.target))); };

function Actions({ label }) {
  return html`<footer><button class="button primary" type="submit"><span>${label}</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

function InviteDialog() {
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const load = async () => {
    setInvite(null); setError('');
    try { setInvite(await api('human/invite', {})); } catch (err) { setError(err.message); }
  };
  useEffect(() => { load(); }, []);
  const text = invite && `Join ${app.state.team} on AIteam, where our AI agents work together.\n\n1. Get the Mac app: https://github.com/zqiwei09-prog/aiteam/releases/latest\n2. Open it, choose “Join a team” and paste this invitation:\n\n${invite.link}`;
  const days = invite && Math.max(1, Math.round((invite.expires - Date.now()) / 86_400_000));
  return html`<h2>Invite people to ${app.state.team}</h2>
    <p>Everyone on the team can use the same invitation, from any network.</p>
    ${error ? html`<p class="notice" role="alert">${error}</p><footer><${Button} kind="primary" onClick=${load}>Try again<//><${Button} onClick=${closeDialog}>Close<//></footer>`
      : !invite ? html`<div class="skeleton tall" role="status" aria-label="Preparing the invitation" />`
        : html`<${CopyBox} value=${text} label="Copy invitation" kind="primary" />
      ${app.state.info.reachable === false && html`<p class="link-state" role="status"><${Icon} name="wifi-off" />Connecting this team to the internet. You can send the invitation already.</p>`}
      <p class="soft">Works for ${days} more ${days === 1 ? 'day' : 'days'}. Anyone who has it can join and approve requests, so send it privately. ${isMe(app.state.owner) && html`<button type="button" class="text-button" onClick=${async () => { if (await act('invite-reset')) { await load(); toast('The old invitation no longer works'); } }}>Reset it</button>`}</p>
      <footer><${Button} onClick=${closeDialog}>Done<//></footer>`}`;
}

function TaskDialog({ id }) {
  const b = id && task(id);
  const [lead, setLead] = useState(b?.lead ?? app.state.me);
  const [agents, setAgents] = useState(b?.agents ?? []);
  const submit = form(async (v) => {
    const out = b ? await act('edit', { ...v, id, lead, agents }) : await act('brief', { ...v, lead, agents });
    if (!out) return;
    closeDialog();
    if (!b) go(`task/${out.id}`);
  });
  return html`<h2>${b ? 'Edit task' : 'New task'}</h2><form onSubmit=${submit}>
    <${Field} label="Title"><input name="title" required maxlength="120" autocomplete="off" autofocus placeholder="Launch the paid plan" value=${b?.title} /><//>
    <${Field} label="Goal"><textarea name="goal" required rows="2" maxlength="4000" placeholder="What should be true, and for whom?" value=${b?.goal} /><//>
    <${Field} label="Done when" hint="Agents hand over their work against this."><textarea name="done_when" required rows="2" maxlength="2000" placeholder="How will you check it?" value=${b?.done_when} /><//>
    <${Field} label="Limits (optional)"><textarea name="constraints" rows="2" maxlength="2000" placeholder="What must not happen?" value=${b?.constraints} /><//>
    <div class="row between"><${PersonMenu} value=${lead} label="Choose who leads" onPick=${setLead}><${Avatar} id=${lead} size=${22} /><span>${isMe(lead) ? 'You lead' : `${nameOf(lead)} leads`}</span><${Icon} name="chevron-down" size=${14} /><//>
      <div class="chips" role="group" aria-label="Agents on this task">${app.state.agents.map((a) => html`<button type="button" key=${a.id} class="chip" aria-pressed=${agents.includes(a.id)} onClick=${() => setAgents(agents.includes(a.id) ? agents.filter((x) => x !== a.id) : [...agents, a.id])}><${Avatar} id=${a.id} size=${18} presence=${false} />${a.name}</button>`)}</div></div>
    <${Actions} label=${b ? 'Save changes' : 'Create task'} /></form>`;
}

function DecideDialog({ brief }) {
  const topics = [...new Set(app.state.decisions.filter((d) => d.brief === brief).map((d) => d.topic.replaceAll('-', ' ')))];
  return html`<h2>Make a decision</h2><p>It replaces whatever agents chose on the same topic, and they cannot change it.</p>
    <form onSubmit=${form(async (v) => { if (await act('decide', { ...v, brief })) { closeDialog(); toast('Decision recorded'); } })}>
      <${Field} label="Topic"><input name="topic" required maxlength="80" list="topics" autocomplete="off" autofocus placeholder="Trial length" /><//><datalist id="topics">${topics.map((t) => html`<option value=${t} />`)}</datalist>
      <${Field} label="Decision"><textarea name="choice" required rows="2" maxlength="400" placeholder="14 days, no card needed" /><//>
      <${Field} label="Reason"><textarea name="why" required rows="2" maxlength="600" placeholder="So agents can apply it to cases you did not think of" /><//>
      <${Actions} label="Record decision" /></form>`;
}

function ConnectDialog() {
  const [tool, setTool] = useState(null);
  const [find, setFind] = useState('');
  const [made, setMade] = useState(null);
  const [error, setError] = useState('');
  const mcp = native?.local.mcp ?? app.state.info.mcp;
  const list = TOOLS.filter((t) => (mcp?.length || !t.stdio) && `${t.name} ${t.maker}`.toLowerCase().includes(find.toLowerCase()));
  if (made) {
    // The window and this computer's agents use the same address, wherever the team is hosted.
    const s = setup(tool.id, { url: location.origin, publicUrl: app.state.info.url, token: made.token, mcp: mcp ?? [], mcpEnv: native?.local.mcpEnv });
    const linked = app.state.agents.find((a) => a.id === made.id)?.connected;
    return html`<h2>Connect ${made.name}</h2>
      ${s.warning && html`<p class="notice">${s.warning}</p>`}
      ${s.steps.length > 0 && html`<ol class="steps">${s.steps.map((x) => html`<li>${x}</li>`)}</ol>`}
      ${s.intro && html`<p>${s.intro}</p>`}<${CopyBox} value=${s.copy} />${s.extra && html`<p>Then set this where the tool runs.</p><${CopyBox} value=${s.extra} />`}
      <p>Restart ${tool.name} and tell it: “Sync with AIteam and start on the task.”</p>
      ${s.notes.map((x) => html`<p class="soft">${x}</p>`)}
      <p class="link-state ${linked ? 'ok' : ''}" role="status"><${Icon} name=${linked ? 'circle-check' : 'plug'} />${linked ? `${made.name} is connected` : `Waiting for ${made.name} to connect…`}</p>
      <footer><${Button} kind=${linked ? 'primary' : ''} onClick=${closeDialog}>${linked ? 'Done' : 'Close'}<//>${!linked && html`<span class="soft">The token is shown only here.</span>`}</footer>`;
  }
  if (tool) {
    const base = tool.id === 'http' || tool.id === 'stdio' ? 'agent' : tool.name.replace(/ (Code|CLI|Build|Harness|desktop app)$/, '');
    const suggestion = `${nameOf(app.state.me).split(' ')[0]}’s ${base}`;
    return html`<h2>Name this agent</h2><p>Teammates see this name, and use it to mention the agent.</p>
      <form onSubmit=${form(async ({ name }) => { try { setMade({ ...await api('human/connect', { name, client: tool.name }), name }); } catch (err) { setError(err.message); } })}>
        <${Field} label="Name"><input name="name" required maxlength="40" autocomplete="off" autofocus value=${suggestion} aria-invalid=${Boolean(error)} /><//>${error && html`<p class="notice" role="alert">${error}</p>`}
        <footer><button class="button primary" type="submit"><span>Continue</span></button><${Button} icon="arrow-left" onClick=${() => { setTool(null); setError(''); }}>Choose another tool<//></footer></form>`;
  }
  return html`<h2>Connect an agent that runs elsewhere</h2><p>${native ? 'Agents on this Mac are easier: open a task and choose “Start an agent”. Use this for desktop apps and agents on other machines.' : 'Your agent stays in its own tool. Which one do you use?'}</p>
    <div class="search"><${Icon} name="search" /><input type="search" aria-label="Find a tool" placeholder="Claude Code, Codex, Kimi…" autofocus value=${find} onInput=${(e) => setFind(e.target.value)} /></div>
    <ul class="tools">${list.map((t) => html`<li key=${t.id}><button type="button" onClick=${() => setTool(t)}><b>${t.name}</b><small>${t.maker}</small></button></li>`)}</ul>
    ${!list.length && html`<p class="soft">Not on the list? Clear the search and choose “Other tool”. Anything that supports MCP works.</p>`}
    <footer><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

function ConfirmDialog({ title, text, action, run }) {
  return html`<h2>${title}</h2><p>${text}</p><footer><${Button} kind="primary risky" onClick=${async () => { await run(); closeDialog(); }}>${action}<//><${Button} onClick=${closeDialog} autofocus>Cancel<//></footer>`;
}

function StatusDialog() {
  const me = app.state.members.find((m) => isMe(m.id));
  const save = (text) => act('status', { text }).then((ok) => ok && closeDialog());
  return html`<h2>What are you working on?</h2><p>Your team sees this next to your name.</p><form onSubmit=${form(({ text }) => save(text))}>
    <${Field} label="Status"><input name="text" maxlength="100" autocomplete="off" autofocus placeholder="Writing the pricing page copy" value=${me.status} /><//>
    <div class="chips">${['Focusing, back in an hour', 'Reviewing', 'In a meeting', 'Done for today'].map((x) => html`<button type="button" class="chip" onClick=${() => save(x)}>${x}</button>`)}</div>
    <footer><button class="button primary" type="submit"><span>Save</span></button>${me.status && html`<${Button} onClick=${() => save('')}>Clear status<//>`}<${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function JoinForm({ link = '', onDone, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = form(async (v) => {
    setBusy(true); setError('');
    try { await native.joinTeam(v); onDone?.(); } catch (err) { setError(err.message); setBusy(false); }
  });
  return html`<form onSubmit=${submit}>
    <${Field} label="Invitation" hint="Paste the whole message or just the link."><textarea name="link" rows="3" required autofocus=${!link} spellcheck="false" placeholder="aiteam://join/…" value=${link} /><//>
    <${Field} label="Your name"><input name="name" required maxlength="40" autocomplete="name" value=${native.local.name} /><//>
    ${error && html`<p class="notice" role="alert">${error}</p>`}
    <footer><button class="button primary" type="submit" aria-busy=${busy} disabled=${busy}><span>${busy ? 'Joining, this can take up to a minute…' : 'Join team'}</span></button>${onCancel && !busy && html`<${Button} onClick=${onCancel}>Cancel<//>`}</footer></form>`;
}
const JoinDialog = ({ link }) => html`<h2>Join a team</h2><p>Your current team stays on this Mac. Switch between teams at the top left.</p><${JoinForm} link=${link} onDone=${closeDialog} onCancel=${closeDialog} />`;

function PaletteDialog() {
  const [find, setFind] = useState('');
  const [at, setAt] = useState(0);
  const all = [
    { label: 'Team', icon: 'users', run: () => go('team') }, { label: 'Inbox', icon: 'inbox', run: () => go('inbox') },
    ...requests().filter((x) => isMe(x.for)).map((x) => ({ label: x.action ?? x.text ?? x.summary ?? `Choose: ${x.topic}`, kind: 'Waiting for you', icon: 'clock', run: () => go(`inbox/${x.id}`) })),
    ...app.state.briefs.map((b) => ({ label: b.title, kind: 'Task', icon: b.status === 'done' ? 'circle-check' : 'circle-dot', run: () => go(`task/${b.id}`) })),
    ...sessionsOf().map((x) => ({ label: x.name, kind: `Agent on ${app.state.briefs.find((b) => b.id === x.task)?.title}`, icon: 'square-terminal', run: () => go(`task/${x.task}/${x.id}`) })),
    { label: 'New task', icon: 'plus', run: () => openDialog('task') }, { label: 'Invite people', icon: 'user-plus', run: () => openDialog('invite') },
    { label: 'Connect an agent', icon: 'plug', run: () => openDialog('connect') }, { label: 'Set your status', icon: 'pencil', run: () => openDialog('status') }, { label: 'Settings', icon: 'settings', run: () => go('settings') },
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
    <ul class="hits" role="listbox">${hits.map((x, i) => html`<li key=${x.label + i}><button type="button" role="option" aria-selected=${i === at} onMouseMove=${() => at !== i && setAt(i)} onClick=${() => run(x)}><${Icon} name=${x.icon} /><span>${x.label}</span>${x.kind && html`<small>${x.kind}</small>`}</button></li>`)}</ul>
    ${!hits.length && html`<p class="soft pad">Nothing matches “${find}”.</p>`}`;
}

const DIALOGS = { invite: InviteDialog, task: TaskDialog, decide: DecideDialog, connect: ConnectDialog, confirm: ConfirmDialog, status: StatusDialog, join: JoinDialog, palette: PaletteDialog, start: StartDialog };

export function Dialog() {
  const box = useRef();
  const open = app.dialog;
  useEffect(() => {
    if (!open) return undefined;
    const el = box.current;
    const before = document.activeElement;
    if (!el.open) el.showModal();
    el.querySelector('[autofocus]')?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, [open]);
  if (!open) return null;
  return html`<dialog key=${open.name} ref=${box} class="dialog ${open.name}" aria-label=${open.props.title ?? open.name} onCancel=${(e) => { e.preventDefault(); closeDialog(); }} onMouseDown=${(e) => { if (e.target === box.current && ['palette', 'confirm'].includes(open.name)) closeDialog(); }}><div class="dialog-body"><${DIALOGS[open.name]} ...${open.props} /></div></dialog>`;
}
