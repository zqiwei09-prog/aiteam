// Starts the window: signing in, live updates, navigation and the frame around every screen.
import { render } from './vendor.js';
import { html, t, useState, useEffect, useRef, native, app, api, getToken, setToken, go, toast, openDialog, closeDialog, isMe, hostedHere, onMac, nameOf, member, task, mine, tasksOpen, chatsOf, TASK_STATUS, PRESENCE,
  Icon, Avatar, Button, IconButton, Keys, Field, Menu, MenuItem, Guard } from './ui.js';
import { tError } from './i18n.js';
import { LanguageSwitch, startLanguage } from './language.js';
import { TeamView, InboxView, TaskView, decide, requestTitle } from './views.js';
import { SettingsView } from './settings.js';
import { BoardView } from './board.js';
import { LibraryView, refreshLocal } from './library.js';
import { AddComputerForm, Dialog, JoinForm } from './dialogs.js';
import { NewView } from './chat.js';

const root = document.getElementById('app');
if (native && onMac) document.documentElement.classList.add('mac'); // its window has no title bar of its own

// ---- frame -----------------------------------------------------------------

function TeamMenu() {
  const s = app.state;
  const mark = html`<span class="team-mark" data-letter=${[...s.team][0].toUpperCase()} />`;
  return html`<${Menu} label=${t`${s.team}, team menu`} trigger=${html`${mark}<strong>${s.team}</strong><${Icon} name="chevrons-up-down" size=${14} />`}>
    ${app.teams.length > 1 && html`${app.teams.map((x) => html`<${MenuItem} key=${x.id} checked=${x.active} hint=${x.hosted ? t('This Mac') : ''} onClick=${() => !x.active && native.switchTeam(x.id)}>${x.name}<//>`)}<hr />`}
    <${MenuItem} icon="user-plus" onClick=${() => openDialog('invite')}>Invite people<//><${MenuItem} icon="settings" onClick=${() => go('settings')}>Settings<//><${MenuItem} icon="keyboard" hint="?" onClick=${() => openDialog('shortcuts')}>Keyboard shortcuts<//>${native && !s.info.demo && html`<${MenuItem} icon="play" onClick=${() => native.openDemo()}>Watch the demo<//>`}
    ${native && !s.info.demo && html`<hr /><${MenuItem} icon="link" onClick=${() => openDialog('join')}>Join another team<//>${!app.teams.some((x) => x.hosted) && html`<${MenuItem} icon="plus" onClick=${() => native.newTeam()}>Start your own team<//>`}`}<//>`;
}

function Progress({ b }) {
  if (b.status === 'done') return html`<${Icon} name="circle-check" size=${18} />`;
  const items = app.state.items.filter((i) => i.brief === b.id);
  const part = items.length ? items.filter((i) => i.status === 'done').length / items.length : 0;
  return html`<svg class="ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.5" /><circle class="part" cx="9" cy="9" r="6.5" stroke-dasharray="${part * 40.84} 40.84" /></svg>`;
}

function Sidebar() {
  const s = app.state;
  const { view, id } = app.route;
  const forMe = mine().length;
  const [showDone, setShowDone] = useState(false);
  const order = { active: 0, away: 1, offline: 2 };
  const people = [...s.members].filter((m) => !isMe(m.id)).sort((a, b) => order[a.presence] - order[b.presence] || a.name.localeCompare(b.name));
  const done = s.briefs.filter((b) => b.status === 'done').reverse();
  const me = member(s.me);
  const link = (hash, icon, label, badge) => html`<a class="nav" href="#${hash}" aria-current=${view === hash ? 'page' : undefined}><${Icon} name=${icon} size=${18} /><span>${label}</span>${badge > 0 && html`<b class="badge" aria-label=${t`${badge} waiting for you`}>${badge}</b>`}</a>`;
  const row = (b) => {
    const chats = chatsOf(b.id);
    const lamp = chats.some((c) => ['asking', 'signin'].includes(c.state)) ? 'waiting' : chats.some((c) => ['starting', 'working'].includes(c.state)) ? 'working' : null;
    return html`<a class="nav" key=${b.id} href="#task/${b.id}" aria-current=${view === 'task' && id === b.id ? 'page' : undefined}>${lamp ? html`<i class="lamp ${lamp}" />` : html`<${Progress} b=${b} />`}<span>${b.title}</span>${lamp === 'waiting' ? html`<small>Needs you</small>` : ['assigned', 'stage', 'review'].includes(b.status) && html`<small>${t(TASK_STATUS[b.status])}</small>`}</a>`;
  };
  return html`<nav class="sidebar" aria-label="Main">
    <div class="side-top"><${TeamMenu} /></div>
    <a class="new-task" href="#new" aria-current=${view === 'new' ? 'page' : undefined}><${Icon} name="square-pen" size=${17} /><span>New task</span><${Keys}>⌘N<//></a>
    <button type="button" class="jump" onClick=${() => openDialog('palette')}><${Icon} name="search" /><span>Go to…</span><${Keys}>⌘K<//></button>
    ${link('board', 'square-kanban', t('Board'))}${link('inbox', 'inbox', t('Inbox'), forMe)}${link('library', 'library', t('Library'))}${link('team', 'users', t('Team'))}
    <div class="side-scroll">
      <h2>Tasks</h2>
      ${tasksOpen().map(row)}${!tasksOpen().length && html`<p>No open tasks.</p>`}
      ${done.length > 0 && html`<button type="button" class="nav more" aria-expanded=${showDone} onClick=${() => setShowDone(!showDone)}><${Icon} name="chevron-down" /><span>Done</span><small>${done.length}</small></button>${showDone && done.map(row)}`}
      <h2>People<${IconButton} icon="user-plus" label="Invite people" onClick=${() => openDialog('invite')} /></h2>
      ${people.map((m) => html`<a class="nav who-row" key=${m.id} href="#team/${m.id}"><${Avatar} id=${m.id} size=${24} /><span>${m.name}<small>${m.viewing ? t`In ${task(m.viewing)?.title}` : m.status || t(PRESENCE[m.presence])}</small></span></a>`)}
      ${!people.length && html`<p>Only you so far.</p>`}
    </div>
    ${app.update?.state === 'ready' && html`<button type="button" class="update" onClick=${() => native.installUpdate()}><${Icon} name="download" /><span><b>${t`Version ${app.update.version} is ready`}</b>${t('Restart to update')}</span></button>`}
    <div class="me"><button type="button" class="nav who-row" onClick=${() => openDialog('status')} title="Set your status"><${Avatar} id=${s.me} size=${28} /><span>${me.name}<small>${me.status || t('Set a status')}</small></span></button><${IconButton} icon="settings" label="Settings" onClick=${() => go('settings')} /></div>
  </nav>`;
}

/** Between "removed", "offline" and "not signed in", people need different things. */
function Welcome({ message }) {
  const [side, setSide] = useState(app.pendingInvite || message ? 'join' : null);
  const [error, setError] = useState('');
  const secret = app.joinSecret;
  const submit = (fn) => async (e) => { e.preventDefault(); setError(''); try { await fn(Object.fromEntries(new FormData(e.target))); } catch (err) { setError(tError(err.message)); } };
  const logo = html`<${LanguageSwitch} /><div class="hello"><img src="icon.svg" alt="" width="56" height="56" /><h1>Your team’s agents, working together</h1><p>See what everyone and their AI agents are doing, settle questions once, and only get interrupted when it matters.</p></div>`;
  const alert = error && html`<p class="notice" role="alert">${error}</p>`;
  if (!native) {
    return html`<main class="welcome">${logo}<div class="choice">${secret
      ? html`<h2>Join the team</h2><form onSubmit=${submit(async ({ name }) => { const out = await api('join', { secret, name }); setToken(out.token); app.joinSecret = null; start(); })}><${Field} label="Your name"><input name="name" required maxlength="40" autocomplete="name" autofocus /><//>${alert}<footer><button class="button primary" type="submit"><span>Join team</span></button></footer></form>`
      : html`<h2>Open your link</h2><p>${message ?? t('Open the invitation a teammate sent you, or the personal link AIteam printed when it started.')}</p>`}</div></main>`;
  }
  return html`<main class="welcome">${logo}
    ${side === 'mine' ? html`<div class="choice"><h2>Use AIteam on this computer too</h2><${AddComputerForm} onCancel=${() => setSide(null)} /></div>`
      : side === 'join' ? html`<div class="choice"><h2>Join a team</h2>${message && html`<p class="notice">${message}</p>`}<${JoinForm} link=${app.pendingInvite ?? ''} onCancel=${() => setSide(null)} /></div>`
      : side === 'create' ? html`<div class="choice"><h2>Start a team</h2><p>It lives on this Mac. Your teammates connect to it.</p><form onSubmit=${submit((v) => native.createTeam(v))}><${Field} label="Team name"><input name="team" required maxlength="40" autocomplete="organization" autofocus placeholder="Acme" /><//><${Field} label="Your name"><input name="name" required maxlength="40" autocomplete="name" defaultValue=${native.local.name} /><//>${alert}<footer><button class="button primary" type="submit"><span>Start team</span></button><${Button} onClick=${() => setSide(null)}>Back<//></footer></form></div>`
        : html`<div class="choice two"><button type="button" onClick=${() => setSide('create')}><${Icon} name="plus" size=${22} /><b>Start a team</b><span>You are the first one here.</span></button><button type="button" onClick=${() => setSide('join')}><${Icon} name="link" size=${22} /><b>Join a team</b><span>A teammate sent you an invitation.</span></button></div><p><button type="button" class="button" onClick=${() => setSide('mine')}><${Icon} name="monitor" size=${16} /><span>I already use AIteam on another computer</span></button></p><p><button type="button" class="text-button" onClick=${() => native.openDemo()}>Watch the demo first</button></p>`}</main>`;
}

const VIEWS = { new: NewView, board: BoardView, team: TeamView, inbox: InboxView, task: TaskView, library: LibraryView, settings: SettingsView };

function Frame() {
  const [, redraw] = useState(0);
  useEffect(() => { app.redraw = () => redraw((n) => n + 1); app.redraw(); const timer = setInterval(app.redraw, 30_000); return () => clearInterval(timer); }, []);
  const last = useRef(); // the words stay while the message fades away
  if (app.toast) last.current = app.toast;
  if (app.signedOut) return html`<${Welcome} message=${app.signedOut.message} />`;
  if (!app.state) return html`<div class="frame loading" role="status" aria-label="Loading"><nav class="sidebar" /><main><div class="skeleton line" /><div class="skeleton tall" />${app.slow && html`<p class="soft">Connecting to your team. This can take up to a minute.</p>`}</main></div>`;
  const View = VIEWS[app.route.view] ?? TeamView;
  return html`<div class="frame"><${Guard}><${Sidebar} /><//>
    <main>${!app.online && html`<p class="strip" role="alert"><${Icon} name="wifi-off" /> ${hostedHere() ? t('Reconnecting…') : isMe(app.state.owner) ? t('Cannot reach your other computer, which hosts this team. Turn it on and open AIteam there.') : t`Cannot reach ${nameOf(app.state.owner)}’s computer, which hosts this team. Trying again. Your agents should hold anything that needs approval.`}</p>`}
      ${app.online && hostedHere() && app.state.info.reachable === false && app.state.members.length > 1 && html`<p class="strip" role="status"><${Icon} name="wifi-off" /> Teammates elsewhere cannot reach this computer right now. AIteam keeps trying.</p>`}
      ${app.state.info.moved && hostedHere() && app.state.agents.some((x) => isMe(x.owner) && x.connected && !app.chats.some((c) => c.agent === x.id)) && html`<p class="strip" role="status"><${Icon} name="plug" /> Another program uses port ${app.state.info.moved}. Agents you connected by hand reach AIteam again after you quit that program and reopen AIteam.</p>`}
      ${app.state.info.demo && html`<p class="demo-note"><${Icon} name="play" /> Demo. People and agents here are scripted, but your answers are real and they react to them.</p>`}
      <${Guard} key=${app.route.view + (app.route.view === 'task' ? app.route.id : '')}><${View} ...${app.route} /><//></main></div>
    <${Guard} key=${app.dialog?.name}><${Dialog} /><//><div class="toast ${app.toast ? 'on' : ''}"><span role="status">${(app.toast ?? last.current)?.text}</span>${app.toast?.action && html`<button type="button" onClick=${() => { const { run } = app.toast.action; app.toast = null; app.redraw(); run(); }}>${app.toast.action.label}</button>`}</div>`;
}

// ---- navigation ------------------------------------------------------------

function readRoute() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get('token') || params.get('join')) {
    if (params.get('lang')) startLanguage(params.get('lang'));
    if (params.get('token')) setToken(params.get('token')); else { setToken(null); app.joinSecret = params.get('join'); }
    history.replaceState(null, '', location.pathname);
    app.state = null;
    start();
  }
  const [view, id, sub] = location.hash.slice(1).split('/');
  app.route = VIEWS[view] ? { view, id, sub } : { view: 'new' };
  app.redraw();
  if (view === 'team' && id) requestAnimationFrame(() => document.getElementById(`person-${id}`)?.scrollIntoView({ block: 'center' }));
  tellPresence();
}

let told = '';
function tellPresence() {
  if (!app.state || !app.online) return;
  const now = JSON.stringify({ state: document.hidden || !document.hasFocus() ? 'away' : 'active', viewing: app.route.view === 'task' && !document.hidden ? app.route.id : null });
  if (now === told) return;
  told = now;
  api('human/presence', JSON.parse(now)).catch(() => { told = ''; });
}

document.addEventListener('keydown', (e) => {
  if (!app.state || e.isComposing) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  const command = e.metaKey || e.ctrlKey;
  if (command && e.key.toLowerCase() === 'k') { e.preventDefault(); return app.dialog?.name === 'palette' ? closeDialog() : openDialog('palette'); }
  if (app.dialog) return undefined;
  if (command && e.key.toLowerCase() === 'n' && !e.shiftKey) { e.preventDefault(); return go('new'); }
  if (command && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); return go({ 1: 'board', 2: 'inbox', 3: 'library', 4: 'team' }[e.key]); }
  if (e.key === '?' && !typing) { e.preventDefault(); return openDialog('shortcuts'); }
  if (app.route.view !== 'inbox') return undefined;
  const x = app.inboxCurrent;
  // Actions that cannot be undone need a deliberate click.
  if (command && e.key === 'Enter' && x?.status === 'open' && ['g', 'q', 'r'].includes(x.id[0]) && x.reversible !== false) { e.preventDefault(); return decide(x, { g: 'approved', r: 'accepted' }[x.id[0]]); }
  if (!typing && !command && ['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
    const next = app.inboxOrder[app.inboxOrder.indexOf(x?.id) + (['j', 'ArrowDown'].includes(e.key) ? 1 : -1)];
    if (next) { e.preventDefault(); go(`inbox/${next}`); }
  }
  return undefined;
});

// ---- live updates ----------------------------------------------------------

function badge() {
  if (!app.state) return;
  const waiting = mine().length;
  document.title = `${waiting ? `(${waiting}) ` : ''}${app.state.team} – AIteam`;
  native?.badge(waiting);
}

const seen = { requests: new Set(), comments: new Set() };
/** Tells a person about new things that need them, and nothing else. */
function announce(first) {
  const news = [];
  for (const x of mine()) if (x.id[0] !== 'p' && !seen.requests.has(x.id)) news.push([`inbox/${x.id}`, nameOf(x.by), requestTitle(x)]);
  for (const n of app.state.comments) if (!seen.comments.has(n.id) && n.mentions.includes(app.state.me) && !isMe(n.by)) news.push([`task/${n.brief}`, t`${nameOf(n.by)} mentioned you`, n.text]);
  seen.requests = new Set(mine().map((x) => x.id));
  seen.comments = new Set(app.state.comments.map((n) => n.id));
  badge();
  if (!first) for (const [hash, title, body] of news.slice(0, 3)) native?.notify({ hash, title, body });
}

function show(state) {
  const first = !app.state;
  app.state = state;
  app.skew = state.now - Date.now();
  app.online = true;
  announce(first);
  native?.teamName(state.team);
  if (first && native && !state.info.demo) { refreshLocal(); native.repeats().then((list) => { app.repeats = list; app.redraw(); }, () => {}); }
  app.redraw();
  if (first) { told = ''; tellPresence(); }
}

let run = 0;
async function start() {
  const mineRun = ++run;
  app.signedOut = null;
  if (!getToken()) { app.signedOut = {}; return app.redraw(); }
  app.redraw();
  const slow = setTimeout(() => { app.slow = true; app.redraw(); }, 3000);
  while (mineRun === run) {
    const quiet = new AbortController();
    let watchdog;
    const alive = () => { clearTimeout(watchdog); watchdog = setTimeout(() => quiet.abort(), app.state ? 20_000 : 60_000); };
    try {
      alive();
      const res = await fetch('/api/events?changes', { headers: { Authorization: `Bearer ${getToken()}` }, signal: quiet.signal });
      if (res.status === 401 || res.status === 403) {
        const known = app.state?.team;
        app.state = null;
        app.signedOut = { message: known ? t`You are no longer part of ${known}. Ask for a new invitation if that is a mistake.` : t('This link no longer works. Ask a teammate for a new invitation.') };
        return app.redraw();
      }
      if (!res.ok) throw new Error('not ready');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '', view = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done || mineRun !== run) break;
        alive();
        text += value;
        const parts = text.split('\n\n');
        text = parts.pop();
        // Each message holds the parts that changed, so all of them count.
        const news = parts.filter((p) => p.startsWith('data: ')).map((p) => JSON.parse(p.slice(6)));
        if (news.length) { clearTimeout(slow); view = Object.assign({}, view, ...news); show(view); }
      }
    } catch { /* fall through and reconnect */ }
    clearTimeout(watchdog);
    if (mineRun !== run) return undefined;
    app.online = false;
    app.redraw();
    await new Promise((r) => setTimeout(r, 2000));
  }
  return undefined;
}

window.addEventListener('hashchange', readRoute);
for (const type of ['focus', 'blur']) window.addEventListener(type, tellPresence);
document.addEventListener('visibilitychange', tellPresence);
if (native) {
  native.onUpdate((u) => { app.update = u; app.redraw(); });
  native.onTeams((teams) => { app.teams = teams; app.redraw(); });
  native.onInvite((link) => { app.pendingInvite = link; if (app.state) openDialog('join', { link }); else { app.signedOut = {}; app.redraw(); } });
  native.onGo(go);
  const look = async () => { app.agents = await native.agents(); app.redraw(); };
  native.onChats((list) => { app.chats = list; app.redraw(); });
  native.onChat((chat) => { app.chats = app.chats.some((c) => c.id === chat.id) ? app.chats.map((c) => (c.id === chat.id ? chat : c)) : [...app.chats, chat]; badge(); app.redraw(); });
  native.onScreen((detail) => window.dispatchEvent(new CustomEvent('setup-screen', { detail })));
  native.onJob(async (job) => {
    if (!job) return;
    app.jobs[job.tool] = job;
    app.redraw();
    if (job.state !== 'done') return;
    await look();
    // One click is enough: after installing, the sign-in follows by itself.
    const a = app.agents.find((x) => x.id === job.tool);
    delete app.jobs[job.tool];
    if (job.kind === 'install' && app.wanted === job.tool) { if (a.needs === 'signin') native.signInAgent(a.id); else native.retrySetup(a.id); }
    if (job.kind === 'signin') { app.wanted = null; toast(t`${a.name} is ready`); }
    app.redraw();
  });
  const tell = (id, what, body) => {
    const c = app.chats.find((x) => x.id === id);
    if (c && !(document.hasFocus() && app.route.id === c.task)) native.notify({ hash: `task/${c.task}`, title: what(nameOf(c.agent)), body: body || task(c.task)?.title || '' });
  };
  native.onNeeds((id) => tell(id, (name) => t`${name} needs you`, ''));
  native.onFinished(({ id, text }) => tell(id, (name) => t`${name} answered`, text.replace(/[#*`|]/g, '').slice(0, 160)));
  native.onVoice((detail) => window.dispatchEvent(new CustomEvent('aiteam-voice', { detail })));
  native.groups().then((g) => { app.groups = g; app.redraw(); });
  native.defaults({}).then((d) => { app.defaults = d; app.redraw(); });
  native.ready(); // now the app sends what the window has missed: conversations, teams, an update, a waiting invitation
  look();
  window.addEventListener('focus', () => { if (app.agents?.some((a) => a.needs)) look(); }); // the person may have set one up elsewhere
}
startLanguage();
render(html`<${Frame} />`, root);
const before = run;
readRoute();
if (run === before) start();
