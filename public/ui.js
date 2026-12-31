// Small building blocks shared by every screen. Text always goes in as text, never as HTML.
import { html as template, useState, useEffect, useMemo, useRef, useErrorBoundary } from './vendor.js';
import { ICONS } from './icons.js';
import { getLanguage, keysHere, localized, setPlatform, t, tError } from './i18n.js';

/** Every template of the interface goes through the language layer. */
const html = localized(template);

export { html, t, useState, useEffect, useMemo, useRef };
export const native = window.aiteam ?? null; // present only inside the app
export const onMac = native ? native.local.platform === 'darwin' : /mac/i.test(navigator.platform ?? '');
if (!onMac) setPlatform('other');

/** Everything the screens read. `state` comes from the team's server; the rest belongs to this window. */
export const app = { state: null, online: true, route: { view: 'team' }, dialog: null, toast: null, update: null, teams: [], agents: null, chats: [], jobs: {}, groups: [], remotes: {}, pickNext: null, defaults: { mode: 'folder', choices: {} }, options: {}, local: { skills: {}, plugins: {} }, repeats: [], languages: [], skew: 0, redraw() {} };

let token = localStorage.getItem('aiteam-token');
export const getToken = () => token;
export function setToken(next) {
  token = next;
  if (next) localStorage.setItem('aiteam-token', next); else localStorage.removeItem('aiteam-token');
}

export async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  } catch { throw new Error(t('AIteam is not responding. It will reconnect by itself.')); }
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(tError(out.error)), { status: res.status });
  return out;
}

let toastTimer;
/** `action` is { label, run }, such as Undo. */
export function toast(text, action) {
  app.toast = { text: tError(text), action };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { app.toast = null; app.redraw(); }, action ? 8000 : 5000);
  app.redraw();
}

/** Runs something a person asked for. Failures are shown and returned as null. */
export async function act(path, body = {}) {
  try { return await api(`human/${path}`, body); } catch (err) { toast(err.message); return null; }
}

export const go = (hash) => { location.hash = hash; };
export const openDialog = (name, props = {}) => { app.dialog = { name, props }; app.redraw(); };
export const closeDialog = () => { app.dialog = null; app.redraw(); };

// ---- looking things up -----------------------------------------------------

/** An agent on a task ("a3"), or one of the pool that can be started ("m2/claude"). */
export const isAgent = (id) => /^a\d+$|\//.test(id ?? '');
export const worker = (id) => app.state.workers.find((w) => w.id === id);
export const fullName = (id) => worker(id)?.name ?? app.state.names[id] ?? (String(id).includes('/') ? `${app.state.names[id.split('/')[0]] ?? t('Someone')}’s ${id.split('/')[1].split('@')[0]}` : 'AIteam');
/** Your own agents go by their short name; everyone else's say whose they are. */
export const nameOf = (id) => (isAgent(id) && agent(id)?.owner === app.state.me ? fullName(id).replace(/^\S+’s /, '') : fullName(id));
export const isMe = (id) => id === app.state.me;
/** Somebody can use AIteam on several computers, and has agents on each. These are the ones on this one. */
export const hereId = (tool) => `${app.state.me}/${tool}${app.state.computer ? `@${app.state.computer}` : ''}`;
export const isHere = (id) => { const [who, place = ''] = String(id).split('@'); return isMe(who.split('/')[0]) && place === (app.state.computer ?? ''); };
export const placeName = (id) => { const place = String(id).split('@')[1] ?? 'first'; return app.state.computers?.find((c) => c.id === place)?.name || t('another computer'); };
/** The team lives on this computer, and not on another one of the same person. */
export const hostedHere = () => isMe(app.state.owner) && (!native || app.teams.find((x) => x.active)?.hosted !== false);
export const you = (id) => (isMe(id) ? t('you') : nameOf(id));
export const You = (id) => (isMe(id) ? t('You') : nameOf(id));
export const member = (id) => app.state.members.find((m) => m.id === id);
export const agent = (id) => { const w = worker(id); return w ? { id, name: w.name, owner: w.member, now: { state: w.ready ? 'idle' : 'new' } } : app.state.agents.find((a) => a.id === id); };
/** Agents this person may start: their own first, then those that work for the whole team. */
export const startable = () => app.state.workers.filter((w) => w.ready && (isMe(w.member) || w.share === 'team')).sort((a, b) => isHere(b.id) - isHere(a.id) || isMe(b.member) - isMe(a.member));
export const task = (id) => app.state.briefs.find((b) => b.id === id);
export const decision = (id) => app.state.decisions.find((d) => d.id === id);
export const REQUESTS = { g: 'gates', q: 'questions', c: 'conflicts', r: 'deliveries' };
export const request = (id) => app.state[REQUESTS[id?.[0]]]?.find((x) => x.id === id) ?? (id && requests().find((x) => x.id === id));
/** What agents on this Mac want permission for. Only this window knows about it, and only this window can answer. */
export const asks = () => chatsOf().flatMap((c) => c.items.filter((i) => i.type === 'ask' && !i.answer).map((i) => ({ id: `p:${c.id}:${i.id}`, at: i.at + app.skew, by: c.agent, for: app.state.me, brief: c.task, status: 'open', title: i.title, chat: c, item: i })));
/** The agents on this Mac that take part in a task, for the team on screen. */
export const chatsOf = (id) => app.chats.filter((c) => c.team === app.teams.find((t) => t.active)?.id && (!id || c.task === id));
export const CHAT_STATE = { starting: 'Getting ready', working: 'Working', asking: 'Needs your OK', signin: 'Needs setting up', idle: 'Ready' };
export const toolOf = (id) => app.agents?.find((a) => a.id === id);
export const tasksOpen = () => app.state.briefs.filter((b) => b.status !== 'done');

/** Remembers the answer until the team's data changes, because every card on the board asks the same questions. */
function once(work) {
  let from = [], answer;
  return () => { const now = [app.state, app.chats, app.teams]; if (now.some((x, i) => x !== from[i])) { answer = work(); from = now; } return answer; };
}
const by = (list, key) => { const map = new Map(); for (const x of list) { const k = key(x); if (map.has(k)) map.get(k).push(x); else map.set(k, [x]); } return map; };
const stepsBy = once(() => by(app.state.items, (i) => i.brief));
const outputsBy = once(() => by(app.state.outputs.filter((o) => !o.replacedBy), (o) => o.brief));
const runningBy = once(() => by(app.state.runs.filter((r) => r.status === 'running'), (r) => r.brief));
const waitingBy = once(() => by(requests().filter((x) => x.id[0] !== 'p'), (x) => x.brief));
export const runningOn = (id) => runningBy().get(id) ?? [];
export const waitingOn = (id) => waitingBy().get(id)?.[0];

/** Everything waiting for a person, oldest first. */
export const requests = once(() => {
  const s = app.state;
  const open = (list, test = () => true) => list.filter((x) => x.status === 'open' && test(x));
  const lead = (b) => task(b)?.lead;
  const live = (b) => task(b) && task(b).status !== 'done';
  return [...open(s.handovers).map((h) => ({ ...h, by: h.from, for: h.to })),
    ...s.jobs.filter((j) => j.needsOk).map((j) => ({ ...j, for: j.to, status: 'open' })),
    ...s.items.filter((i) => i.ready && !isAgent(i.owner) && live(i.brief)).map((i) => ({ ...i, by: task(i.brief).starter ?? lead(i.brief), for: i.owner ?? lead(i.brief), status: 'open', at: Math.max(task(i.brief).flowAt ?? i.at, ...(i.after ?? []).map((a) => s.items.find((x) => x.id === a)?.finished ?? 0)) })),
    ...s.items.filter((i) => i.status === 'blocked' && live(i.brief)).map((i) => ({ ...i, step: i.id, id: `k:${i.id}`, by: i.owner ?? lead(i.brief), for: lead(i.brief), status: 'open', at: i.problemAt })),
    ...s.briefs.filter((b) => live(b.id) && ((b.flow === 'draft' && b.planner) || (b.flow === 'paused' && b.reason === 'limit'))).map((b) => ({ id: `${b.flow === 'draft' ? 'f' : 'l'}:${b.id}`, brief: b.id, by: b.planner ?? b.lead, for: b.lead, status: 'open', at: b.flowAt })),
    ...open(s.gates), ...open(s.questions, (q) => q.reachedHuman), ...open(s.conflicts, (c) => c.reachedHuman), ...open(s.deliveries), ...asks()].sort((a, b) => a.at - b.at);
});
export const mine = () => requests().filter((x) => isMe(x.for));

const relatives = {};
const relative = () => (relatives[getLanguage()] ??= new Intl.RelativeTimeFormat(getLanguage(), { style: 'narrow', numeric: 'auto' }));
export function ago(at) {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return t('just now');
  if (minutes < 60) return relative().format(-minutes, 'minute');
  if (minutes < 1440) return relative().format(-Math.round(minutes / 60), 'hour');
  return relative().format(-Math.round(minutes / 1440), 'day');
}
/** A length of time, for "waiting 12 min". */
export function since(at) {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return minutes < 1 ? t('just now') : minutes < 60 ? t`${minutes} min` : minutes < 1440 ? t`${Math.round(minutes / 60)} h` : t`${Math.round(minutes / 1440)} d`;
}
/** "3 files". Languages without plurals use the same words for both. */
export const plural = (n, one, many) => (n === 1 ? t(one, n) : t(many, n));

export const PRESENCE = { active: 'Here now', away: 'Away', offline: 'Offline' };
export const KINDS = {
  deploy: ['Deploy', 'rocket'], spend: ['Spend money', 'credit-card'], delete: ['Delete data', 'trash-2'], send: ['Contact people outside', 'mail'],
  access: ['Change access', 'key-round'], merge: ['Merge code', 'git-merge'], other: ['Something else', 'shield'],
};
export const TASK_STATUS = { assigned: 'To accept', open: 'In progress', stage: 'Stage done', review: 'Delivered', done: 'Done' };
export const day = (s) => new Date(`${s}T12:00`).toLocaleDateString(getLanguage(), { month: 'short', day: 'numeric' });
export const late = (b) => b.due && b.status !== 'done' && b.due < new Date().toLocaleDateString('sv');
/** The newest version of every file on a task. */
export const outputsOf = (id) => outputsBy().get(id) ?? [];
export const stepsOf = (id) => stepsBy().get(id) ?? [];

/** Keeps a fault in one part from freezing the whole window. */
export function Guard({ children }) {
  const [error, reset] = useErrorBoundary((err) => console.error(err));
  if (!error) return children;
  return html`<div class="empty" role="alert"><h3>This part could not be shown</h3><p>${tError(error.message)}</p><${Button} onClick=${reset}>Try again<//></div>`;
}

// ---- pieces ----------------------------------------------------------------

export const Icon = ({ name, size = 16 }) => html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: ICONS[name] }} />`;

const initials = (name, bot) => {
  if (bot) return [...name.replace(/^.*['’]s\s+/, '')].slice(0, 2).join('');
  const words = name.replace(/['’]s\b/g, '').split(/[\s-]+/).filter(Boolean);
  return ((words.length > 1 ? words[0][0] + words.at(-1)[0] : [...name].slice(0, 1).join('')) || '?').toUpperCase();
};

/** People are round, agents are square and share their owner's colour, everywhere in the app. */
export function Avatar({ id, name, size = 28, presence = true }) {
  const bot = isAgent(id);
  const m = !bot && member(id);
  const state = bot ? !String(id).includes('/') && agent(id)?.now.state : m?.presence;
  return html`<span class="avatar ${bot ? 'bot' : ''} tint${Number((bot ? agent(id)?.owner ?? id.split('/')[0] : id)?.slice(1) || 0) % 8}" style=${{ width: size, height: size, fontSize: Math.round(size * 0.42) }} data-letters=${initials(name ?? nameOf(id), bot)} aria-hidden="true">
    ${presence && state && html`<i class="dot ${state}" />`}
  </span>`;
}

export const Who = ({ id, size = 22 }) => html`<span class="who"><${Avatar} id=${id} size=${size} presence=${false} /><b>${You(id)}</b></span>`;

export function Faces({ ids, size = 24, label }) {
  if (!ids.length) return null;
  return html`<span class="faces" title=${ids.map(nameOf).join(', ')} role="img" aria-label="${label ?? ''} ${ids.map(nameOf).join(', ')}">${ids.slice(0, 5).map((id) => html`<${Avatar} key=${id} id=${id} size=${size} />`)}${ids.length > 5 && html`<small>+${ids.length - 5}</small>`}</span>`;
}

export function Button({ children, icon, kind = '', busyLabel, onClick, ...rest }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const click = async (e) => {
    if (busy) return;
    const work = onClick?.(e);
    if (!work?.then) return;
    setBusy(true);
    try { await work; } finally { if (alive.current) setBusy(false); }
  };
  return html`<button type="button" class="button ${kind}" aria-busy=${busy} onClick=${click} ...${rest}>${icon && html`<${Icon} name=${icon} />`}${children && html`<span>${busy && busyLabel ? busyLabel : children}</span>`}</button>`;
}
export const IconButton = ({ icon, label, onClick, ...rest }) => html`<button type="button" class="icon-button" aria-label=${label} title=${label} onClick=${onClick} ...${rest}><${Icon} name=${icon} /></button>`;
export const Keys = ({ children }) => html`<kbd>${typeof children === 'string' ? keysHere(children) : children}</kbd>`;

export function Field({ label, hint, children }) {
  return html`<label class="field"><span>${label}</span>${children}${hint && html`<small>${hint}</small>`}</label>`;
}

export function CopyBox({ value, label = 'Copy', kind = '' }) {
  const [done, setDone] = useState(false);
  const copy = async () => { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 2000); };
  return html`<div class="copy"><pre tabindex="0">${value}</pre><${Button} kind=${kind} icon=${done ? 'check' : 'copy'} onClick=${copy}>${done ? 'Copied' : label}<//></div>`;
}

/** A small menu that closes on Escape, on a click elsewhere, or after a choice. */
export function Menu({ trigger, label, children, align = 'left', up = false }) {
  const [open, setOpen] = useState(false);
  const root = useRef();
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!root.current?.contains(e.target)) setOpen(false); };
    const key = (e) => {
      if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('button')?.focus(); e.stopPropagation(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...root.current.querySelectorAll('[role=menuitem]')];
        const next = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
        items.at(next % items.length)?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return html`<div class="menu" ref=${root}>
    <button type="button" class="menu-trigger" aria-haspopup="menu" aria-expanded=${open} aria-label=${label} title=${label} onClick=${() => setOpen(!open)}>${trigger}</button>
    ${open && html`<div class="menu-list ${align} ${up ? 'up' : ''}" role="menu" onClick=${(e) => { if (e.target.closest('[role=menuitem]')) setOpen(false); }}>${children}</div>`}
  </div>`;
}
export const MenuItem = ({ icon, children, hint, onClick, checked, danger }) => html`<button type="button" role="menuitem" class="menu-item ${danger ? 'danger' : ''}" onClick=${onClick}>${icon && html`<${Icon} name=${icon} />`}<span>${children}</span>${hint && html`<small>${hint}</small>`}${checked && html`<${Icon} name="check" />`}</button>`;

/** Items that belong together, with their name above them. */
export const MenuGroup = ({ title, children }) => html`<div role="group" aria-label=${title}><p class="menu-head" aria-hidden="true">${title}</p>${children}</div>`;

/** Like a menu, for content that stays open while the person changes several things. */
export function Popover({ trigger, label, children, align = 'left', up = false, wide = false, onOpen }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ up });
  const root = useRef();
  /** Opens where there is room, so the first entries never end up outside the window. */
  const toggle = () => {
    const at = root.current.getBoundingClientRect();
    const above = at.top - 14, below = window.innerHeight - at.bottom - 14;
    const goUp = up && (above >= 320 || above >= below);
    if (!open) setPlace({ up: goUp, room: Math.max(160, Math.min(window.innerHeight / 2, goUp ? above : below)) });
    setOpen(!open);
  };
  useEffect(() => {
    if (!open) return undefined;
    onOpen?.();
    const away = (e) => { if (!root.current?.contains(e.target) && !e.target.closest?.('dialog')) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('button')?.focus(); e.stopPropagation(); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return html`<div class="menu" ref=${root}><button type="button" class="menu-trigger" aria-haspopup="dialog" aria-expanded=${open} aria-label=${label} title=${label} onClick=${toggle}>${trigger}</button>
    ${open && html`<div style=${place.room && { maxHeight: `${place.room}px` }} class="menu-list panel ${align} ${place.up ? 'up' : ''} ${wide ? 'wide' : ''}" role="dialog" aria-label=${label}>${typeof children === 'function' ? children(() => setOpen(false)) : children}</div>`}</div>`;
}

/** Picks a person (and optionally an agent). */
export function PersonMenu({ value, onPick, label, agents = false, none, align, children }) {
  const Row = (id) => html`<button type="button" role="menuitem" class="menu-item" key=${id} onClick=${() => onPick(id)}><${Avatar} id=${id} size=${22} /><span>${nameOf(id)}${isMe(id) ? ` (${t('you')})` : ''}</span>${value === id && html`<${Icon} name="check" />`}</button>`;
  return html`<${Menu} label=${label} align=${align} trigger=${children}>
    ${none && html`<${MenuItem} icon="circle" onClick=${() => onPick(null)}>${none}<//>`}
    ${app.state.members.map((m) => Row(m.id))}
    ${agents && html`<hr />${[...startable(), ...app.state.agents.filter((a) => !app.state.workers.some((w) => w.member === a.owner && w.product === a.client))].map((a) => Row(a.id))}`}
  <//>`;
}

export function Empty({ icon, title, children, action }) {
  return html`<div class="empty">${icon && html`<${Icon} name=${icon} size=${28} />`}<h3>${title}</h3><p>${children}</p>${action}</div>`;
}

/** What an agent is up to, in words. The dot repeats it in colour. */
export function agentLine(a) {
  const { state, on } = a.now;
  const what = { approval: 'approval', answer: 'an answer', agreement: 'agreement', review: 'a review', reply: 'a reply' }[a.now.for];
  if (state === 'waiting') return t`Waiting for ${on ? you(on) : t('someone')}: ${t(what)}`;
  if (state === 'quiet') return t`Quiet, last heard ${ago(a.now.heard)}`;
  return t({ new: 'Not connected yet', idle: 'Connected, no work yet', working: 'Working' }[state]);
}
