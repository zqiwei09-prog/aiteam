// Agents running on this Mac: starting them, their terminals, and what they changed.
import { html, useState, useEffect, useRef, native, app, act, go, toast, openDialog, closeDialog, nameOf, task, sessionsOf, SESSION_STATE,
  Icon, Avatar, Button, IconButton, Field } from './ui.js';
import { Terminal } from './xterm.js';
import { FitAddon } from './xterm-fit.js';
import { WebLinksAddon } from './xterm-links.js';
import { Unicode11Addon } from './xterm-unicode11.js';

const THEME = { background: '#10142b', foreground: '#e6e9fb', cursor: '#7bf1d0', cursorAccent: '#10142b', selectionBackground: '#3a4796', black: '#1c2142', red: '#ff8b98', green: '#6be3ae', yellow: '#ffd27d', blue: '#8fa2ff', magenta: '#d79bff', cyan: '#74dcec', white: '#e6e9fb',
  brightBlack: '#7b84b0', brightRed: '#ffa9b3', brightGreen: '#97f2c9', brightYellow: '#ffe2a8', brightBlue: '#b3c0ff', brightMagenta: '#e6c0ff', brightCyan: '#a4ecf6', brightWhite: '#ffffff' };

// ---- terminals -------------------------------------------------------------

const open = new Map(); // a terminal keeps its screen while the person looks at something else

function terminal(id) {
  if (open.has(id)) return open.get(id);
  const term = new Terminal({ theme: THEME, fontFamily: 'ui-monospace, "SF Mono", Menlo, "PingFang SC", monospace', fontSize: 13, lineHeight: 1.2, cursorBlink: true, scrollback: 10_000, allowProposedApi: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_, url) => native.openLink(url)));
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.onData((data) => native.type(id, data));
  term.onBinary((data) => native.type(id, data));
  term.onResize(({ cols, rows }) => native.size(id, cols, rows));
  // Shift+Return starts a new line in every agent tool, instead of sending.
  term.attachCustomKeyEventHandler((e) => {
    if (e.key === 'Enter' && e.shiftKey && !e.isComposing) { if (e.type === 'keydown') native.type(id, '\x1b\r'); e.preventDefault(); return false; }
    return !(e.metaKey && ['k', 'n', '1', '2'].includes(e.key.toLowerCase()));
  });
  const entry = { term, fit, el: Object.assign(document.createElement('div'), { className: 'term' }), ready: false, early: [] };
  open.set(id, entry);
  native.attachSession(id).then((past) => { term.write(past); entry.ready = true; entry.early = []; }, () => { entry.ready = true; });
  return entry;
}

export function receiveOutput({ id, data }) {
  const entry = open.get(id);
  if (entry?.ready) entry.term.write(data); // before that, the text is part of what attachSession returns
}
/** Drops terminals that were closed. A tool that is opened again starts with an empty screen. */
export function syncTerminals(list) {
  for (const [id, entry] of open) if (!list.some((s) => s.id === id)) { entry.term.dispose(); open.delete(id); }
  for (const s of list) {
    const entry = open.get(s.id);
    if (entry && entry.state === 'ended' && s.state !== 'ended') entry.term.reset();
    if (entry) entry.state = s.state;
  }
}

export function Screen({ id, focus = true, label }) {
  const box = useRef();
  useEffect(() => {
    const entry = terminal(id);
    box.current.append(entry.el);
    if (!entry.term.element) entry.term.open(entry.el);
    const size = () => { if (box.current?.clientWidth > 40) { entry.fit.fit(); native.size(id, entry.term.cols, entry.term.rows); } };
    const watch = new ResizeObserver(size);
    watch.observe(box.current);
    if (focus) entry.term.focus();
    return () => { watch.disconnect(); entry.el.remove(); };
  }, [id]);
  return html`<div class="screen" ref=${box} role="group" aria-label=${label} />`;
}

// ---- starting --------------------------------------------------------------

export function StartDialog({ id, only }) {
  const b = task(id);
  const [tools, setTools] = useState(null);
  const [chosen, setChosen] = useState(only ? [only] : []);
  const [folders, setFolders] = useState([]);
  const [folder, setFolder] = useState(null);
  const [separate, setSeparate] = useState(null);
  const [note, setNote] = useState('');
  const [installing, setInstalling] = useState(null);
  const [error, setError] = useState('');
  const own = useRef(Boolean(only)); // whether the person has chosen, or we did for them
  const load = async (pick) => {
    const list = await native.tools();
    setTools(list);
    const ready = list.filter((t) => t.installed).map((t) => t.id);
    setChosen((now) => (pick && ready.includes(pick) ? [...new Set([...(own.current ? now : []), pick])] : now.length ? now.filter((t) => ready.includes(t)) : ready.slice(0, 1)));
    return ready;
  };
  useEffect(() => {
    load();
    native.folders(id).then((list) => { setFolders(list); setFolder(list[0] ?? null); });
  }, []);
  useEffect(() => {
    app.onInstalled = async (tool) => { const ready = await load(tool); if (ready.includes(tool)) { setInstalling(null); toast('Installed. Sign-in, if needed, happens in the next step.'); } };
    return () => { app.onInstalled = null; };
  }, []);

  const install = async (t) => { setError(''); setInstalling({ ...t, session: await native.installTool(t.id) }); };
  const cancelInstall = () => { native.closeSession(installing.session).catch(() => {}); setInstalling(null); load(); };
  if (installing) {
    const running = app.sessions.find((s) => s.id === installing.session)?.state !== 'ended';
    return html`<h2>${running ? `Installing ${installing.name}` : `${installing.name} was not installed`}</h2><p class="soft">${running ? `This is ${installing.maker}’s own installer. Answer it here if it asks something.` : 'The messages below say why.'}</p>
      <div class="install"><${Screen} id=${installing.session} label="Installer" /></div><footer><${Button} onClick=${cancelInstall}>${running ? 'Cancel' : 'Back'}<//></footer>`;
  }

  const apart = separate ?? (chosen.length > 1 || Boolean(folder?.busy));
  const pick = async () => { const f = await native.pickFolder(); if (f) { setFolders([f, ...folders.filter((x) => x.path !== f.path)]); setFolder(f); setSeparate(null); } };
  const start = async () => {
    setError('');
    const started = [];
    try {
      for (const tool of chosen) started.push(await native.startSession({ tool, task: id, title: b.title, owner: nameOf(app.state.me), folder: folder.path, separate: apart && folder.git, note }));
    } catch (err) { setError(err.message); if (!started.length) return; }
    app.sessions = await native.sessions();
    const theirs = started.map((x) => app.sessions.find((s) => s.id === x)?.agent).filter(Boolean);
    if (theirs.length) act('edit', { id, agents: [...new Set([...b.agents, ...theirs])] });
    closeDialog();
    go(`task/${id}/${started[0]}`);
  };
  const names = chosen.map((c) => tools?.find((t) => t.id === c)?.short);
  return html`<h2>Start an agent on this task</h2>
    <fieldset><legend>Agents</legend>${!tools ? html`<div class="skeleton tall" role="status" aria-label="Looking for agents on this Mac" />` : html`<ul class="tools pick">${[...tools].sort((x, y) => y.installed - x.installed).map((t) => html`<li key=${t.id}>${t.installed
      ? html`<button type="button" aria-pressed=${chosen.includes(t.id)} onClick=${() => { own.current = true; setChosen(chosen.includes(t.id) ? chosen.filter((x) => x !== t.id) : [...chosen, t.id]); }}><b>${t.name}</b><small>${t.maker}</small>${chosen.includes(t.id) && html`<${Icon} name="check" />`}</button>`
      : html`<button type="button" class="missing" onClick=${() => install(t)}><b>${t.name}</b><small>${t.maker}</small><span class="get">Install</span></button>`}</li>`)}</ul>`}</fieldset>
    <fieldset><legend>Folder</legend>${folder ? html`<div class="folder"><${Icon} name="folder" size=${18} /><span><b>${folder.name}</b><small>${folder.path}</small></span>
        ${folders.length > 1 && html`<select aria-label="Recent folders" value=${folder.path} onChange=${(e) => { setFolder(folders.find((f) => f.path === e.target.value)); setSeparate(null); }}>${folders.map((f) => html`<option value=${f.path}>${f.name}</option>`)}</select>`}<${Button} kind="small" onClick=${pick}>Choose…<//></div>` : html`<${Button} icon="folder-open" onClick=${pick}>Choose the folder to work in<//>`}
      ${folder?.git && html`<label class="check"><input type="checkbox" checked=${apart} onChange=${(e) => setSeparate(e.target.checked)} /><span>Give ${chosen.length > 1 ? 'each agent its own copy' : 'it a separate copy'} on a new git branch<small>${folder.dirty ? 'Your uncommitted changes are not part of the copy.' : 'Agents that work at the same time do not get in each other’s way.'}</small></span></label>`}
      ${folder && !folder.git && chosen.length > 1 && html`<p class="soft">This folder is not a git repository, so the agents will share it and may overwrite each other.</p>`}
      <p class="soft">Choose a folder you trust. The agent can read and change files in it, and asks you in its own way before it does more.</p></fieldset>
    <${Field} label="Anything to add? (optional)"><textarea name="note" rows="2" maxlength="4000" placeholder="It already gets the goal, limits and decisions of this task…" value=${note} onInput=${(e) => setNote(e.target.value)} /><//>
    ${error && html`<p class="notice" role="alert">${error}</p>`}
    <footer><${Button} kind="primary" icon="play" busyLabel="Starting…" disabled=${!chosen.length || !folder} onClick=${start}>${chosen.length > 1 ? `Start ${chosen.length} agents` : `Start ${names[0] ?? 'agent'}`}<//><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
}

// ---- what changed ----------------------------------------------------------

function files(diff) {
  return diff.split(/^diff --git /m).slice(1).map((part) => {
    const lines = part.split('\n');
    const name = lines.find((l) => l.startsWith('+++ '))?.slice(4).replace(/^b\//, '');
    const old = lines.find((l) => l.startsWith('--- '))?.slice(4).replace(/^a\//, '');
    const from = lines.findIndex((l) => l.startsWith('@@'));
    return { name: name && name !== '/dev/null' ? name : old ?? lines[0].split(' b/').pop(), deleted: name === '/dev/null', lines: from < 0 ? null : lines.slice(from) };
  });
}

function Changes({ s }) {
  const [c, setC] = useState(null);
  const load = async () => setC(await native.sessionChanges(s.id).catch(() => ({ git: false })));
  useEffect(() => { load(); }, [s.id, s.state]);
  if (!c) return html`<aside class="talk"><h2>Changes</h2><div class="skeleton tall" /></aside>`;
  const list = c.git ? [...files(c.diff), ...c.added.map((f) => ({ name: f.file, fresh: true, lines: f.lines?.map((l) => `+${l}`) }))] : [];
  return html`<aside class="talk changes" aria-label="Changes"><h2>Changes <small>${list.length === 1 ? '1 file' : `${list.length} files`}</small><span class="push"><${IconButton} icon="refresh-cw" label="Refresh" onClick=${load} /></span></h2>
    <div class="scroll">${!c.git ? html`<p class="soft pad">Changes are shown for folders that are git repositories.</p>` : !list.length ? html`<p class="soft pad">Nothing has changed yet.</p>`
      : list.map((f) => html`<details key=${f.name} open=${list.length < 6}><summary><span>${f.name}</span>${f.fresh && html`<small>New</small>`}${f.deleted && html`<small>Deleted</small>`}</summary>
        ${f.lines ? html`<pre>${f.lines.slice(0, 600).map((l) => html`<span class=${l[0] === '+' ? 'add' : l[0] === '-' ? 'cut' : l[0] === '@' ? 'at' : ''}>${l || ' '}${'\n'}</span>`)}</pre>` : html`<p class="soft pad">Not shown: a binary or very large file.</p>`}</details>`)}
      ${c.cut && html`<p class="soft pad">There is more. Open the folder to see everything.</p>`}</div></aside>`;
}

// ---- the task's tabs and terminals -----------------------------------------

export function SessionTabs({ id, current, all, onAll }) {
  const list = sessionsOf(id);
  if (!native || app.state.info.demo) return null;
  return html`<nav class="session-tabs" aria-label="Agents on this Mac"><a href="#task/${id}" aria-current=${!current ? 'page' : undefined}>Overview</a>
    ${list.map((s) => html`<a key=${s.id} href="#task/${id}/${s.id}" aria-current=${current === s.id ? 'page' : undefined}><i class="lamp ${s.state}" /><span>${s.name}</span><small class="sr">${SESSION_STATE[s.state]}</small></a>`)}
    ${task(id).status !== 'done' && html`<${IconButton} icon="plus" label="Start another agent" onClick=${() => openDialog('start', { id })} />`}
    ${list.length > 1 && current && html`<span class="push"><button type="button" class="button small" aria-pressed=${all} onClick=${onAll}><${Icon} name="columns-2" /><span>Side by side</span></button></span>`}</nav>`;
}

function Pane({ s, focus, alone, side, setSide }) {
  const close = () => {
    const end = async () => { const kept = await native.closeSession(s.id).catch((err) => { toast(err.message); }); if (app.route.sub === s.id) go(`task/${s.task}`); if (kept) toast(`Its work is kept on branch ${kept.branch}`); };
    return s.state === 'ended' ? end() : openDialog('confirm', { title: `Close ${s.name}?`, text: s.copy ? 'It stops working. Changes in its separate copy are kept.' : 'It stops working. Files it changed stay as they are.', action: 'Stop and close', run: end });
  };
  const toggle = (what) => () => setSide(side === what ? null : what);
  return html`<section class="pane" aria-label=${s.name}><header>
      ${s.agent && html`<${Avatar} id=${s.agent} size=${22} presence=${false} />`}<b>${s.name}</b><span class="session-state ${s.state}">${s.state === 'ended' && s.exit ? 'Stopped with an error' : SESSION_STATE[s.state]}</span>
      <button type="button" class="where" title="Show ${s.folder} in Finder" onClick=${() => native.showFolder(s.id)}><${Icon} name=${s.copy ? 'git-branch' : 'folder'} size=${14} /><span>${s.copy ? s.copy.branch : s.folder.split('/').pop()}</span></button>
      <span class="push">${s.typed && s.state !== 'ended' && html`<${Button} kind="primary small" icon="send-horizontal" onClick=${() => native.sendTask(s.id)}>Send the task<//>`}
        ${s.state === 'ended' && s.resumable && html`<${Button} kind="primary small" icon="rotate-ccw" onClick=${() => native.reopenSession(s.id).catch((err) => toast(err.message))}>Continue<//>`}
        ${alone && html`<${Button} kind="small" icon="file-diff" aria-pressed=${side === 'changes'} onClick=${toggle('changes')}>Changes<//><${Button} kind="small" icon="message-square" aria-pressed=${side === 'talk'} onClick=${toggle('talk')}>Discussion<//>`}
        <${IconButton} icon="x" label="Close ${s.name}" onClick=${close} /></span></header>
    ${s.typed && s.state !== 'ended' && html`<p class="pane-note">Sign in below if ${s.name} asks you to. When it is ready for a message, choose “Send the task”.</p>`}
    <${Screen} key=${s.id} id=${s.id} focus=${focus} label="${s.name} terminal" /></section>`;
}

/** Shows one session with an optional side panel, or all of a task's sessions next to each other. */
export function SessionArea({ id, current, all, Talk }) {
  const [side, setSide] = useState(null);
  const list = sessionsOf(id);
  const s = list.find((x) => x.id === current);
  if (!s) return html`<div class="empty"><h3>This agent is closed</h3><p>Start another one, or go back to the overview.</p><${Button} onClick=${() => go(`task/${id}`)}>Overview<//></div>`;
  if (all && list.length > 1) return html`<div class="panes">${list.map((x) => html`<${Pane} key=${x.id} s=${x} focus=${x.id === current} />`)}</div>`;
  return html`<div class="split session-split ${side ? '' : 'only'}"><${Pane} key=${s.id} s=${s} focus alone side=${side} setSide=${setSide} />
    ${side === 'talk' && html`<${Talk} b=${task(id)} />`}${side === 'changes' && html`<${Changes} s=${s} />`}</div>`;
}

/** The invitation to start, shown on a task nobody's agent works on yet. */
export function StartHere({ b }) {
  if (!native || app.state.info.demo || b.status === 'done' || sessionsOf(b.id).length) return null;
  return html`<section class="start-here"><${Icon} name="bot" size=${26} /><div><h2>Let an agent do this</h2><p>Claude, Codex, Gemini, Kimi, Qwen and others run right here, with the goal and decisions of this task.</p></div><${Button} kind="primary" icon="play" onClick=${() => openDialog('start', { id: b.id })}>Start an agent<//></section>`;
}
