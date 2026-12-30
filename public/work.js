// How work moves: the board, a task's workflow, the record of how it was done, handing over, and the pool of agents.
import { html, useState, useEffect, useRef, native, app, act, api, getToken, go, toast, openDialog, closeDialog, isAgent, isMe, nameOf, You, you, member, agent, task, startable, requests, outputsOf, stepsOf,
  ago, day, late, TASK_STATUS, PRESENCE, Icon, Avatar, Button, IconButton, Field, Menu, MenuItem, Empty } from './ui.js';
import { Markdown } from './markdown.js';

const live = (b) => app.state.runs.filter((r) => r.brief === b && r.status === 'running');
const minutes = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- files -----------------------------------------------------------------

const ICON_OF = [[/\.(png|jpe?g|gif|webp|svg|heic)$/i, 'image'], [/\.(pptx?|key)$/i, 'presentation'], [/\.(xlsx?|csv|numbers)$/i, 'table-2']];
export const fileIcon = (name) => ICON_OF.find(([test]) => test.test(name))?.[1] ?? 'file-text';

/** Shows a file from the team: QuickLook in the Mac app, a download elsewhere. */
export async function look(o) {
  try {
    if (native && !app.state.info.demo) return await native.previewShared({ id: o.id, name: o.name });
    const res = await fetch(`/api/file/${o.id}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error((await res.json()).error);
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: o.name.split('/').pop() });
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (err) { toast(err.message); }
  return undefined;
}
export const Chip = ({ id }) => {
  const o = app.state.outputs.find((x) => x.id === id);
  return o && html`<button type="button" class="file-chip" title="Look at ${o.name}" onClick=${() => look(o)}><${Icon} name=${fileIcon(o.name)} size=${16} /><span>${o.name.split('/').pop()}</span>${o.version > 1 && html`<small>v${o.version}</small>`}</button>`;
};
const Chips = ({ ids }) => ids?.length > 0 && html`<div class="made">${ids.map((id) => html`<${Chip} key=${id} id=${id} />`)}</div>`;

// ---- the board -------------------------------------------------------------

const COLUMNS = ['assigned', 'open', 'stage', 'review', 'done'];
export const Status = ({ b }) => html`<span class="status-tag ${b.status}">${TASK_STATUS[b.status]}</span>`;

function Bar({ steps }) {
  const done = steps.filter((i) => i.status === 'done').length;
  return html`<div class="steps-bar" role="img" aria-label="${done} of ${steps.length} steps done">${steps.map((i) => html`<i key=${i.id} class=${i.status} title="${i.text}" />`)}</div>`;
}

/** What is happening on a task right now, or the last thing that came out of it. */
function Now({ b }) {
  const run = live(b.id).at(-1);
  if (run) return html`<p class="now"><i class="lamp working" /><span><b>${nameOf(run.by)}</b> ${run.live?.at(-1)?.title ?? 'is working'}</span></p>`;
  const wait = requests().find((x) => x.brief === b.id && x.id[0] !== 'p');
  if (wait) return html`<p class="now"><i class="lamp waiting" /><span>Waiting for <b>${you(wait.for)}</b></span></p>`;
  const stage = app.state.stages.findLast((s) => s.brief === b.id);
  return stage && html`<p class="now"><${Icon} name="flag" size=${13} /><span>${stage.title}</span></p>`;
}

function Card({ b }) {
  const steps = stepsOf(b.id), files = outputsOf(b.id).filter((o) => o.kind === 'result').length;
  return html`<li><a class="card" href="#task/${b.id}"><h3>${b.title}</h3>
    ${steps.length > 0 && html`<${Bar} steps=${steps} />`}
    <${Now} b=${b} />
    <p class="card-foot"><${Avatar} id=${b.lead} size=${20} presence=${false} /><span>${You(b.lead)}</span>${steps.length > 0 && html`<small>${steps.filter((i) => i.status === 'done').length}/${steps.length} steps</small>`}${files > 0 && html`<small>${plural(files, 'file')}</small>`}${b.due && html`<small class=${late(b) ? 'late' : ''}><${Icon} name="calendar" size=${12} /> ${day(b.due)}</small>`}</p></a></li>`;
}

function PersonBoard({ m }) {
  const s = app.state;
  const leads = s.briefs.filter((b) => b.lead === m.id && b.status !== 'done');
  const parts = s.items.filter((i) => i.owner && (i.owner === m.id || i.owner.startsWith(`${m.id}/`)) && i.status !== 'done' && task(i.brief)?.status !== 'done' && task(i.brief)?.lead !== m.id);
  const done = s.briefs.filter((b) => b.lead === m.id && b.status === 'done').length;
  return html`<li class="person-board"><div class="person-who"><${Avatar} id=${m.id} size=${36} /><div><h3 aria-level="2">${m.name}${isMe(m.id) && html`<small> (you)</small>`}</h3><p class="presence ${m.presence}">${PRESENCE[m.presence]}</p><small>${plural(leads.length, 'open task')}, ${done} done</small></div></div>
    <ul class="lanes">${leads.map((b) => { const steps = stepsOf(b.id); return html`<li key=${b.id}><a href="#task/${b.id}"><span class="lane-title">${b.title}</span><${Status} b=${b} />${steps.length ? html`<${Bar} steps=${steps} />` : html`<span />`}<${Now} b=${b} />${b.due ? html`<small class=${late(b) ? 'late' : ''}>${day(b.due)}</small>` : html`<span />`}</a></li>`; })}
      ${parts.map((i) => html`<li key=${i.id}><a href="#task/${i.brief}/flow"><span class="lane-title">${i.text}</span><span class="status-tag ${i.status === 'doing' ? 'open' : i.status === 'blocked' ? 'review' : 'assigned'}">${{ doing: 'In progress', blocked: 'Stuck', todo: i.ready ? 'Ready' : 'Waiting' }[i.status]}</span><small class="soft">Step in ${task(i.brief).title}</small></a></li>`)}
      ${!leads.length && !parts.length && html`<li class="soft">Nothing open.</li>`}</ul></li>`;
}

export function BoardView() {
  const [by, setBy] = useState(localStorage.getItem('aiteam-board') ?? 'status');
  const s = app.state;
  const pick = (v) => { setBy(v); localStorage.setItem('aiteam-board', v); };
  const working = s.runs.filter((r) => r.status === 'running').length;
  const open = s.briefs.filter((b) => b.status !== 'done');
  return html`<header class="bar"><h1>Board</h1><div class="bar-end"><span class="soft">${plural(open.length, 'open task')}${working > 0 ? `, ${plural(working, 'agent')} working now` : ''}</span>
      <div class="tabs" role="tablist"><button type="button" role="tab" aria-selected=${by === 'status'} onClick=${() => pick('status')}>By status</button><button type="button" role="tab" aria-selected=${by === 'person'} onClick=${() => pick('person')}>By person</button></div></div></header>
    ${!s.briefs.length ? html`<div class="scroll"><${Empty} icon="square-kanban" title="No tasks yet" action=${html`<${Button} kind="primary" icon="plus" onClick=${() => go('new')}>New task<//>`}>Every task of the team appears here with its progress and latest result.<//></div>`
      : by === 'status' ? html`<div class="board" tabindex="0" role="group" aria-label="Tasks by status">${COLUMNS.map((c) => { const list = s.briefs.filter((b) => b.status === c).reverse(); return html`<section key=${c} aria-label=${TASK_STATUS[c]}><h2><${Status} b=${{ status: c }} /><small>${list.length}</small></h2><ul>${list.slice(0, c === 'done' ? 12 : 100).map((b) => html`<${Card} key=${b.id} b=${b} />`)}</ul></section>`; })}</div>`
        : html`<ul class="scroll people-board">${[...s.members].sort((a, b) => isMe(b.id) - isMe(a.id)).map((m) => html`<${PersonBoard} key=${m.id} m=${m} />`)}</ul>`}`;
}

// ---- workflow --------------------------------------------------------------

const mark = (i) => ({ done: 'circle-check', doing: 'circle-dot', blocked: 'circle-help', todo: 'circle' }[i.status]);
const state = (i) => (i.status === 'todo' ? (i.ready ? 'Ready to start' : i.redo ? 'Sent back' : 'Waiting') : { doing: 'In progress', blocked: 'Stuck', done: 'Done' }[i.status]);

/** Steps in columns: each one stands to the right of everything it waits for. */
export function layers(steps) {
  const depth = new Map();
  for (const i of steps) depth.set(i.id, Math.max(0, ...(i.after ?? []).filter((a) => depth.has(a)).map((a) => depth.get(a) + 1)));
  const out = [];
  for (const i of steps) (out[depth.get(i.id)] ??= []).push(i);
  return out;
}

function Graph({ b, steps }) {
  const box = useRef();
  const [lines, setLines] = useState({ paths: [], w: 0, h: 0 });
  const shape = steps.map((i) => `${i.id}${i.after}${i.status}${i.result?.length}${i.problem}`).join();
  useEffect(() => {
    const draw = () => {
      const root = box.current;
      if (!root) return;
      const at = root.getBoundingClientRect();
      const spot = (id) => root.querySelector(`[data-step="${id}"]`)?.getBoundingClientRect();
      const paths = steps.flatMap((i) => (i.after ?? []).map((a) => {
        const f = spot(a), t = spot(i.id);
        if (!f || !t) return null;
        const x1 = f.right - at.left, y1 = f.top - at.top + 26, x2 = t.left - at.left, y2 = t.top - at.top + 26, mid = Math.max(18, (x2 - x1) / 2);
        return { key: `${a}-${i.id}`, d: `M${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}`, on: steps.find((x) => x.id === a)?.status === 'done' };
      })).filter(Boolean);
      setLines({ paths, w: root.scrollWidth, h: root.scrollHeight });
    };
    draw();
    const watch = new ResizeObserver(draw);
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [shape]);
  return html`<div class="graph-scroll" tabindex="0" role="group" aria-label="Workflow"><div class="graph" ref=${box}><svg width=${lines.w} height=${lines.h} aria-hidden="true">${lines.paths.map((p) => html`<path key=${p.key} d=${p.d} class=${p.on ? 'on' : ''} />`)}</svg>
    ${layers(steps).map((col, n) => html`<ol key=${n} class="graph-col">${col.map((i) => html`<${Step} key=${i.id} b=${b} i=${i} />`)}</ol>`)}</div></div>`;
}

function Step({ b, i }) {
  const theirs = !isAgent(i.owner);
  const checked = i.kind === 'check' && app.state.items.find((x) => x.id === i.after?.at(-1));
  const run = app.state.runs.findLast((r) => r.item === i.id);
  const files = app.state.stages.findLast((s) => s.item === i.id)?.outputs;
  return html`<li class="step ${i.status} ${i.ready ? 'ready' : ''}" data-step=${i.id}><h3 aria-level="2"><${Icon} name=${mark(i)} size=${18} /><span>${i.text}</span></h3>
    <p class="step-who">${i.owner ? html`<${Avatar} id=${i.owner} size=${20} presence=${false} /><span>${You(i.owner)}</span>` : html`<span class="soft">Nobody yet</span>`}<small>${state(i)}</small></p>
    ${checked && html`<p class="soft small">Checks “${checked.text}” and can send it back${i.rounds > 0 ? `. Sent back ${i.rounds === 1 ? 'once' : `${i.rounds} times`} so far` : ''}</p>`}
    ${run?.status === 'running' && html`<p class="now"><i class="lamp working" /><span>${run.live?.at(-1)?.title ?? 'Working'}</span></p>`}
    ${i.status === 'blocked' && html`<p class="notice">${i.problem}</p>`}
    ${i.result && i.status !== 'todo' && html`<details><summary>Result</summary><${Markdown} text=${i.result} level=${3} scrolls /></details>`}
    ${i.status === 'done' && html`<${Chips} ids=${files} />`}
    ${b.status !== 'done' && html`<${StepActions} b=${b} i=${i} mine=${theirs && (isMe(i.owner) || (!i.owner && isMe(b.lead)))} />`}</li>`;
}

/** What a person can do about a step: finish their own, or help one that is stuck. */
export function StepActions({ b, i, mine, note = '' }) {
  const id = i.step ?? i.id;
  const finish = async (verdict) => {
    if (verdict === 'redo' && !note) return openDialog('step', { id, verdict });
    if (await act('step-done', { id, result: note, verdict })) { toast(verdict === 'redo' ? 'Sent back' : 'Step done'); return true; }
    return undefined;
  };
  const stuck = i.status === 'blocked';
  if (!stuck && !(mine && i.ready !== false && b.flow === 'running')) return null;
  return html`<div class="step-actions">
    ${i.kind === 'check' ? html`<${Button} kind="small primary" onClick=${() => finish('pass')}>Passes<//><${Button} kind="small" onClick=${() => finish('redo')}>Send back<//>`
      : html`${mine && html`<${Button} kind="small primary" onClick=${() => (note ? finish() : openDialog('step', { id }))}>Finish<//>`}`}
    ${stuck && html`<${Button} kind="small ${i.kind === 'check' || mine ? '' : 'primary'}" icon="rotate-ccw" onClick=${() => act('step-retry', { id })}>Try again<//>
      <${Menu} label="Give to… someone else" trigger=${html`<span>Give to…</span><${Icon} name="chevron-down" size=${13} />`}>${[...app.state.members.map((m) => m.id), ...startable().map((w) => w.id)].map((to) => html`<${MenuItem} key=${to} onClick=${() => act('step-retry', { id, owner: to })}><${Avatar} id=${to} size=${20} presence=${false} />${You(to)}<//>`)}<//>`}</div>`;
}

export function StepDialog({ id, verdict }) {
  const i = app.state.items.find((x) => x.id === id);
  const send = async (e) => { e.preventDefault(); const result = new FormData(e.target).get('result'); if (await act('step-done', { id, result, verdict: verdict ?? (i.kind === 'check' ? 'pass' : undefined) })) closeDialog(); };
  return html`<h2>${verdict === 'redo' ? 'What has to change?' : i.text}</h2>${i.how && !verdict && html`<p>${i.how}</p>`}<form onSubmit=${send}>
    <${Field} label=${verdict === 'redo' ? 'Your notes' : 'Result (optional)'} hint=${verdict === 'redo' ? 'Whoever does the step again gets this.' : 'The next step gets this. Add files in the conversation.'}><textarea name="result" rows="4" maxlength="8000" required=${verdict === 'redo'} autofocus /><//>
    <footer><button class="button primary" type="submit"><span>${verdict === 'redo' ? 'Send back' : 'Finish step'}</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

const READY_MADE = [
  { id: 'check', name: 'Write, then check', about: 'One writes, another one checks and can send it back.', steps: [{ text: 'Write the first complete version', kind: 'work', after: [] }, { text: 'Check facts, numbers and wording', kind: 'check', after: [1], other: true }] },
  { id: 'research', name: 'Research, write, check, approve', about: 'Four steps in a row. You have the last word.', steps: [{ text: 'Collect the facts and sources', kind: 'work', after: [] }, { text: 'Write it for the reader', kind: 'work', after: [1] }, { text: 'Check it against the facts', kind: 'check', after: [2], other: true }, { text: 'Read it and approve', kind: 'check', after: [3], me: true }] },
  { id: 'parallel', name: 'Two at the same time, then combine', about: 'Two parts side by side, joined by a third step.', steps: [{ text: 'First part', kind: 'work', after: [] }, { text: 'Second part', kind: 'work', after: [], other: true }, { text: 'Combine both into one result', kind: 'work', after: [1, 2] }, { text: 'Check the whole', kind: 'check', after: [3], other: true }] },
];

/** Fills a ready-made workflow with the agents that are really here. */
function fill(t) {
  const all = startable();
  const [one, two] = [all[0], all.find((w) => w.tool !== all[0]?.tool) ?? all[0]];
  return t.steps.map((s) => ({ text: s.text, how: s.how ?? '', kind: s.kind, after: s.after, owner: s.me ? app.state.me : s.who ? (all.find((w) => w.tool === s.who) ?? one)?.id ?? app.state.me : s.who === null ? app.state.me : (s.other ? two : one)?.id ?? app.state.me }));
}

export function FlowTab({ b, planIt }) {
  const steps = stepsOf(b.id);
  const s = app.state;
  if (!steps.length) {
    if (b.status === 'done') return html`<div class="scroll"><${Empty} icon="workflow" title="This task was done without a workflow">Look at Process to see how it was made.<//></div>`;
    const Option = ({ icon, name, about, run, extra }) => html`<li><button type="button" class="option" onClick=${run}><${Icon} name=${icon} size=${20} /><span><b>${name}</b><small>${about}</small></span></button>${extra}</li>`;
    return html`<div class="scroll flow-start"><h2>How should the work be divided?</h2><p class="soft">Each step has one owner, a person or an agent. When a step is done, the next one starts by itself and gets the result.</p>
      <ul class="options">${planIt && html`<${Option} icon="wand-sparkles" name="Let an agent plan it" about="It divides the work between the team’s agents and people. You see the plan before it starts." run=${planIt} />`}
        ${READY_MADE.map((t) => html`<${Option} key=${t.id} icon="workflow" name=${t.name} about=${t.about} run=${() => openDialog('flow', { brief: b.id, start: fill(t) })} />`)}
        ${s.templates.map((t) => html`<${Option} key=${t.id} icon="layers" name=${t.name} about=${`Saved by ${nameOf(t.by)}. ${t.steps.map((x) => x.text).join(', then ').slice(0, 110)}`} run=${() => openDialog('flow', { brief: b.id, start: fill(t) })} extra=${html`<${IconButton} icon="x" label="Delete “${t.name}”" onClick=${() => act('template-remove', { id: t.id })} />`} />`)}
        <${Option} icon="plus" name="Build it step by step" about="Start with an empty workflow." run=${() => openDialog('flow', { brief: b.id })} /></ul></div>`;
  }
  const done = steps.filter((i) => i.status === 'done').length;
  const words = { draft: b.planner ? `${nameOf(b.planner)} proposes this plan. Nothing has started.` : 'Not started yet.', running: done === steps.length ? 'All steps are done.' : `Running. ${done} of ${steps.length} steps done.`, paused: b.reason === 'limit' ? `Paused: agents started each other ${b.autoRuns} times on this task.` : 'Paused. Steps that already started will finish.' }[b.flow] ?? 'These steps are a list. Start the workflow to run them in order.';
  return html`<div class="flow"><div class="flow-bar"><p>${words}</p>${b.status !== 'done' && html`<span class="push">
        ${b.flow === 'running' ? done < steps.length && html`<${Button} kind="small" icon="pause" onClick=${() => act('flow', { id: b.id, on: false })}>Pause<//>` : html`<${Button} kind="small primary" icon="play" onClick=${() => act('flow', { id: b.id, on: true })}>${b.flow === 'paused' ? 'Continue' : 'Start'}<//>`}
        <${Button} kind="small" icon="pencil" onClick=${() => openDialog('flow', { brief: b.id })}>Change<//></span>`}
      <${Button} kind="small" icon="layers" onClick=${() => openDialog('template', { brief: b.id })}>Save for later<//></div>
    <${Graph} b=${b} steps=${steps} /></div>`;
}

export function FlowDialog({ brief, start }) {
  const b = task(brief);
  const [rows, setRows] = useState(() => {
    const now = stepsOf(brief);
    if (start || !now.length) return (start ?? [{ text: '', how: '', kind: 'work', after: [], owner: startable()[0]?.id ?? app.state.me }]).map((r) => ({ ...r }));
    return now.map((i) => ({ id: i.id, text: i.text, how: i.how ?? '', kind: i.kind ?? 'work', owner: i.owner, fixed: ['done', 'doing'].includes(i.status), after: (i.after ?? []).map((a) => now.findIndex((x) => x.id === a) + 1).filter(Boolean) }));
  });
  const change = (n, part) => setRows(rows.map((r, i) => (i === n ? { ...r, ...part } : r)));
  const remove = (n) => setRows(rows.filter((_, i) => i !== n).map((r) => ({ ...r, after: r.after.filter((a) => a !== n + 1).map((a) => (a > n + 1 ? a - 1 : a)) })));
  const save = async (run) => {
    if (rows.some((r) => !r.text.trim())) return toast('Give every step a title.');
    const out = await act('plan', { brief, steps: rows.map((r) => ({ id: r.id, title: r.text, how: r.how, kind: r.kind, after: r.after, owner: r.owner })) });
    if (!out || (run && !await act('flow', { id: brief, on: true }))) return undefined;
    closeDialog();
    return go(`task/${brief}/flow`);
  };
  const whoList = html`<option value="">Nobody yet</option><optgroup label="People">${app.state.members.map((m) => html`<option value=${m.id}>${You(m.id)}</option>`)}</optgroup><optgroup label="Agents">${startable().map((w) => html`<option value=${w.id}>${nameOf(w.id)}${!isMe(w.member) && w.share !== 'team' ? ` (asks ${nameOf(w.member)})` : ''}</option>`)}</optgroup>`;
  return html`<h2>Workflow for “${b.title}”</h2><form onSubmit=${(e) => { e.preventDefault(); save(b.flow !== 'running'); }}><ol class="flow-rows">${rows.map((r, n) => html`<li key=${r.id ?? n} class=${r.fixed ? 'fixed' : ''}><b class="num">${n + 1}</b><div>
        <div class="flow-line"><input aria-label="Step ${n + 1}" placeholder="What does this step produce?" maxlength="200" disabled=${r.fixed} value=${r.text} onInput=${(e) => change(n, { text: e.target.value })} />
          <select aria-label="Who does step ${n + 1}" disabled=${r.fixed} value=${r.owner ?? ''} onChange=${(e) => change(n, { owner: e.target.value || null })}>${r.owner && !member(r.owner) && !startable().some((w) => w.id === r.owner) && html`<option value=${r.owner}>${nameOf(r.owner)}</option>`}${whoList}</select>
          ${rows.length > 1 && !r.fixed ? html`<${IconButton} icon="x" label="Remove step ${n + 1}" onClick=${() => remove(n)} />` : html`<span />`}</div>
        ${!r.fixed && html`<textarea rows="1" aria-label="Instructions for step ${n + 1}" placeholder="Instructions (optional)" maxlength="2000" value=${r.how} onInput=${(e) => change(n, { how: e.target.value })} />
        ${n > 0 && html`<div class="flow-after"><span>Starts after</span>${rows.slice(0, n).map((_, k) => html`<button type="button" class="pick" key=${k} aria-pressed=${r.after.includes(k + 1)} onClick=${() => change(n, { after: r.after.includes(k + 1) ? r.after.filter((a) => a !== k + 1) : [...r.after, k + 1].sort((x, y) => x - y), ...(r.after.length === 1 && r.after[0] === k + 1 && { kind: 'work' }) })}>${k + 1}</button>`)}${!r.after.length && html`<small>starts right away</small>`}
          <label class="check"><input type="checkbox" checked=${r.kind === 'check'} disabled=${!r.after.length} onChange=${(e) => change(n, { kind: e.target.checked ? 'check' : 'work' })} /><span>Is a check, can send step ${r.after.at(-1) ?? '…'} back</span></label></div>`}`}</div></li>`)}</ol>
    ${rows.length < 30 && html`<${Button} kind="small" icon="plus" onClick=${() => setRows([...rows, { text: '', how: '', kind: 'work', after: [rows.length], owner: startable()[0]?.id ?? app.state.me }])}>Add a step<//>`}
    <footer><button class="button primary" type="submit"><span>${b.flow === 'running' ? 'Save' : 'Save and start'}</span></button>${b.flow !== 'running' && html`<${Button} onClick=${() => save(false)}>Save only<//>`}<${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function TemplateDialog({ brief }) {
  const send = async (e) => { e.preventDefault(); if (await act('template-save', { brief, name: new FormData(e.target).get('name') })) { closeDialog(); toast('Saved. Choose it in the Workflow of any task.'); } };
  return html`<h2>Save this workflow</h2><p>Everyone on the team can use it for other tasks, with their own agents.</p><form onSubmit=${send}><${Field} label="Name"><input name="name" required maxlength="60" autocomplete="off" autofocus value=${task(brief).title.slice(0, 60)} /><//><footer><button class="button primary" type="submit"><span>Save</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

// ---- process ---------------------------------------------------------------

const STEP_ICONS = { read: 'book-open', edit: 'square-pen', search: 'search', run: 'zap', web: 'globe', think: 'sparkles', other: 'circle-dot' };

function Run({ r }) {
  const [full, setFull] = useState(null);
  const steps = full?.steps ?? r.live ?? [];
  const open = async (e) => { if (e.target.open && !full) { try { setFull(await api('human/run', { id: r.id })); } catch (err) { toast(err.message); } } };
  useEffect(() => { if (full) api('human/run', { id: r.id }).then(setFull, () => {}); }, [r.status]);
  const by = r.for && r.for !== agent(r.by)?.owner ? `, asked by ${you(r.for)}` : '';
  return html`<details class="run" onToggle=${open}><summary><${Avatar} id=${r.by} size=${26} presence=${false} /><span><b>${nameOf(r.by)}</b> ${r.item ? html`did “${app.state.items.find((i) => i.id === r.item)?.text ?? 'a step'}”` : 'worked on a message'}${by}
      <small>${r.model || r.product}</small></span><small class="run-facts">${{ running: 'Working now', lost: 'Connection lost', failed: 'Did not work', stopped: 'Stopped' }[r.status] ?? ''} ${plural(r.stepCount, 'step')}${r.seconds ? `, ${minutes(r.seconds)}` : ''}</small><time>${ago(r.at)}</time></summary>
    <div class="run-body"><p class="soft">${r.asked}</p>${steps.length ? html`<ol class="run-steps">${steps.map((s, n) => html`<li key=${n} class=${s.status}><${Icon} name=${STEP_ICONS[s.kind] ?? 'circle-dot'} size=${14} /><span>${s.title}</span>${s.status === 'failed' && html`<small>did not work</small>`}</li>`)}</ol>` : html`<p class="soft">It answered without using any tools.</p>`}${full?.reply && html`<${Markdown} text=${full.reply} />`}</div></details><${Chips} ids=${r.outputs} />`;
}

export function ProcessTab({ b }) {
  const s = app.state;
  const here = (list) => list.filter((x) => x.brief === b.id);
  const runs = here(s.runs);
  const rows = [
    { at: b.at, by: b.by, icon: 'plus', line: 'created the task' },
    ...here(s.handovers).flatMap((h) => [{ at: h.at, by: h.from, icon: 'arrow-right-left', line: h.first ? `gave it to ${you(h.to)}` : `handed it over to ${you(h.to)}`, note: h.note }, ...(h.answeredAt ? [{ at: h.answeredAt, by: h.to, icon: h.status === 'accepted' ? 'check' : 'x', line: h.status === 'accepted' ? 'took it on' : 'declined', note: h.answer }] : [])]),
    ...runs.map((r) => ({ at: r.at, run: r })),
    ...here(s.stages).map((x) => ({ at: x.at, by: x.by, icon: 'flag', line: html`finished: <b>${x.title}</b>`, note: x.item ? '' : x.note, outputs: x.item ? [] : x.outputs, stage: true })),
    ...here(s.decisions).filter((d) => d.status !== 'replaced').map((d) => ({ at: d.at, by: d.by, icon: 'scale', line: html`decided ${d.topic.replaceAll('-', ' ')}: <b>${d.choice}</b>`, note: d.why })),
    ...here(s.gates).filter((g) => g.decidedAt).map((g) => ({ at: g.decidedAt, by: g.decidedBy, icon: 'shield', line: `${g.status} “${g.action}”` })),
    ...here(s.deliveries).flatMap((d) => [{ at: d.at, by: d.by, icon: 'package-check', line: 'delivered the work' }, ...(d.reviewedAt ? [{ at: d.reviewedAt, by: d.reviewedBy, icon: d.status === 'accepted' ? 'check' : 'rotate-ccw', line: d.status === 'accepted' ? 'accepted it' : 'asked for changes', note: d.note }] : [])]),
  ].sort((x, y) => x.at - y.at);
  const models = Object.entries(Object.groupBy(runs, (r) => r.model || r.product)).map(([name, list]) => `${name}${list.length > 1 ? ` (${list.length} times)` : ''}`);
  const files = outputsOf(b.id).filter((o) => o.kind === 'result');
  const facts = [['Models used', models.join(', ') || 'None yet'], ['Agent steps', runs.reduce((n, r) => n + r.stepCount, 0)], ['Agent time', minutes(runs.reduce((n, r) => n + (r.seconds ?? 0), 0))], ['Stage results', here(s.stages).length], ['Files made', files.length]];
  return html`<div class="scroll process"><dl class="summary">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
    <ol class="timeline">${rows.map((x, n) => html`<li key=${n} class=${x.stage ? 'stage' : ''}>${x.run ? html`<${Run} r=${x.run} />` : html`<div class="event-row"><i><${Icon} name=${x.icon} size=${14} /></i><p><b>${You(x.by)}</b> ${x.line}</p><time>${ago(x.at)}</time></div>${x.note && html`<div class="event-note"><${Markdown} text=${x.note} /></div>`}<${Chips} ids=${x.outputs} />`}</li>`)}</ol></div>`;
}

// ---- handing over ----------------------------------------------------------

/** Everything about a task on one page, the same text its next agent gets. */
export function Context({ brief, open = false, bare = false }) {
  const [text, setText] = useState(null);
  useEffect(() => { api('human/context', { brief }).then((c) => setText(c.text), (err) => setText(err.message)); }, [brief]);
  const files = outputsOf(brief);
  return html`<details class="context" open=${open}><summary>Everything about this task${files.length ? `, with ${plural(files.length, 'file')}` : ''}</summary>${text === null ? html`<div class="skeleton tall" />` : html`<${Markdown} text=${(bare ? text.slice(text.indexOf('\n## ') + 1 || text.length) : text.replace(/^# .*\n/, '')) || 'Nothing has happened yet.'} level=${3} scrolls />`}<${Chips} ids=${files.map((o) => o.id)} /></details>`;
}

export function HandoverDialog({ brief }) {
  const b = task(brief);
  const people = app.state.members.filter((m) => m.id !== b.lead);
  const send = async (e) => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.target)); if (await act('handover', { brief, ...v })) { closeDialog(); toast(`Sent to ${nameOf(v.to)}`); } };
  if (!people.length) return html`<h2>Hand over</h2><p>Nobody else is on this team yet.</p><footer><${Button} kind="primary" icon="user-plus" onClick=${() => openDialog('invite')}>Invite people<//><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
  return html`<h2>Hand over “${b.title}”</h2><p>The next person gets the goal, every step so far, the results, the files and the decisions. Their agent reads all of it too.</p><form onSubmit=${send}>
    <${Field} label="To"><select name="to" autofocus>${people.map((m) => html`<option value=${m.id}>${m.name}${m.presence === 'active' ? ', here now' : ''}</option>`)}</select><//>
    <${Field} label="Where are you stuck, or what comes next? (optional)"><textarea name="note" rows="3" maxlength="2000" placeholder="The numbers for 2026 are missing. Ana has them." /><//>
    <${Context} brief=${brief} /><footer><button class="button primary" type="submit"><span>Hand over</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function StageDialog({ brief }) {
  const files = outputsOf(brief).filter((o) => o.kind === 'result');
  const send = async (e) => { e.preventDefault(); const v = new FormData(e.target); if (await act('stage', { brief, title: v.get('title'), note: v.get('note'), outputs: v.getAll('file') })) { closeDialog(); toast('Stage recorded'); } };
  return html`<h2>Finish a stage</h2><p>Shows the team what is ready so far. The task stays open.</p><form onSubmit=${send}>
    <${Field} label="What is finished?"><input name="title" required maxlength="200" autocomplete="off" autofocus placeholder="First draft of all five parts" /><//>
    <${Field} label="Notes (optional)"><textarea name="note" rows="2" maxlength="8000" /><//>
    ${files.length > 0 && html`<fieldset><legend>Files that belong to it</legend>${files.slice(-12).map((o) => html`<label class="check"><input type="checkbox" name="file" value=${o.id} checked /><span>${o.name}</span></label>`)}</fieldset>`}
    <footer><button class="button primary" type="submit"><span>Record stage</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

// ---- the pool --------------------------------------------------------------

export const SHARES = { me: 'Only for me', ask: 'Team asks me each time', team: 'Open to the team' };

/** Opening an agent to the team has a catch most people do not know, so it is said before it happens. */
export function ShareMenu({ tool, value, onChange }) {
  const set = (mode) => {
    if (mode !== 'team') return onChange(mode);
    return openDialog('confirm', { title: `Let everyone start your ${nameOf(tool)}?`, action: 'Yes, it is covered', calm: true, run: () => onChange('team'),
      text: 'Personal plans such as Claude Pro, Claude Max or ChatGPT Plus do not allow other people to use your account. Choose this only if this agent runs on an API key or a company plan that covers your team. It works on your Mac, and you still answer its permission questions.' });
  };
  return html`<select aria-label="Who may use ${nameOf(tool)}" value=${value} onChange=${(e) => { const v = e.target.value; e.target.value = value; set(v); }}>${Object.entries(SHARES).map(([k, v]) => html`<option value=${k} selected=${k === value}>${v}</option>`)}</select>`;
}

export function Pool() {
  const s = app.state;
  const list = s.workers.filter((w) => w.ready && (isMe(w.member) || w.share !== 'me'));
  if (!list.length) return null;
  const busy = (w) => s.runs.find((r) => r.status === 'running' && agent(r.by)?.owner === w.member && r.product === w.product);
  return html`<section><h2>Agents this team can use <small>${plural(list.length, 'agent')} ready</small></h2><ul class="pool">${list.sort((a, b) => isMe(b.member) - isMe(a.member) || a.name.localeCompare(b.name)).map((w) => {
    const run = busy(w);
    const here = member(w.member)?.presence !== 'offline';
    return html`<li key=${w.id}><${Avatar} id=${w.id} size=${30} presence=${false} /><div><b>${nameOf(w.id)}</b><small>${w.product}${isMe(w.member) ? ', on this Mac' : `, on ${nameOf(w.member)}’s computer`}</small></div>
      <span class="pool-state ${run ? 'working' : ''}">${run ? html`Working on ${task(run.brief)?.title}` : !here ? `${nameOf(w.member)} is offline` : 'Free'}</span>
      ${isMe(w.member) && native && !s.info.demo ? html`<${ShareMenu} tool=${w.id} value=${w.share} onChange=${(mode) => native.sharing({ tool: w.tool, mode })} />` : html`<small class="pool-share">${isMe(w.member) ? SHARES[w.share] : w.share === 'team' ? 'Starts right away' : `Starts when ${nameOf(w.member)} agrees`}</small>`}
      <${Button} kind="small" onClick=${() => { app.pickNext = w.id; go('new'); }}>Give work<//></li>`;
  })}</ul></section>`;
}

