// How work moves: a task's workflow, the record of how it was done, handing over, and the pool of agents.
import { html, t, plural, useState, useEffect, useRef, native, app, act, api, getToken, go, toast, openDialog, closeDialog, isAgent, isMe, isHere, placeName, nameOf, You, you, member, agent, task, toolOf, startable, outputsOf, stepsOf,
  ago, Icon, Avatar, Button, IconButton, Field, Menu, MenuItem, Empty } from './ui.js';
import { tError } from './i18n.js';
import { modelName } from './composer.js';
import { Markdown } from './markdown.js';

const minutes = (n) => (n < 60 ? t`${n} s` : n < 3600 ? t`${Math.round(n / 60)} min` : t`${(n / 3600).toFixed(1)} h`);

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
  return o && html`<button type="button" class="file-chip" title=${t`Look at ${o.name}`} onClick=${() => look(o)}><${Icon} name=${fileIcon(o.name)} size=${16} /><span>${o.name.split('/').pop()}</span>${o.version > 1 && html`<small>v${o.version}</small>`}</button>`;
};
const Chips = ({ ids }) => ids?.length > 0 && html`<div class="made">${ids.map((id) => html`<${Chip} key=${id} id=${id} />`)}</div>`;

// ---- workflow --------------------------------------------------------------

const mark = (i) => ({ done: 'circle-check', doing: 'circle-dot', blocked: 'circle-alert', todo: 'circle' }[i.status]);
const state = (i) => t(i.status === 'todo' ? (i.ready ? 'Ready to start' : i.redo ? 'Sent back' : 'Waiting') : { doing: 'In progress', blocked: 'Stuck', done: 'Done' }[i.status]);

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
        const f = spot(a), to = spot(i.id);
        if (!f || !to) return null;
        const x1 = f.right - at.left, y1 = f.top - at.top + 26, x2 = to.left - at.left, y2 = to.top - at.top + 26, mid = Math.max(18, (x2 - x1) / 2);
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
    ${checked && html`<p class="soft small">Checks “${checked.text}” and can send it back${i.rounds > 0 ? plural(i.rounds, '. Sent back once so far', '. Sent back {0} times so far') : ''}</p>`}
    ${run?.status === 'running' && html`<p class="now"><i class="lamp working" /><span>${run.live?.at(-1) ? tError(run.live.at(-1).title) : t('Working')}</span></p>`}
    ${i.status === 'blocked' && html`<p class="notice">${tError(i.problem)}</p>`}
    ${i.result && i.status !== 'todo' && html`<details><summary>Result</summary><${Markdown} text=${i.result} level=${3} scrolls /></details>`}
    ${i.status === 'done' && html`<${Chips} ids=${files} />`}
    ${b.status !== 'done' && html`<${StepActions} b=${b} i=${i} mine=${theirs && (isMe(i.owner) || (!i.owner && isMe(b.lead)))} />`}</li>`;
}

/** What a person can do about a step: finish their own, or help one that is stuck. */
export function StepActions({ b, i, mine, note = '' }) {
  const id = i.step ?? i.id;
  const finish = async (verdict) => {
    if (verdict === 'redo' && !note) return openDialog('step', { id, verdict });
    if (await act('step-done', { id, result: note, verdict })) { toast(t(verdict === 'redo' ? 'Sent back' : 'Step done')); return true; }
    return undefined;
  };
  const stuck = i.status === 'blocked';
  const own = startable().filter((w) => isMe(w.member));
  const pass = (w) => act('step-retry', { id, owner: w.id }); // it starts on this person's own computer
  if (!stuck && !(mine && i.ready !== false && b.flow === 'running')) return null;
  return html`<div class="step-actions">
    ${i.kind === 'check' ? html`<${Button} kind="small primary" onClick=${() => finish('pass')}>Passes<//><${Button} kind="small" onClick=${() => finish('redo')}>Send back<//>`
      : html`${mine && html`<${Button} kind="small primary" onClick=${() => (note ? finish() : openDialog('step', { id }))}>Finish<//>`}`}
    ${!stuck && (own.length === 1 ? html`<${Button} kind="small" icon="sparkles" onClick=${() => pass(own[0])}>Let my ${nameOf(own[0].id)} do it<//>`
      : own.length > 1 && html`<${Menu} label="Use my agent" trigger=${html`<span>Use my agent</span><${Icon} name="chevron-down" size=${13} />`}>${own.map((w) => html`<${MenuItem} key=${w.id} onClick=${() => pass(w)}><${Avatar} id=${w.id} size=${20} presence=${false} />${nameOf(w.id)}<//>`)}<//>`)}
    ${stuck && html`<${Button} kind="small ${i.kind === 'check' || mine ? '' : 'primary'}" icon="rotate-ccw" onClick=${() => act('step-retry', { id })}>Try again<//>
      <${Menu} label="Give to… someone else" trigger=${html`<span>Give to…</span><${Icon} name="chevron-down" size=${13} />`}>${[...app.state.members.map((m) => m.id), ...startable().map((w) => w.id)].map((to) => html`<${MenuItem} key=${to} onClick=${() => act('step-retry', { id, owner: to })}><${Avatar} id=${to} size=${20} presence=${false} />${You(to)}<//>`)}<//>`}</div>`;
}

export function StepDialog({ id, verdict }) {
  const i = app.state.items.find((x) => x.id === id);
  const send = async (e) => { e.preventDefault(); const result = new FormData(e.target).get('result'); if (await act('step-done', { id, result, verdict: verdict ?? (i.kind === 'check' ? 'pass' : undefined) })) closeDialog(); };
  return html`<h2>${verdict === 'redo' ? t('What has to change?') : i.text}</h2>${i.how && !verdict && html`<p>${i.how}</p>`}<form onSubmit=${send}>
    <${Field} label=${t(verdict === 'redo' ? 'Your notes' : 'Result (optional)')} hint=${t(verdict === 'redo' ? 'Whoever does the step again gets this.' : 'The next step gets this. Add files in the conversation.')}><textarea name="result" rows="4" maxlength="8000" required=${verdict === 'redo'} autofocus /><//>
    <footer><button class="button primary" type="submit"><span>${t(verdict === 'redo' ? 'Send back' : 'Finish step')}</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

const READY_MADE = [
  { id: 'check', name: 'Write, then check', about: 'One writes, another one checks and can send it back.', steps: [{ text: 'Write the first complete version', kind: 'work', after: [] }, { text: 'Check facts, numbers and wording', kind: 'check', after: [1], other: true }] },
  { id: 'research', name: 'Research, write, check, approve', about: 'Four steps in a row. You have the last word.', steps: [{ text: 'Collect the facts and sources', kind: 'work', after: [] }, { text: 'Write it for the reader', kind: 'work', after: [1] }, { text: 'Check it against the facts', kind: 'check', after: [2], other: true }, { text: 'Read it and approve', kind: 'check', after: [3], me: true }] },
  { id: 'parallel', name: 'Two at the same time, then combine', about: 'Two parts side by side, joined by a third step.', steps: [{ text: 'First part', kind: 'work', after: [] }, { text: 'Second part', kind: 'work', after: [], other: true }, { text: 'Combine both into one result', kind: 'work', after: [1, 2] }, { text: 'Check the whole', kind: 'check', after: [3], other: true }] },
];

/** Fills a ready-made workflow with the agents that are really here. */
function fill(ready) {
  const all = startable();
  const [one, two] = [all[0], all.find((w) => w.tool !== all[0]?.tool) ?? all[0]];
  return ready.steps.map((s) => ({ text: ready.about ? t(s.text) : s.text, how: s.how ?? '', kind: s.kind, after: s.after, owner: s.me ? app.state.me : s.who ? (all.find((w) => w.tool === s.who) ?? one)?.id ?? app.state.me : s.who === null ? app.state.me : (s.other ? two : one)?.id ?? app.state.me }));
}

export function FlowTab({ b, planIt }) {
  const steps = stepsOf(b.id);
  const s = app.state;
  if (!steps.length) {
    if (b.status === 'done') return html`<div class="scroll"><${Empty} icon="workflow" title="This task was done without a workflow">Look at Process to see how it was made.<//></div>`;
    const Option = ({ icon, name, about, run, extra }) => html`<li><button type="button" class="option" onClick=${run}><${Icon} name=${icon} size=${20} /><span><b>${name}</b><small>${about}</small></span></button>${extra}</li>`;
    return html`<div class="scroll flow-start"><h2>How should the work be divided?</h2><p class="soft">Each step has one owner, a person or an agent. When a step is done, the next one starts by itself and gets the result.</p>
      <ul class="options">${planIt && html`<${Option} icon="wand-sparkles" name=${t('Let an agent plan it')} about=${t('It divides the work between the team’s agents and people. You see the plan before it starts.')} run=${planIt} />`}
        ${READY_MADE.map((x) => html`<${Option} key=${x.id} icon="workflow" name=${t(x.name)} about=${t(x.about)} run=${() => openDialog('flow', { brief: b.id, start: fill(x) })} />`)}
        ${s.templates.map((x) => html`<${Option} key=${x.id} icon="layers" name=${x.name} about=${t`Saved by ${nameOf(x.by)}: ${x.steps.map((y) => y.text).join(' → ').slice(0, 110)}`} run=${() => openDialog('flow', { brief: b.id, start: fill(x) })} extra=${html`<${IconButton} icon="x" label=${t`Delete “${x.name}”`} onClick=${() => act('template-remove', { id: x.id })} />`} />`)}
        <${Option} icon="plus" name=${t('Build it step by step')} about=${t('Start with an empty workflow.')} run=${() => openDialog('flow', { brief: b.id })} /></ul></div>`;
  }
  const done = steps.filter((i) => i.status === 'done').length;
  const words = { draft: b.planner ? t`${nameOf(b.planner)} proposes this plan. Nothing has started.` : t('Not started yet.'), running: done === steps.length ? t('All steps are done.') : t`Running. ${done} of ${steps.length} steps done.`, paused: b.reason === 'limit' ? t`Paused: agents started each other ${b.autoRuns} times on this task.` : t('Paused. Steps that already started will finish.') }[b.flow] ?? t('These steps are a list. Start the workflow to run them in order.');
  return html`<div class="flow"><div class="flow-bar"><p>${words}</p>${b.status !== 'done' && html`<span class="push">
        ${b.flow === 'running' ? done < steps.length && html`<${Button} kind="small" icon="pause" onClick=${() => act('flow', { id: b.id, on: false })}>Pause<//>` : html`<${Button} kind="small primary" icon="play" onClick=${() => act('flow', { id: b.id, on: true })}>${t(b.flow === 'paused' ? 'Continue' : 'Start')}<//>`}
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
    if (rows.some((r) => !r.text.trim())) return toast(t('Give every step a title.'));
    const out = await act('plan', { brief, steps: rows.map((r) => ({ id: r.id, title: r.text, how: r.how, kind: r.kind, after: r.after, owner: r.owner })) });
    if (!out || (run && !await act('flow', { id: brief, on: true }))) return undefined;
    closeDialog();
    return go(`task/${brief}/flow`);
  };
  const whoList = html`<option value="">Nobody yet</option><optgroup label="People">${app.state.members.map((m) => html`<option value=${m.id}>${You(m.id)}</option>`)}</optgroup><optgroup label="Agents">${startable().map((w) => html`<option value=${w.id}>${nameOf(w.id)}</option>`)}</optgroup>`;
  return html`<h2>Workflow for “${b.title}”</h2><form onSubmit=${(e) => { e.preventDefault(); save(b.flow !== 'running'); }}><ol class="flow-rows">${rows.map((r, n) => html`<li key=${r.id ?? n} class=${r.fixed ? 'fixed' : ''}><b class="num">${n + 1}</b><div>
        <div class="flow-line"><input aria-label=${t`Step ${n + 1}`} placeholder="What does this step produce?" maxlength="200" disabled=${r.fixed} value=${r.text} onInput=${(e) => change(n, { text: e.target.value })} />
          <select aria-label=${t`Who does step ${n + 1}`} disabled=${r.fixed} value=${r.owner ?? ''} onChange=${(e) => change(n, { owner: e.target.value || null })}>${r.owner && !member(r.owner) && !startable().some((w) => w.id === r.owner) && html`<option value=${r.owner}>${nameOf(r.owner)}</option>`}${whoList}</select>
          ${rows.length > 1 && !r.fixed ? html`<${IconButton} icon="x" label=${t`Remove step ${n + 1}`} onClick=${() => remove(n)} />` : html`<span />`}</div>
        ${!r.fixed && html`<textarea rows="1" aria-label=${t`Instructions for step ${n + 1}`} placeholder="Instructions (optional)" maxlength="2000" value=${r.how} onInput=${(e) => change(n, { how: e.target.value })} />
        ${n > 0 && html`<div class="flow-after"><span>Starts after</span>${rows.slice(0, n).map((_, k) => html`<button type="button" class="pick" key=${k} aria-pressed=${r.after.includes(k + 1)} onClick=${() => change(n, { after: r.after.includes(k + 1) ? r.after.filter((a) => a !== k + 1) : [...r.after, k + 1].sort((x, y) => x - y), ...(r.after.length === 1 && r.after[0] === k + 1 && { kind: 'work' }) })}>${k + 1}</button>`)}${!r.after.length && html`<small>starts right away</small>`}
          <label class="check"><input type="checkbox" checked=${r.kind === 'check'} disabled=${!r.after.length} onChange=${(e) => change(n, { kind: e.target.checked ? 'check' : 'work' })} /><span>Is a check, can send step ${r.after.at(-1) ?? '…'} back</span></label></div>`}`}</div></li>`)}</ol>
    ${rows.length < 30 && html`<${Button} kind="small" icon="plus" onClick=${() => setRows([...rows, { text: '', how: '', kind: 'work', after: [rows.length], owner: startable()[0]?.id ?? app.state.me }])}>Add a step<//>`}
    <footer><button class="button primary" type="submit"><span>${t(b.flow === 'running' ? 'Save' : 'Save and start')}</span></button>${b.flow !== 'running' && html`<${Button} onClick=${() => save(false)}>Save only<//>`}<${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function TemplateDialog({ brief }) {
  const send = async (e) => { e.preventDefault(); if (await act('template-save', { brief, name: new FormData(e.target).get('name') })) { closeDialog(); toast(t('Saved. Choose it in the Workflow of any task.')); } };
  return html`<h2>Save this workflow</h2><p>Everyone on the team can use it for other tasks, with their own agents.</p><form onSubmit=${send}><${Field} label="Name"><input name="name" required maxlength="60" autocomplete="off" autofocus defaultValue=${task(brief).title.slice(0, 60)} /><//><footer><button class="button primary" type="submit"><span>Save</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

// ---- process ---------------------------------------------------------------

const STEP_ICONS = { read: 'book-open', edit: 'square-pen', search: 'search', run: 'zap', web: 'globe', think: 'sparkles', other: 'circle-dot' };

function Run({ r }) {
  const [full, setFull] = useState(null);
  const steps = full?.steps ?? r.live ?? [];
  const open = async (e) => { if (e.target.open && !full) { try { setFull(await api('human/run', { id: r.id })); } catch (err) { toast(err.message); } } };
  useEffect(() => { if (full) api('human/run', { id: r.id }).then(setFull, () => {}); }, [r.status]);
  const step = r.item && (app.state.items.find((i) => i.id === r.item)?.text ?? t('a step'));
  const facts = [t({ running: 'Working now', lost: 'Connection lost', failed: 'Did not work', stopped: 'Stopped' }[r.status] ?? ''), plural(r.stepCount, '{0} step', '{0} steps'), r.seconds && minutes(r.seconds)].filter(Boolean);
  return html`<details class="run" onToggle=${open}><summary><${Avatar} id=${r.by} size=${26} presence=${false} /><span><b>${nameOf(r.by)}</b> ${step ? t`did “${step}”` : t('worked on a message')}
      <small>${modelName(r.model ?? '') || r.product}${r.for && r.for !== agent(r.by)?.owner ? `, ${t`asked by ${you(r.for)}`}` : ''}</small></span><small class="run-facts">${facts.join(', ')}</small><time>${ago(r.at)}</time></summary>
    <div class="run-body"><p class="soft">${r.asked}</p>${steps.length ? html`<ol class="run-steps">${steps.map((s, n) => html`<li key=${n} class=${s.status}><${Icon} name=${STEP_ICONS[s.kind] ?? 'circle-dot'} size=${14} /><span>${tError(s.title)}</span>${s.status === 'failed' && html`<small>did not work</small>`}</li>`)}</ol>` : html`<p class="soft">It answered without using any tools.</p>`}${full?.reply && html`<${Markdown} text=${full.reply} />`}</div></details><${Chips} ids=${r.outputs} />`;
}

export function ProcessTab({ b }) {
  const s = app.state;
  const here = (list) => list.filter((x) => x.brief === b.id);
  const runs = here(s.runs);
  const rows = [
    { at: b.at, by: b.by, icon: 'plus', line: t('created the task') },
    ...here(s.handovers).flatMap((h) => [{ at: h.at, by: h.from, icon: 'arrow-right-left', line: h.first ? t`gave it to ${you(h.to)}` : t`handed it over to ${you(h.to)}`, note: h.note }, ...(h.answeredAt ? [{ at: h.answeredAt, by: h.to, icon: h.status === 'accepted' ? 'check' : 'x', line: t(h.status === 'accepted' ? 'took it on' : 'did not take it on'), note: h.answer }] : [])]),
    ...runs.map((r) => ({ at: r.at, run: r })),
    ...here(s.stages).map((x) => ({ at: x.at, by: x.by, icon: 'flag', line: t`finished “${x.title}”`, note: x.item ? '' : x.note, outputs: x.item ? [] : x.outputs, stage: true })),
    ...here(s.decisions).filter((d) => d.status !== 'replaced').map((d) => ({ at: d.at, by: d.by, icon: 'scale', line: t`decided ${d.topic.replaceAll('-', ' ')}: ${d.choice}`, note: d.why })),
    ...here(s.gates).filter((g) => g.decidedAt).map((g) => ({ at: g.decidedAt, by: g.decidedBy, icon: 'shield', line: g.status === 'approved' ? t`approved: ${g.action}` : t`declined: ${g.action}` })),
    ...here(s.deliveries).flatMap((d) => [{ at: d.at, by: d.by, icon: 'package-check', line: t('delivered the work') }, ...(d.reviewedAt ? [{ at: d.reviewedAt, by: d.reviewedBy, icon: d.status === 'accepted' ? 'check' : 'rotate-ccw', line: t(d.status === 'accepted' ? 'accepted it' : 'asked for changes'), note: d.note }] : [])]),
  ].sort((x, y) => x.at - y.at);
  const models = Object.entries(Object.groupBy(runs, (r) => modelName(r.model ?? '') || r.product)).map(([name, list]) => `${name}${list.length > 1 ? ` × ${list.length}` : ''}`);
  const files = outputsOf(b.id).filter((o) => o.kind === 'result');
  const facts = [['Models used', models.join(', ') || t('None yet')], ['Agent steps', runs.reduce((n, r) => n + r.stepCount, 0)], ['Agent time', minutes(runs.reduce((n, r) => n + (r.seconds ?? 0), 0))], ['Stage results', here(s.stages).length], ['Files made', files.length]];
  return html`<div class="scroll process"><dl class="summary">${facts.map(([k, v]) => html`<div><dt>${t(k)}</dt><dd>${v}</dd></div>`)}</dl>
    <ol class="timeline">${rows.map((x, n) => html`<li key=${n} class=${x.stage ? 'stage' : ''}>${x.run ? html`<${Run} r=${x.run} />` : html`<div class="event-row"><i><${Icon} name=${x.icon} size=${14} /></i><p><b>${You(x.by)}</b> ${x.line}</p><time>${ago(x.at)}</time></div>${x.note && html`<div class="event-note"><${Markdown} text=${x.note} /></div>`}<${Chips} ids=${x.outputs} />`}</li>`)}</ol></div>`;
}

// ---- handing over ----------------------------------------------------------

/** Everything about a task on one page, the same text its next agent gets. */
export function Context({ brief, open = false, bare = false }) {
  const [text, setText] = useState(null);
  useEffect(() => { api('human/context', { brief }).then((c) => setText(c.text), (err) => setText(err.message)); }, [brief]);
  const files = outputsOf(brief);
  return html`<details class="context" open=${open}><summary>${files.length ? plural(files.length, 'Everything about this task, with {0} file', 'Everything about this task, with {0} files') : t('Everything about this task')}</summary>${text === null ? html`<div class="skeleton tall" />` : html`<${Markdown} text=${(bare ? text.slice(text.indexOf('\n## ') + 1 || text.length) : text.replace(/^# .*\n/, '')) || t('Nothing has happened yet.')} level=${3} scrolls />`}<${Chips} ids=${files.map((o) => o.id)} /></details>`;
}

export function HandoverDialog({ brief, to }) {
  const b = task(brief);
  const people = app.state.members.filter((m) => m.id !== b.lead);
  const send = async (e) => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.target)); if (await act('handover', { brief, ...v })) { closeDialog(); toast(t`Sent to ${nameOf(v.to)}`); } };
  if (!people.length) return html`<h2>Hand over</h2><p>Nobody else is on this team yet.</p><footer><${Button} kind="primary" icon="user-plus" onClick=${() => openDialog('invite')}>Invite people<//><${Button} onClick=${closeDialog}>Cancel<//></footer>`;
  return html`<h2>Hand over “${b.title}”</h2><p>The next person gets the goal, every step so far, the results, the files and the decisions. Their agent reads all of it too.</p><form onSubmit=${send}>
    <${Field} label="To"><select name="to" autofocus>${people.map((m) => html`<option value=${m.id} selected=${m.id === to}>${m.name}${m.presence === 'active' ? ` (${t('Here now')})` : ''}</option>`)}</select><//>
    <${Field} label="Where are you stuck, or what comes next? (optional)"><textarea name="note" rows="3" maxlength="2000" placeholder="The numbers for 2026 are missing. Ana has them." /><//>
    <${Context} brief=${brief} /><footer><button class="button primary" type="submit"><span>Hand over</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function StageDialog({ brief }) {
  const files = outputsOf(brief).filter((o) => o.kind === 'result');
  const send = async (e) => { e.preventDefault(); const v = new FormData(e.target); if (await act('stage', { brief, title: v.get('title'), note: v.get('note'), outputs: v.getAll('file') })) { closeDialog(); toast(t('Stage recorded')); } };
  return html`<h2>Finish a stage</h2><p>Shows the team what is ready so far. The task stays open.</p><form onSubmit=${send}>
    <${Field} label="What is finished?"><input name="title" required maxlength="200" autocomplete="off" autofocus placeholder="First draft of all five parts" /><//>
    <${Field} label="Notes (optional)"><textarea name="note" rows="2" maxlength="8000" /><//>
    ${files.length > 0 && html`<fieldset><legend>Files that belong to it</legend>${files.slice(-12).map((o) => html`<label class="check"><input type="checkbox" name="file" value=${o.id} defaultChecked /><span>${o.name}</span></label>`)}</fieldset>`}
    <footer><button class="button primary" type="submit"><span>Record stage</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

// ---- the pool --------------------------------------------------------------

export const SHARES = { me: 'Only for me', team: 'Team agent' };

/** An agent works for its owner. It can work for the whole team only if it is paid by use, not from one person's plan. */
export function ShareMenu({ tool, value, onChange }) {
  const a = toolOf(tool.split('/').at(-1).split('@')[0]);
  const agree = () => openDialog('confirm', { title: t`Let the whole team give work to ${a.name}?`, action: t('Make it a team agent'), calm: true, run: () => onChange('team'),
    text: t('Everyone on the team can then start it without asking you. The work is paid with the API key on this Mac, so set a spending limit with its maker first. It works while this Mac is on, and you still answer its permission questions.') });
  const set = (mode) => (mode !== 'team' ? onChange(mode) : a?.byKey ? agree() : openDialog('team-agent', { tool: a.id, then: agree }));
  return html`<select aria-label=${t`Who may use ${nameOf(tool)}`} value=${value === 'team' ? 'team' : 'me'} onChange=${(e) => { const v = e.target.value; e.target.value = value === 'team' ? 'team' : 'me'; set(v); }}>${Object.entries(SHARES).map(([k, v]) => html`<option value=${k} selected=${(k === 'team') === (value === 'team')}>${t(v)}</option>`)}</select>`;
}

export function Pool() {
  const s = app.state;
  const list = startable();
  if (!list.length) return null;
  const busy = (w) => s.runs.find((r) => r.status === 'running' && agent(r.by)?.owner === w.member && r.product === w.product);
  return html`<section><h2>Agents this team can use <small>${plural(list.length, '{0} ready', '{0} ready')}</small></h2><ul class="pool">${list.sort((a, b) => isHere(b.id) - isHere(a.id) || isMe(b.member) - isMe(a.member) || a.name.localeCompare(b.name)).map((w) => {
    const run = busy(w);
    const here = member(w.member)?.presence !== 'offline';
    return html`<li key=${w.id}><${Avatar} id=${w.id} size=${30} presence=${false} /><div><b>${nameOf(w.id)}</b><small>${w.product}, ${isHere(w.id) ? t('on this Mac') : isMe(w.member) ? t`on ${placeName(w.id)}` : t`on ${nameOf(w.member)}’s computer`}</small></div>
      <span class="pool-state ${run ? 'working' : ''}">${run ? t`Working on ${task(run.brief)?.title}` : !here ? t`${nameOf(w.member)} is offline` : t('Free')}</span>
      ${isHere(w.id) && native && !s.info.demo ? html`<${ShareMenu} tool=${w.id} value=${w.share} onChange=${(mode) => native.sharing({ tool: w.tool, mode })} />` : html`<small class="pool-share">${t(SHARES[w.share] ?? SHARES.me)}</small>`}
      <${Button} kind="small" onClick=${() => { app.pickNext = w.id; go('new'); }}>Give work<//></li>`;
  })}</ul></section>`;
}

