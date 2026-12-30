// The team's work on one screen, as a board, a list or a timeline. Cards can be dragged, moved with the keyboard or
// through a menu, several at a time, and every change can be undone.
import { html, t, plural, useState, useEffect, useRef, app, act, go, toast, openDialog, isMe, nameOf, You, you, task, runningOn, waitingOn, outputsOf, stepsOf,
  ago, day, late, TASK_STATUS, PRESENCE, Icon, Avatar, Button, IconButton, Menu, MenuGroup, MenuItem, Popover, Empty } from './ui.js';
import { tError } from './i18n.js';
import { Chip } from './work.js';

const STATUSES = ['assigned', 'open', 'stage', 'review', 'done'];
const STATUS_ICONS = { assigned: 'mail', open: 'circle-dot', stage: 'flag', review: 'package-check', done: 'circle-check' };
export const PRIORITIES = [[3, 'Urgent', 'siren'], [2, 'High', 'signal-high'], [1, 'Normal', 'signal-medium'], [0, 'Low', 'signal-low']];
const priorityOf = (b) => PRIORITIES.find(([n]) => n === (b.priority ?? 1));
const orderOf = (b) => b.order ?? -b.at;
const DAY = 86_400_000;

export const Status = ({ b }) => html`<span class="status-tag ${b.status}"><${Icon} name=${STATUS_ICONS[b.status]} size=${13} />${t(TASK_STATUS[b.status])}</span>`;
export const Priority = ({ b, always }) => { const [n, name, icon] = priorityOf(b); return (always || n !== 1) && html`<span class="priority p${n}" title=${t`Priority: ${t(name)}`}><${Icon} name=${icon} size=${14} />${always ? t(name) : html`<span class="only-read">${t(name)}</span>`}</span>`; };
const tint = (word) => [...word].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 997, 7) % 8;
export const Label = ({ name }) => html`<span class="label tint${tint(name)}">${name}</span>`;

export function Bar({ steps }) {
  const done = steps.filter((i) => i.status === 'done').length;
  return html`<div class="steps-bar" role="img" aria-label=${t`${done} of ${steps.length} steps done`}>${steps.map((i) => html`<i key=${i.id} class=${i.status} title=${i.text} />`)}</div>`;
}

/** What is happening on a task right now, or the last thing that came out of it. */
export function Now({ b }) {
  const run = runningOn(b.id).at(-1);
  if (run) return html`<p class="now"><i class="lamp working" /><span><b>${nameOf(run.by)}</b> ${run.live?.at(-1) ? tError(run.live.at(-1).title) : t('is working')}</span></p>`;
  const wait = waitingOn(b.id);
  if (wait) return html`<p class="now"><i class="lamp waiting" /><span>${t`Waiting for ${you(wait.for)}`}</span></p>`;
  const stage = b.status !== 'done' && app.state.stages.findLast((s) => s.brief === b.id);
  return stage && html`<p class="now"><${Icon} name="flag" size=${13} /><span>${stage.title}</span></p>`;
}

// ---- changing things ---------------------------------------------------------

/** Moves tasks and offers to undo it. `change` holds a status, a priority or a due date. */
async function change(ids, next, words) {
  const before = ids.map(task).filter(Boolean).map((b) => ({ id: b.id, status: b.status, order: orderOf(b), priority: b.priority ?? 1, due: b.due ?? '' }));
  const put = (id, c) => (c.status !== undefined || c.order !== undefined ? act('move', { id, status: c.status, order: c.order }) : act('edit', { id, ...c }));
  const done = await Promise.all(before.map((b) => put(b.id, next)));
  if (!done.some(Boolean)) return;
  const back = (b) => Object.fromEntries(Object.keys(next).map((k) => [k, b[k]]));
  toast(words, { label: t('Undo'), run: () => Promise.all(before.map((b) => put(b.id, back(b)))) });
}
const movedTo = (ids, status) => (ids.length === 1 ? t`Moved “${task(ids[0]).title}” to ${t(TASK_STATUS[status])}` : t`Moved ${ids.length} tasks to ${t(TASK_STATUS[status])}`);
const move = (ids, status, order) => change(ids.filter((id) => task(id).status !== 'assigned' || order !== undefined), { status, ...(order !== undefined && { order }) }, movedTo(ids, status));
const mayHand = (b) => isMe(b.lead) || isMe(b.by) || isMe(app.state.owner);

const MoveItems = ({ ids }) => STATUSES.slice(1).map((s) => html`<${MenuItem} key=${s} icon=${STATUS_ICONS[s]} checked=${ids.length === 1 && task(ids[0])?.status === s} onClick=${() => move(ids, s)}>${t(TASK_STATUS[s])}<//>`);
const PriorityItems = ({ ids }) => PRIORITIES.map(([n, name, icon]) => html`<${MenuItem} key=${n} icon=${icon} checked=${ids.length === 1 && (task(ids[0])?.priority ?? 1) === n} onClick=${() => change(ids, { priority: n }, t`Priority: ${t(name)}`)}>${t(name)}<//>`);

// ---- a card ------------------------------------------------------------------

function Card({ b, picked, onPick, onPeek, peeking, onDrag, dragging, anyPicked }) {
  const steps = stepsOf(b.id), files = outputsOf(b.id).filter((o) => o.kind === 'result').length;
  const waits = b.status === 'assigned';
  const key = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') { e.preventDefault(); go(`task/${b.id}`); }
    if (e.key === ' ') { e.preventDefault(); onPeek(b.id); }
    if (e.key === 'x') { e.preventDefault(); onPick(b.id); }
    if (e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key) && !waits) {
      const next = STATUSES[STATUSES.indexOf(b.status) + (e.key === 'ArrowRight' ? 1 : -1)];
      e.preventDefault();
      if (next && next !== 'assigned') { app.focusCard = { id: b.id, status: next }; move([b.id], next); }
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const column = e.currentTarget.closest('section'), cards = [...column.querySelectorAll('.card')], at = cards.indexOf(e.currentTarget);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { cards[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus(); return; }
      let side = column;
      do side = e.key === 'ArrowRight' ? side.nextElementSibling : side.previousElementSibling; while (side && !side.querySelector('.card'));
      const there = side?.querySelectorAll('.card');
      there?.[Math.min(at, there.length - 1)]?.focus();
    }
  };
  return html`<li class="card-row" data-id=${b.id}><article class="card ${picked ? 'picked' : ''} ${peeking ? 'peeking' : ''} ${dragging ? 'dragging' : ''}" tabindex="0" id="card-${b.id}" data-status=${b.status} aria-label=${`${b.title}, ${t(TASK_STATUS[b.status])}`} aria-keyshortcuts="Enter Space x Alt+ArrowLeft Alt+ArrowRight"
      draggable=${!waits} onDragStart=${(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.title); onDrag(b.id); }} onDragEnd=${() => onDrag(null)} onKeyDown=${key} onClick=${(e) => { if (e.target.closest('button, a, input, .menu')) return; if (e.metaKey || e.shiftKey || anyPicked) onPick(b.id); else onPeek(b.id); }}>
    <div class="card-top"><${Priority} b=${b} />${(b.labels ?? []).map((l) => html`<${Label} key=${l} name=${l} />`)}
      <span class="card-tools"><input type="checkbox" checked=${picked} aria-label="Select “${b.title}”" onChange=${() => onPick(b.id)} />
        <${Menu} align="right" label=${t`Actions for “${b.title}”`} trigger=${html`<${Icon} name="ellipsis" />`}><${MenuItem} icon="external-link" onClick=${() => go(`task/${b.id}`)}>Open<//>${!waits && html`<hr /><${MenuGroup} title=${t('Move to')}><${MoveItems} ids=${[b.id]} /><//>`}<hr /><${MenuGroup} title=${t('Priority')}><${PriorityItems} ids=${[b.id]} /><//>${mayHand(b) && b.status !== 'done' && html`<hr /><${MenuItem} icon="arrow-right-left" onClick=${() => openDialog('handover', { brief: b.id })}>Hand over…<//>`}<${MenuItem} icon="pencil" onClick=${() => openDialog('task', { id: b.id })}>Edit…<//><//></span></div>
    <h3 aria-level="3">${b.title}</h3>
    ${steps.length > 0 && html`<${Bar} steps=${steps} />`}
    <${Now} b=${b} />
    <p class="card-foot"><${Avatar} id=${b.lead} size=${20} presence=${false} /><span>${You(b.lead)}</span>${steps.length > 0 && html`<small>${steps.filter((i) => i.status === 'done').length}/${steps.length}</small>`}${files > 0 && html`<small><${Icon} name="file-text" size=${12} />${files}</small>`}${b.due && html`<small class="push ${late(b) ? 'late' : ''}"><${Icon} name=${late(b) ? 'circle-alert' : 'calendar'} size=${12} />${day(b.due)}${late(b) ? html`<span class="only-read">${t('overdue')}</span>` : ''}</small>`}</p></article></li>`;
}

// ---- columns -------------------------------------------------------------------

const HINTS = { assigned: 'Tasks you give to teammates wait here until they accept.', open: 'Nothing in progress.', stage: 'A task comes here when a part of it is ready to look at.', review: 'Finished work waits here for a last look.', done: 'Finished tasks end up here.' };

function QuickAdd({ body, name }) {
  const [open, setOpen] = useState(false);
  const add = async (e) => { e.preventDefault(); const f = e.target; const title = new FormData(f).get('title').trim(); if (title && await act('brief', { title: title.slice(0, 120), goal: title, ...body })) f.reset(); };
  if (!open) return html`<button type="button" class="quick-add" onClick=${() => setOpen(true)}><${Icon} name="plus" size=${15} />Add a task</button>`;
  return html`<form class="quick-form" onSubmit=${add}><input name="title" autofocus ref=${(el) => el?.focus()} maxlength="200" autocomplete="off" aria-label=${t`New task in ${name}`} placeholder="What needs to be done? Press Return" onKeyDown=${(e) => { if (e.key === 'Escape') setOpen(false); }} onBlur=${(e) => { if (!e.target.value) setOpen(false); }} /></form>`;
}

function Column({ c, list, view }) {
  const [over, setOver] = useState(null); // where a dragged card would land
  const [all, setAll] = useState(false);
  const box = useRef();
  const limit = c.id === 'done' && !all ? 12 : 200;
  const takes = view.dragging && c.drop && (c.id !== 'assigned');
  const place = (e) => {
    const rows = [...box.current.querySelectorAll('.card-row')].filter((r) => r.dataset.id !== view.dragging);
    const at = rows.findIndex((r) => { const x = r.getBoundingClientRect(); return e.clientY < x.top + x.height / 2; });
    return at < 0 ? rows.length : at;
  };
  const orderAt = (n) => { const others = list.filter((b) => b.id !== view.dragging).map(orderOf); return n === 0 ? (others[0] ?? 0) - 1000 : n >= others.length ? (others.at(-1) ?? 0) + 1000 : (others[n - 1] + others[n]) / 2; };
  const drop = (e) => { e.preventDefault(); const n = place(e); setOver(null); if (view.dragging) c.drop(view.dragging, orderAt(n)); };
  return html`<section class="column ${takes ? 'takes' : ''} ${over !== null ? 'over' : ''} ${view.folded.includes(c.id) ? 'folded' : ''}" aria-label=${c.name} onDragOver=${(e) => { if (!takes) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; const n = place(e); if (n !== over) setOver(n); }} onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }} onDrop=${takes ? drop : undefined}>
    <h2>${view.folded.includes(c.id) ? html`<button type="button" class="unfold" aria-label=${t`Show ${c.name}`} title=${t`Show ${c.name}`} onClick=${() => view.fold(c.id)}><span>${c.head}</span><small>${list.length}</small></button>`
      : html`${c.head}<small>${list.length}</small><${IconButton} icon="chevron-down" label=${t`Fold ${c.name}`} onClick=${() => view.fold(c.id)} />`}</h2>
    ${!view.folded.includes(c.id) && html`<ul ref=${box}>${list.slice(0, limit).map((b, n) => html`${over === n && html`<li class="landing" aria-hidden="true" />`}<${Card} key=${b.id} b=${b} picked=${view.picked.has(b.id)} anyPicked=${view.picked.size > 0} onPick=${view.pick} onPeek=${view.setPeek} peeking=${view.peek === b.id} dragging=${view.dragging === b.id} onDrag=${view.setDragging} />`)}${over !== null && over >= list.filter((b) => b.id !== view.dragging).length && html`<li class="landing" aria-hidden="true" />`}</ul>
      ${list.length > limit && html`<button type="button" class="quick-add" onClick=${() => setAll(true)}>${t`Show ${list.length - limit} more`}</button>`}
      ${!list.length && over === null && html`<p class="column-empty">${view.filtered ? t('Nothing here fits the filter.') : c.hint}</p>`}
      ${c.add && html`<${QuickAdd} body=${c.add} name=${c.name} />`}`}</section>`;
}

/** The columns for the way the person wants to see things. Each says what dropping a card on it means. */
function columnsBy(group) {
  if (group === 'person') return [...app.state.members].sort((a, b) => isMe(b.id) - isMe(a.id)).map((m) => ({ id: m.id, name: m.name, test: (b) => b.lead === m.id, head: html`<${Avatar} id=${m.id} size=${22} /><span>${m.name}</span>`, hint: t('No open tasks.'), add: { lead: m.id },
    drop: (id) => { const b = task(id); if (b.lead === m.id) return; if (!mayHand(b)) toast(t`Only ${nameOf(b.lead)}, who leads this task, can hand it over.`); else openDialog('handover', { brief: id, to: m.id }); } }));
  if (group === 'priority') return PRIORITIES.map(([n, name, icon]) => ({ id: `p${n}`, name: t(name), test: (b) => (b.priority ?? 1) === n, head: html`<span class="priority p${n}"><${Icon} name=${icon} size=${15} />${t(name)}</span>`, hint: t('No open tasks.'), add: { priority: n }, drop: (id) => change([id], { priority: n }, t`Priority: ${t(name)}`) }));
  // Without teammates nobody can accept anything, so that column would only take up room.
  return STATUSES.filter((s) => s !== 'assigned' || app.state.members.length > 1 || app.state.briefs.some((b) => b.status === 'assigned')).map((s) => ({ id: s, name: t(TASK_STATUS[s]), test: (b) => b.status === s, head: html`<${Status} b=${{ status: s }} />`, hint: t(HINTS[s]), add: s === 'open' ? {} : null, drop: (id, order) => (task(id).status === s ? act('move', { id, order }) : move([id], s, order)) }));
}

// ---- list and timeline -----------------------------------------------------------

function List({ rows, view }) {
  const [sort, setSort] = useState(['status', 1]);
  const value = { title: (b) => b.title.toLowerCase(), status: (b) => STATUSES.indexOf(b.status), lead: (b) => nameOf(b.lead).toLowerCase(), due: (b) => b.due || '9999', priority: (b) => -(b.priority ?? 1), changed: (b) => -lastChange(b) };
  const sorted = [...rows].sort((a, b) => { const [x, y] = [value[sort[0]](a), value[sort[0]](b)]; return (x < y ? -1 : x > y ? 1 : orderOf(a) - orderOf(b)) * sort[1]; });
  const Head = ([key, name]) => html`<th scope="col" aria-sort=${sort[0] === key ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none'}><button type="button" onClick=${() => setSort([key, sort[0] === key ? -sort[1] : 1])}>${t(name)}${sort[0] === key && html`<${Icon} name="chevron-down" size=${13} />`}</button></th>`;
  return html`<div class="scroll table-view" tabindex="0" role="region" aria-label="Tasks as a list"><table><thead><tr><th scope="col"><span class="only-read">Select</span></th>${[['title', 'Task'], ['status', 'Status'], ['lead', 'Lead'], ['priority', 'Priority'], ['due', 'Due']].map(Head)}<th scope="col">Now</th>${Head(['changed', 'Changed'])}</tr></thead>
    <tbody>${sorted.map((b) => html`<tr key=${b.id} class=${`${view.picked.has(b.id) ? 'picked' : ''} ${view.peek === b.id ? 'peeking' : ''}`} onClick=${(e) => { if (!e.target.closest('a, input, button')) view.setPeek(b.id); }}>
      <td><input type="checkbox" checked=${view.picked.has(b.id)} aria-label="Select “${b.title}”" onChange=${() => view.pick(b.id)} /></td><td class="wide-cell"><a href="#task/${b.id}">${b.title}</a>${(b.labels ?? []).map((l) => html`<${Label} key=${l} name=${l} />`)}</td><td><${Status} b=${b} /></td>
      <td><span class="who"><${Avatar} id=${b.lead} size=${20} presence=${false} />${You(b.lead)}</span></td><td><${Priority} b=${b} always /></td><td class=${late(b) ? 'late' : ''}>${b.due ? day(b.due) : ''}</td><td><${Now} b=${b} /></td><td><time>${ago(lastChange(b))}</time></td></tr>`)}</tbody></table></div>`;
}
const lastChange = (b) => Math.max(b.at, ...app.state.runs.filter((r) => r.brief === b.id).map((r) => r.endedAt ?? r.at), ...app.state.comments.filter((n) => n.brief === b.id).map((n) => n.at));

function Timeline({ rows, view }) {
  const box = useRef();
  const today = new Date().setHours(0, 0, 0, 0);
  const end = (b) => (b.due ? new Date(`${b.due}T00:00`).getTime() + DAY : Math.max(today + DAY, b.at + DAY));
  const from = Math.min(today - 7 * DAY, ...rows.map((b) => new Date(b.at).setHours(0, 0, 0, 0)));
  const start = Math.max(from, today - 60 * DAY);
  const until = Math.max(today + 28 * DAY, ...rows.map(end));
  const days = Math.min(400, Math.round((until - start) / DAY));
  const W = 30;
  const x = (ms) => Math.max(0, ((ms - start) / DAY) * W);
  useEffect(() => { box.current?.scrollTo({ left: x(today) - 180 }); }, []);
  const weeks = Array.from({ length: days }, (_, n) => new Date(start + n * DAY + DAY / 2)).map((d, n) => [d, n]).filter(([d, n]) => d.getDay() === 1 || n === 0);
  const fmt = (d) => d.toLocaleDateString(document.documentElement.lang || 'en', { month: 'short', day: 'numeric' });
  return html`<div class="scroll timeline-view" ref=${box} tabindex="0" role="region" aria-label="Tasks on a timeline"><div class="tl" style=${{ width: 210 + days * W }}>
    <div class="tl-head">${weeks.map(([d, n]) => html`<span key=${n} style=${{ left: 210 + n * W }}>${fmt(d)}</span>`)}</div>
    <i class="tl-today" style=${{ left: 210 + x(today) + W / 2 }} />
    <ul>${[...rows].sort((a, b) => end(a) - end(b)).map((b) => { const l = x(Math.max(b.at, start)), w = Math.max(W, x(end(b)) - l); return html`<li key=${b.id}><a class="tl-name" href="#task/${b.id}"><${Avatar} id=${b.lead} size=${20} presence=${false} /><span>${b.title}</span></a>
      <button type="button" class="tl-bar ${b.status} ${w < 74 ? 'short' : ''} ${b.due ? '' : 'open-end'} ${late(b) ? 'is-late' : ''}" style=${{ left: 210 + l, width: w }} onClick=${() => view.setPeek(b.id)} aria-label=${`${b.title}, ${t(TASK_STATUS[b.status])}${`, ${b.due ? day(b.due) : t('no date')}`}`}>${late(b) && html`<${Icon} name="circle-alert" size=${13} />`}<span>${b.due ? day(b.due) : t('no date')}</span></button></li>`; })}</ul></div></div>`;
}

// ---- a look at a task without leaving the board --------------------------------------

function Peek({ b, onClose }) {
  const steps = stepsOf(b.id), files = outputsOf(b.id).filter((o) => o.kind === 'result');
  const last = app.state.comments.findLast((n) => n.brief === b.id);
  const root = useRef();
  useEffect(() => { const key = (e) => { if (e.key === 'Escape' && !app.dialog) onClose(); }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, []);
  return html`<aside class="peek scroll" ref=${root} aria-label=${b.title}><header><${Status} b=${b} /><${Priority} b=${b} always /><span class="push"><${IconButton} icon="x" label="Close" onClick=${onClose} /></span></header>
    <h2>${b.title}</h2>${b.goal !== b.title && html`<p class="peek-goal">${b.goal}</p>`}
    <dl class="facts"><div><dt>Lead</dt><dd><span class="who"><${Avatar} id=${b.lead} size=${20} />${You(b.lead)}</span></dd></div>
      <div><dt>Due</dt><dd><input type="date" class="date" aria-label="Due date" value=${b.due ?? ''} disabled=${b.status === 'done'} onChange=${(e) => change([b.id], { due: e.target.value }, e.target.value ? t`Due ${day(e.target.value)}` : t('No due date'))} />${late(b) ? html` <span class="late">${t('overdue')}</span>` : ''}</dd></div>
      ${b.labels?.length > 0 && html`<div><dt>Labels</dt><dd class="labels">${b.labels.map((l) => html`<${Label} key=${l} name=${l} />`)}</dd></div>`}</dl>
    <${Now} b=${b} />
    ${steps.length > 0 && html`<section><h3>Steps</h3><ol class="peek-steps">${steps.map((i) => html`<li key=${i.id} class=${i.status}><${Icon} name=${{ done: 'circle-check', doing: 'circle-dot', blocked: 'circle-alert', todo: 'circle' }[i.status]} size=${16} /><span>${i.text}</span>${i.owner && html`<${Avatar} id=${i.owner} size=${18} presence=${false} />`}</li>`)}</ol></section>`}
    ${files.length > 0 && html`<section><h3>Files</h3><div class="made">${files.slice(-6).map((o) => html`<${Chip} key=${o.id} id=${o.id} />`)}</div></section>`}
    ${last && html`<section><h3>Last message</h3><p class="peek-last"><b>${You(last.by)}</b> <time>${ago(last.at)}</time><br />${last.text.replace(/[#*`|]/g, '').slice(0, 260)}</p></section>`}
    <footer><${Button} kind="primary" onClick=${() => go(`task/${b.id}`)}>Open task<//>${b.status !== 'done' && mayHand(b) && html`<${Button} icon="arrow-right-left" onClick=${() => openDialog('handover', { brief: b.id })}>Hand over<//>`}</footer></aside>`;
}

// ---- the page --------------------------------------------------------------------

const saved = () => { try { return JSON.parse(localStorage.getItem('aiteam-board')) ?? {}; } catch { return {}; } };
const EMPTY = { find: '', person: null, priority: null, label: null, quick: null };

export function BoardView() {
  const s = app.state;
  const [prefs, setPrefs] = useState(() => ({ look: 'board', group: 'status', folded: [], ...(typeof saved() === 'object' ? saved() : {}) }));
  const [f, setF] = useState(EMPTY);
  const [picked, setPicked] = useState(new Set());
  const [peek, setPeek] = useState(null);
  const [dragging, setDragging] = useState(null);
  const set = (next) => { const all = { ...prefs, ...next }; setPrefs(all); localStorage.setItem('aiteam-board', JSON.stringify(all)); };
  // A card that was moved with the keyboard is drawn anew in its next column, and the focus follows it there.
  useEffect(() => { const c = app.focusCard, el = c && document.getElementById(`card-${c.id}`); if (el?.dataset.status === c?.status && el) { el.focus(); app.focusCard = null; } });
  const mine = (b) => { const w = waitingOn(b.id); return w && isMe(w.for); };
  const quick = { late: (b) => late(b), mine, working: (b) => runningOn(b.id).length > 0 };
  const words = f.find.toLowerCase();
  const fits = (b) => (!words || `${b.title} ${b.goal} ${(b.labels ?? []).join(' ')}`.toLowerCase().includes(words)) && (!f.person || b.lead === f.person || stepsOf(b.id).some((i) => i.owner && (i.owner === f.person || i.owner.startsWith(`${f.person}/`)))) && (f.priority === null || (b.priority ?? 1) === f.priority) && (!f.label || b.labels?.includes(f.label)) && (!f.quick || quick[f.quick](b));
  const filtered = Boolean(words || f.person || f.priority !== null || f.label || f.quick);
  const rows = s.briefs.filter(fits).reverse().sort((a, b) => orderOf(a) - orderOf(b));
  const open = s.briefs.filter((b) => b.status !== 'done');
  const counts = { late: open.filter(late).length, mine: open.filter(mine).length, working: open.filter(quick.working).length };
  const labels = [...new Set(s.briefs.flatMap((b) => b.labels ?? []))].sort();
  const pick = (id) => { const next = new Set(picked); if (!next.delete(id)) next.add(id); setPicked(next); };
  const ids = [...picked].filter((id) => task(id));
  const view = { picked, pick, peek, setPeek: (id) => setPeek(id === peek ? null : id), dragging, setDragging, folded: prefs.folded, fold: (id) => set({ folded: prefs.folded.includes(id) ? prefs.folded.filter((x) => x !== id) : [...prefs.folded, id] }), filtered };
  const columns = columnsBy(prefs.group);
  const shown = prefs.group === 'status' ? rows : rows.filter((b) => b.status !== 'done');
  const Quick = ([key, icon, words1]) => counts[key] > 0 && html`<button type="button" class="pick quick ${key}" key=${key} aria-pressed=${f.quick === key} onClick=${() => setF({ ...f, quick: f.quick === key ? null : key })}><${Icon} name=${icon} size=${14} />${words1}</button>`;
  const LOOKS = [['board', 'square-kanban', 'Board'], ['list', 'rows-3', 'List'], ['time', 'calendar-days', 'Timeline']];
  const peeked = peek && task(peek);
  return html`<header class="bar"><h1>Board</h1>
      <div class="bar-end"><div class="tabs" role="group" aria-label="View">${LOOKS.map(([k, icon, name]) => html`<button type="button" key=${k} aria-pressed=${prefs.look === k} onClick=${() => set({ look: k })}><${Icon} name=${icon} size=${15} /><span>${t(name)}</span></button>`)}</div>
        <${Button} kind="primary" icon="plus" onClick=${() => go('new')}>New task<//></div></header>
    ${!s.briefs.length ? html`<div class="scroll"><${Empty} icon="square-kanban" title="No tasks yet" action=${html`<${Button} kind="primary" icon="plus" onClick=${() => go('new')}>New task<//>`}>Every task of the team appears here, with its progress and its latest result.<//></div>` : html`
    <div class="board-tools"><label class="find"><${Icon} name="search" size=${15} /><input type="search" aria-label="Find tasks" placeholder="Find tasks…" value=${f.find} onInput=${(e) => setF({ ...f, find: e.target.value })} /></label>
      ${Quick(['mine', 'hand', plural(counts.mine, '{0} waits for you', '{0} wait for you')])}${Quick(['late', 'circle-alert', t`${counts.late} overdue`])}${Quick(['working', 'zap', t`${counts.working} working now`])}
      <span class="push">${filtered && html`<button type="button" class="text-button" onClick=${() => setF(EMPTY)}>Clear filter</button>`}
        <${Popover} align="right" label="Filter tasks" trigger=${html`<${Icon} name="list-filter" size=${15} /><span>Filter</span>${[f.person, f.priority, f.label].filter((x) => x !== null).length > 0 && html`<b class="count">${[f.person, f.priority, f.label].filter((x) => x !== null).length}</b>`}`}>
          <label class="field"><span>Person</span><select value=${f.person ?? ''} onChange=${(e) => setF({ ...f, person: e.target.value || null })}><option value="">Everyone</option>${s.members.map((m) => html`<option value=${m.id}>${m.name}</option>`)}</select></label>
          <label class="field"><span>Priority</span><select value=${f.priority ?? ''} onChange=${(e) => setF({ ...f, priority: e.target.value === '' ? null : Number(e.target.value) })}><option value="">Any</option>${PRIORITIES.map(([n, name]) => html`<option value=${n}>${t(name)}</option>`)}</select></label>
          ${labels.length > 0 && html`<label class="field"><span>Label</span><select value=${f.label ?? ''} onChange=${(e) => setF({ ...f, label: e.target.value || null })}><option value="">Any</option>${labels.map((l) => html`<option value=${l}>${l}</option>`)}</select></label>`}<//>
        ${prefs.look === 'board' && html`<label class="group-by"><span>Columns</span><select value=${prefs.group} onChange=${(e) => set({ group: e.target.value })}>${[['status', 'Status'], ['person', 'Person'], ['priority', 'Priority']].map(([k, name]) => html`<option value=${k}>${t(name)}</option>`)}</select></label>`}</span></div>
    <div class="board-body ${peeked ? 'with-peek' : ''}">
      ${prefs.look === 'list' ? html`<${List} rows=${rows} view=${view} />` : prefs.look === 'time' ? html`<${Timeline} rows=${rows.filter((b) => b.status !== 'done')} view=${view} />`
        : html`<div class="board" style=${{ '--columns': columns.map((c) => (prefs.folded.includes(c.id) ? '46px' : columns.length > 3 ? 'minmax(178px, 1fr)' : 'minmax(178px, 400px)')).join(' ') }}>${columns.map((c) => html`<${Column} key=${c.id} c=${c} list=${shown.filter(c.test)} view=${view} />`)}</div>`}
      ${peeked && html`<${Peek} key=${peeked.id} b=${peeked} onClose=${() => { setPeek(null); document.getElementById(`card-${peeked.id}`)?.focus(); }} />`}</div>
    ${ids.length > 0 && html`<div class="bulk" role="toolbar" aria-label="Selected tasks"><b>${plural(ids.length, '{0} selected', '{0} selected')}</b>
      <${Menu} up label=${`${t('Move to')} (${ids.length})`} trigger=${html`<${Icon} name="move-right" size=${15} /><span>Move to</span>`}><${MoveItems} ids=${ids} /><//><${Menu} up label=${`${t('Priority')} (${ids.length})`} trigger=${html`<${Icon} name="signal-high" size=${15} /><span>Priority</span>`}><${PriorityItems} ids=${ids} /><//>
      <${IconButton} icon="x" label="Clear the selection" onClick=${() => setPicked(new Set())} /></div>`}`}`;
}

/** Each person with what they lead, for the team page. */
export function Load() {
  const s = app.state;
  return html`<section><h2>Who has how much</h2><ul class="load">${s.members.map((m) => { const mineNow = s.briefs.filter((b) => b.lead === m.id && b.status !== 'done'); const lateNow = mineNow.filter(late).length; return html`<li key=${m.id}><${Avatar} id=${m.id} size=${24} /><span>${m.name}<small>${t(PRESENCE[m.presence])}</small></span><div class="load-bar" aria-hidden="true">${mineNow.slice(0, 12).map((b) => html`<i key=${b.id} class=${late(b) ? 'late' : b.status} />`)}</div><small>${plural(mineNow.length, '{0} open task', '{0} open tasks')}${lateNow > 0 ? `, ${t`${lateNow} overdue`}` : ''}</small></li>`; })}</ul></section>`;
}
