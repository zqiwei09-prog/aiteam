// The screens around the work: team, inbox and task.
import { html, t, plural, useState, useEffect, native, app, act, go, toast, openDialog, isAgent, isMe, you, You, nameOf, member, agent, task, decision, request, requests, mine, tasksOpen,
  ago, since, PRESENCE, KINDS, Icon, Avatar, Who, Faces, Button, IconButton, Keys, Field, Menu, MenuItem, PersonMenu, Empty, agentLine, chatsOf, stepsOf, day, late } from './ui.js';
import { tError } from './i18n.js';
import { AskCard, Conversation, Files, draft, planTask, repeatLine } from './chat.js';
import { Label, Load, PRIORITIES, Priority, Status } from './board.js';
import { Context, FlowTab, Pool, ProcessTab, StepActions } from './work.js';
import { Markdown } from './markdown.js';

const taskLink = (id) => html`<a class="task-link" href="#task/${id}">${task(id)?.title}</a>`;
export const Header = ({ title, children, back }) => html`<header class="bar">${back}<h1>${title}</h1><div class="bar-end">${children}</div></header>`;

// ---- team ------------------------------------------------------------------

/** Who is waiting for whom. Drawn as a cord between the two, because that is what is holding work up. */
function Waiting() {
  const rows = app.state.agents.filter((a) => a.now.state === 'waiting').sort((a, b) => a.now.since - b.now.since);
  if (!rows.length) return null;
  const what = { approval: 'needs approval', answer: 'asked a question', agreement: 'disagrees', review: 'finished, needs a review', reply: 'is waiting for a reply' };
  return html`<section class="waiting"><h2>Held up</h2><ul>${rows.map((a) => {
    const { on, for: kind, ref, since: at } = a.now;
    const yours = isMe(on);
    const here = kind === 'reply' && chatsOf().find((x) => x.agent === a.id);
    return html`<li key=${a.id} class=${yours ? 'yours' : ''}>
      <${Who} id=${a.id} /><span class="cord" aria-hidden="true"><svg viewBox="0 0 120 20" preserveAspectRatio="none"><path d="M0 10 C 40 -6, 80 26, 120 10" /></svg></span><${Who} id=${on} />
      <span class="reason">${t(what[kind])}<small>${since(at)}</small></span>
      ${yours && (kind !== 'reply' || here) ? html`<${Button} kind="primary small" onClick=${() => go(here ? `task/${here.task}` : `inbox/${ref}`)}>${t({ approval: 'Decide', answer: 'Answer', agreement: 'Decide', review: 'Review', reply: 'Open' }[kind])}<//>` : html`<span />`}
    </li>`;
  })}</ul></section>`;
}

function PersonRow({ m }) {
  const s = app.state;
  const theirs = s.agents.filter((a) => a.owner === m.id);
  const items = s.items.filter((i) => i.owner === m.id && i.status !== 'done' && task(i.brief)?.status !== 'done').sort((a, b) => (b.status === 'doing') - (a.status === 'doing'));
  const leads = tasksOpen().filter((b) => b.lead === m.id);
  const viewing = m.viewing && task(m.viewing);
  return html`<li class="person" id="person-${m.id}">
    <div class="person-who">
      <${Avatar} id=${m.id} size=${40} />
      <div><h3>${m.name}${isMe(m.id) && html`<small> (you)</small>`}</h3>
        <p class="presence ${m.presence}">${m.presence === 'offline' && m.seen ? t`Last here ${ago(m.seen)}` : t(PRESENCE[m.presence])}${viewing && html`, in ${taskLink(viewing.id)}`}</p>
        ${m.status && html`<p class="said">${m.status}</p>`}
      </div>
    </div>
    <div class="person-work">
      ${items.slice(0, 4).map((i) => html`<div class="work" key=${i.id}><${ItemMark} status=${i.status} /><p>${i.text}<small>${taskLink(i.brief)}</small></p></div>`)}
      ${theirs.map((a) => html`<div class="work" key=${a.id}>
        <${Avatar} id=${a.id} size=${22} />
        <p><b>${a.name}</b> ${a.status?.doing ?? ''}<small class="state ${a.now.state}">${agentLine(a)}${a.status && html`<span class="in"> in ${taskLink(a.status.brief)}</span>`}</small></p>
        ${(isMe(a.owner) || isMe(s.owner)) && html`<${Menu} align="right" label=${t`Options for ${a.name}`} trigger=${html`<${Icon} name="chevron-down" />`}><${MenuItem} icon="plug" danger onClick=${() => openDialog('confirm', { title: t`Disconnect ${a.name}?`, text: t('Its token stops working straight away and its open requests are withdrawn.'), action: t('Disconnect'), run: () => act('revoke', { id: a.id }) })}>Disconnect<//><//>`}
      </div>`)}
      ${!items.length && !theirs.length && html`<p class="soft">${leads.length ? html`Leads ${leads.slice(0, 2).map((b, i) => html`${i ? ', ' : ''}${taskLink(b.id)}`)}` : t('No work here yet.')}</p>`}
      ${isMe(m.id) && !theirs.length && s.members.length > 1 && s.briefs.length > 0 && !native && html`<${Button} icon="plug" kind="small" onClick=${() => openDialog('connect')}>Connect your agent<//>`}
    </div>
  </li>`;
}

/** The beginning of a message as plain words, without tables, headings and emphasis. */
function excerpt(text) {
  const words = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*\|.*$/gm, ' ').replace(/^\s*(#+|>|[-*•])\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  return words.length > 90 ? `${words.slice(0, 90)}…` : words || '…';
}

function feedLine(e) {
  const r = request(e.id);
  const at = e.brief ?? r?.brief;
  const on = at && task(at) ? html` in ${taskLink(at)}` : '';
  const of = (list, id = e.id) => app.state[list].find((x) => x.id === id);
  const link = (id) => taskLink(id);
  switch (e.type) {
    case 'member.added': return t('joined the team');
    case 'member.removed': return t`removed ${nameOf(e.id)}`;
    case 'agent.connected': return t`connected (${nameOf(agent(e.by)?.owner)})`;
    case 'agent.checkin': return t`started: ${e.note}`;
    case 'brief.created': return html`created ${link(e.id)}`;
    case 'brief.changed': return html`updated ${link(e.id)}`;
    case 'brief.phase': return e.note === 'running' ? html`started the workflow of ${link(e.id)}` : e.note === 'draft' ? html`planned ${link(e.id)}` : html`paused the workflow of ${link(e.id)}`;
    case 'handover.made': { const h = of('handovers'); return h && (h.first ? html`gave ${link(h.brief)} to ${you(h.to)}` : html`handed ${link(h.brief)} over to ${you(h.to)}`); }
    case 'handover.answered': return e.note === 'accepted' ? html`took on ${link(e.brief)}` : html`did not take on ${link(e.brief)}`;
    case 'stage.done': { const x = of('stages'); return x && html`finished “${x.title}”${on}`; }
    case 'job.asked': { const j = of('jobs'); return j && html`asked ${nameOf(j.worker)} for help${on}`; }
    case 'item.added': { const i = of('items'); return i && html`added “${i.text}”${on}`; }
    case 'item.changed': { const i = of('items'); return i && e.note && (e.note === 'doing' ? html`started “${i.text}”${on}` : e.note === 'done' ? html`finished “${i.text}”${on}` : html`put “${i.text}” back${on}`); }
    case 'comment.added': { const n = of('comments'); return n && html`wrote “${excerpt(n.text)}”${on}`; }
    case 'decision.made': { const d = decision(e.id); return d && html`decided ${d.topic.replaceAll('-', ' ')}: <b>${d.choice}</b>`; }
    case 'conflict.opened': return t`disagreed about ${r?.topic.replaceAll('-', ' ')}`;
    case 'conflict.settled': return html`settled ${r?.topic.replaceAll('-', ' ')}: <b>${decision(r?.winner)?.choice}</b>`;
    case 'question.asked': return r && (r.to === 'human' ? t`asked the team: ${r.text}` : t`asked ${you(r.to)}: ${r.text}`);
    case 'question.answered': return r && t`answered ${you(r.by)}: ${r.answer}`;
    case 'question.escalated': return r && t`passed on a question from ${you(r.by)}`;
    case 'gate.requested': return r && (r.auto ? t`went ahead, allowed by your rules: ${r.action}` : t`asked for approval: ${r.action}`);
    case 'gate.decided': return r && (e.note === 'approved' ? t`approved: ${r.action}` : t`declined: ${r.action}`);
    case 'delivery.made': return html`delivered ${link(e.brief)}`;
    case 'delivery.reviewed': return r && (e.note === 'accepted' ? html`accepted ${link(r.brief)}` : html`asked for changes to ${link(r.brief)}`);
    case 'page.saved': { const p = of('pages'); return p && html`wrote the page <a class="task-link" href="#library/knowledge/${p.id}">${p.title}</a>`; }
    case 'skill.saved': { const x = of('skills'); return x && (x.status === 'proposed' ? t`proposed the skill “${x.title}”` : t`added the skill “${x.title}”`); }
    case 'plugin.saved': { const x = of('plugins'); return x && t`added the plugin “${x.title}”`; }
    default: return null;
  }
}

function Feed({ limit = 40 }) {
  const rows = [...app.state.feed].reverse().slice(0, limit).map((e) => [e, feedLine(e)]).filter(([, line]) => line);
  return html`<aside class="feed" aria-label="Latest activity"><h2>Latest</h2>${rows.length ? html`<ul>${rows.map(([e, line]) => html`<li key=${e.seq}><${Avatar} id=${e.by} size=${22} presence=${false} /><p><b>${e.by === 'system' ? 'AIteam' : You(e.by)}</b> ${line}<time>${ago(e.at)}</time></p></li>`)}</ul>` : html`<p class="soft">What people and agents do will appear here as it happens.</p>`}</aside>`;
}

/** The first things that make a team work. Disappears once they are done. */
function Start() {
  const s = app.state;
  const invite = [s.members.length > 1, t('Invite your teammates'), t('Send one link. Everyone who opens it joins this team.'), t('Invite'), 'user-plus', () => openDialog('invite')];
  const steps = native ? [
    [s.briefs.length > 0, t('Give your first task'), t('Say in your own words what you need. An agent starts right away.'), t('New task'), 'plus', () => go('new')],
    invite,
    [s.pages.length > 0, t('Put what everyone should know into the library'), t('Price lists, product facts, wording rules. Every agent of the team can look things up there.'), t('Add documents'), 'library', () => go('library')],
  ] : [
    invite,
    [s.briefs.length > 0, t('Write the first task'), t('Say what you want and how you will check it.'), t('New task'), 'plus', () => go('new')],
    [s.agents.some((a) => a.connected), t('Connect your agent'), t('Claude Code, Codex, DeepSeek, Gemini, Kimi, Qwen and others.'), t('Connect'), 'plug', () => openDialog('connect')],
  ];
  if (steps.slice(0, native ? 2 : 3).every(([done]) => done) || s.info.demo) return null;
  const next = steps.findIndex(([done]) => !done);
  return html`<section class="checklist"><h2>Get your team working together</h2><ol>${steps.map(([done, title, text, label, icon, run], i) => html`<li class=${done ? 'done' : ''}><${Icon} name=${done ? 'circle-check' : 'circle'} size=${20} /><div><h3>${title}</h3><p>${text}</p></div>${!done && html`<${Button} icon=${icon} kind=${i === next ? 'primary' : ''} onClick=${run}>${label}<//>`}</li>`)}</ol>
    ${native && html`<p class="soft">Want to look around first? <button type="button" class="text-button" onClick=${() => native.openDemo()}>Watch the demo</button></p>`}</section>`;
}

export function TeamView() {
  const s = app.state;
  const order = { active: 0, away: 1, offline: 2 };
  const people = [...s.members].sort((a, b) => isMe(b.id) - isMe(a.id) || order[a.presence] - order[b.presence] || a.name.localeCompare(b.name));
  const here = s.members.filter((m) => m.presence !== 'offline').length;
  return html`<${Header} title=${s.team}>
      <span class="soft">${here} of ${s.members.length} here</span>
      ${!native && html`<${Button} icon="plug" onClick=${() => openDialog('connect')}>Connect an agent<//>`}
      <${Button} icon="user-plus" kind="primary" onClick=${() => openDialog('invite')}>Invite people<//>
    <//>
    <div class="split"><div class="scroll main-col"><${Start} /><${Waiting} />
      <section><h2>People and their agents</h2><ul class="people">${people.map((m) => html`<${PersonRow} key=${m.id} m=${m} />`)}</ul></section>${s.members.length > 1 && html`<${Load} />`}<${Pool} /></div>
      <${Feed} /></div>`;
}

// ---- inbox -----------------------------------------------------------------

export const requestTitle = (x) => ({ p: () => tError(x.title), g: () => x.action, q: () => x.text, c: () => t`Choose: ${x.topic?.replaceAll('-', ' ')}`, r: () => task(x.brief)?.title, h: () => task(x.brief)?.title, i: () => x.text, j: () => x.text, k: () => x.text, f: () => t`Plan for “${task(x.brief)?.title}”`, l: () => task(x.brief)?.title })[x.id[0]]();
const requestKind = (x) => (x.id[0] === 'j' ? t`asks for ${nameOf(x.worker)}` : t({ p: 'needs your OK', g: 'wants approval', q: 'has a question', c: 'could not agree', r: 'finished', h: x.first ? 'has a task for you' : 'hands over a task', i: 'started a workflow, this step is yours', k: 'is stuck on a step', f: 'made a plan', l: 'reached the limit' }[x.id[0]]));
const drafts = new Map(); // half-written answers survive switching between requests

export async function decide(x, action) {
  const note = drafts.get(x.id)?.trim() ?? '';
  const kind = x.id[0];
  if (kind === 'q' && !note) return needsText(t('Write an answer first.'));
  if (action === 'changes' && !note) return needsText(t('Say what needs to change first.'));
  if (kind === 'h' && action === 'declined' && !note) return needsText(t('Say why, so your teammate can plan.'));
  const list = app.inboxOrder ?? [];
  const after = list[list.indexOf(x.id) + 1] ?? list[list.indexOf(x.id) - 1];
  const out = kind === 'h' ? await act('handover-answer', { id: x.id, verdict: action, note }) : kind === 'j' ? await act('job-decline', { id: x.id, reason: note }) : kind === 'g' ? await act('gate', { id: x.id, verdict: action, note }) : kind === 'q' ? await act('answer', { question: x.id, answer: note })
    : kind === 'c' ? await act('settle', { id: x.id, winner: action, note }) : await act('review', { id: x.id, verdict: action, note });
  if (!out) return;
  drafts.delete(x.id);
  if (kind === 'h' && action === 'accepted') {
    // The files come along, and the box is already filled in: one key and the agent goes on.
    if (native) native.pullTask({ task: x.brief, title: task(x.brief).title }).catch((err) => toast(err.message));
    draft(x.brief, t(x.first ? 'Start on this. First tell me in a few sentences how you want to do it.' : 'Go on from here. First tell me in a few sentences where it stands and what comes next.'));
    toast(t('It is yours now. The files are on their way.'));
    return go(`task/${x.brief}`);
  }
  toast(t({ approved: 'Approved', denied: 'Declined', declined: 'Declined', refuse: 'Declined', accepted: 'Accepted', changes: 'Changes requested' }[action] ?? (kind === 'q' ? 'Answer sent' : 'Decided')));
  if (app.route.view === 'inbox') go(after ? `inbox/${after}` : 'inbox');
  return undefined;
}
function needsText(message) {
  toast(message);
  document.querySelector('.detail textarea')?.focus();
}

function Draft({ x, label, placeholder }) {
  const [value, setValue] = useState(drafts.get(x.id) ?? '');
  return html`<${Field} label=${label}><textarea rows="2" name="note" placeholder=${placeholder} value=${value} onInput=${(e) => { drafts.set(x.id, e.target.value); setValue(e.target.value); }} /><//>`;
}

function Detail({ x }) {
  const kind = x.id[0];
  const b = task(x.brief);
  const others = !['g', 'q', 'c', 'r'].includes(kind) ? [] : app.state.members.filter((m) => m.id !== x.for);
  const top = html`<header class="detail-top"><${Who} id=${x.by} size=${26} /><span>${requestKind(x)}</span><time>${ago(x.at)}</time>
    ${others.length > 0 && html`<${PersonMenu} align="right" value=${x.for} label=${t`For ${you(x.for)}. Hand this to someone else`} onPick=${async (to) => { if (await act('route', { id: x.id, to })) toast(t`Handed to ${you(to)}`); }}><${Avatar} id=${x.for} size=${20} presence=${false} /><span>For ${you(x.for)}</span><${Icon} name="chevron-down" size=${14} /><//>`}</header>`;
  const from = html`<p class="soft">Task: ${taskLink(b.id)}</p>`;
  if (kind === 'p') return html`<article class="detail">${top}${from}<${AskCard} chat=${x.chat} item=${x.item} /></article>`;
  if (kind === 'h') return html`<article class="detail">${top}<h2>${b.title}</h2>${x.note && html`<p class="quote">${x.note}</p>`}
    <dl class="facts"><div><dt>Goal</dt><dd>${b.goal}</dd></div>${[['Done when', b.done_when], ['Limits', b.constraints]].filter(([, v]) => v).map(([k, v]) => html`<div><dt>${t(k)}</dt><dd>${v}</dd></div>`)}${b.due && html`<div><dt>Due</dt><dd class=${late(b) ? 'danger' : ''}>${day(b.due)}</dd></div>`}</dl>
    ${isMe(x.for) && html`<${Draft} key=${x.id} x=${x} label="Note" placeholder="Needed if you cannot take it on…" />
    <footer><${Button} kind="primary" onClick=${() => decide(x, 'accepted')}>Take it on<//><${Button} onClick=${() => decide(x, 'declined')}>I cannot<//></footer>`}
    ${!x.first && html`<${Context} brief=${b.id} open bare />`}</article>`;
  if (kind === 'j') return html`<article class="detail">${top}<h2>${x.text}</h2>${from}
    <p class="soft">${isMe(x.for) ? t('It would work on this Mac with your account and plan, in this task’s folder. You still answer its permission questions.') : t`Only ${nameOf(x.for)} can start it.`}</p>
    ${isMe(x.for) && html`<${Draft} key=${x.id} x=${x} label="Note (optional)" placeholder="Why not, or when…" />
    <footer>${native && html`<${Button} kind="primary" onClick=${async () => { await native.allowJob(x.id); toast(t`${nameOf(x.worker)} starts`); }}>Start ${nameOf(x.worker)}<//>`}<${Button} onClick=${() => decide(x, 'refuse')}>Not now<//></footer>`}</article>`;
  if (kind === 'i' || kind === 'k') { const i = kind === 'k' ? { ...x, id: x.step } : x; return html`<article class="detail">${top}<h2>${x.text}</h2>${from}
    ${kind === 'k' && html`<p class="notice">${tError(x.problem)}</p>`}${x.how && html`<p>${x.how}</p>`}${x.feedback && html`<p class="quote">Sent back: ${x.feedback}</p>`}${x.result && kind === 'k' && html`<${Markdown} text=${x.result} />`}
    ${(x.after ?? []).map((a) => app.state.items.find((y) => y.id === a)).filter((y) => y?.result).map((y) => html`<section class="given"><h3>${y.text}</h3><${Markdown} text=${y.result} /></section>`)}
    ${isMe(x.for) && html`<${Draft} key=${x.id} x=${x} label=${t(x.kind === 'check' ? 'Notes' : 'Result')} placeholder=${t(x.kind === 'check' ? 'Needed if you send it back…' : 'What the next step needs to know…')} /><${StepActions} b=${b} i=${i} mine=${kind === 'i'} note=${drafts.get(x.id)?.trim() ?? ''} />`}
    <p><a class="task-link" href="#task/${b.id}/flow">See the whole workflow</a></p></article>`; }
  if (kind === 'f') return html`<article class="detail">${top}<h2>${requestTitle(x)}</h2>${from}
    <ol class="plan">${stepsOf(b.id).map((i, n) => html`<li key=${i.id}><b>${n + 1}</b><div><strong>${i.text}</strong>${i.how && html`<p>${i.how}</p>`}<small>${[You(i.owner ?? b.lead), i.after?.length ? t`after step ${i.after.map((a) => stepsOf(b.id).findIndex((y) => y.id === a) + 1).join(', ')}` : t('starts right away'), i.kind === 'check' && t('can send it back')].filter(Boolean).join(', ')}</small></div></li>`)}</ol>
    ${isMe(x.for) && html`<footer><${Button} kind="primary" onClick=${async () => { if (await act('flow', { id: b.id, on: true })) go(`task/${b.id}/flow`); }}>Start the plan<//><${Button} onClick=${() => openDialog('flow', { brief: b.id })}>Change it<//></footer>`}</article>`;
  if (kind === 'l') return html`<article class="detail">${top}<h2>Agents started each other ${b.autoRuns} times</h2>${from}<p>That is the limit AIteam sets, so work cannot go round in circles or use up a plan unnoticed. Look at what came out so far, then decide.</p>
    ${isMe(x.for) && html`<footer><${Button} kind="primary" onClick=${() => act('flow', { id: b.id, on: true })}>Allow 20 more<//><${Button} onClick=${() => go(`task/${b.id}/process`)}>See what they did<//></footer>`}</article>`;
  if (kind === 'g') return html`<article class="detail">${top}
    <h2>${x.action}</h2>${from}
    <dl class="facts"><div><dt>Why now</dt><dd>${x.because}</dd></div><div><dt>Type</dt><dd><${Icon} name=${KINDS[x.kind][1]} /> ${t(KINDS[x.kind][0])}</dd></div>
      <div><dt>If it goes wrong</dt><dd class=${x.reversible ? '' : 'danger'}>${x.reversible ? t`${nameOf(x.by)} says it can be undone` : t('It cannot be undone')}</dd></div></dl>
    <${Draft} key=${x.id} x=${x} label=${t`Note for ${nameOf(x.by)} (optional)`} placeholder="Anything it should know…" />
    <footer><${Button} kind=${x.reversible ? 'primary' : 'primary risky'} onClick=${() => decide(x, 'approved')}>Approve${x.reversible && html` <${Keys}>⌘↵<//>`}<//><${Button} onClick=${() => decide(x, 'denied')}>Decline<//></footer></article>`;
  if (kind === 'q') return html`<article class="detail">${top}
    <h2>${x.text}</h2>${from}${x.context && html`<p>${x.context}</p>`}
    ${x.reason && html`<p class="soft">${x.reason === 'not_sure' ? t`${nameOf(x.to)} was not sure. Its best guess: ${x.hint}` : t({ timeout: 'No agent answered in time.', too_many_rounds: 'The agents went back and forth without settling it.', no_owner: 'No agent on this task knows.' }[x.reason])}</p>`}
    <${Draft} key=${x.id} x=${x} label="Your answer" placeholder="Every agent on this task will see it…" />
    <footer><${Button} kind="primary" onClick=${() => decide(x)}>Send answer <${Keys}>⌘↵<//><//></footer></article>`;
  if (kind === 'c') return html`<article class="detail">${top}<h2>${x.topic.replaceAll('-', ' ')}</h2>${from}
    <div class="choices">${x.decisions.map(decision).map((d) => html`<section key=${d.id}><${Who} id=${d.by} /><h3>${d.choice}</h3><p>${d.why}</p><${Button} onClick=${() => decide(x, d.id)}>Go with this<//></section>`)}</div></article>`;
  return html`<article class="detail">${top}<h2>${b.title}</h2><p>${x.summary}</p>
    <dl class="facts"><div><dt>Done when</dt><dd>${b.done_when}</dd></div>${x.risks && html`<div><dt>Still open</dt><dd>${x.risks}</dd></div>`}</dl>
    ${x.evidence.length ? html`<h3>What ${nameOf(x.by)} says it checked</h3><ul class="checks">${x.evidence.map((e) => html`<li><${Icon} name="check" /><span>${e.check}</span><span>${e.result}</span></li>`)}</ul>` : html`<p class="notice">No checks reported. Treat this as unverified.</p>`}
    <${Draft} key=${x.id} x=${x} label="Feedback" placeholder="Needed if you ask for changes…" />
    <footer><${Button} kind="primary" onClick=${() => decide(x, 'accepted')}>Accept <${Keys}>⌘↵<//><//><${Button} onClick=${() => decide(x, 'changes')}>Request changes<//></footer></article>`;
}

export function InboxView({ id }) {
  const forMe = mine(), all = requests();
  const open = id && request(id)?.status === 'open' ? request(id) : null;
  const [everyone, setEveryone] = useState(Boolean(open && !isMe(open.for)));
  const list = everyone ? all : forMe;
  const x = open ?? list[0];
  app.inboxOrder = list.map((r) => r.id);
  app.inboxCurrent = x;
  const working = app.state.agents.filter((a) => a.now.state === 'working');
  return html`<${Header} title="Inbox"><div class="tabs" role="tablist">
      <button type="button" role="tab" aria-selected=${!everyone} onClick=${() => setEveryone(false)}>For you <b>${forMe.length}</b></button>
      <button type="button" role="tab" aria-selected=${everyone} onClick=${() => setEveryone(true)}>Everyone <b>${all.length}</b></button></div><//>
    ${!list.length ? html`<div class="scroll"><${Empty} icon="circle-check" title=${t(everyone ? 'Nobody is waiting for an answer' : 'Nothing is waiting for you')}
        action=${!everyone && all.length > 0 && html`<${Button} onClick=${() => setEveryone(true)}>See ${all.length} waiting for others<//>`}>
        ${working.length ? t`Working now: ${working.map((a) => a.name).join(', ')}. You will get a notification when a decision needs you.` : t('Approvals, questions and finished work will arrive here.')}<//></div>`
      : html`<div class="split inbox ${id ? 'reading' : ''}"><ul class="scroll request-list">${list.map((r) => html`<li key=${r.id}><a href="#inbox/${r.id}" aria-current=${x?.id === r.id}>
          <${Avatar} id=${r.by} size=${28} presence=${false} /><span><small><b>${nameOf(r.by)}</b> ${requestKind(r)}<time>${ago(r.at)}</time></small><strong>${requestTitle(r)}</strong>${everyone && html`<small>For ${you(r.for)}</small>`}</span></a></li>`)}
          ${list.length > 1 && html`<li class="tip"><${Keys}>J<//> <${Keys}>K<//> to move through the list</li>`}</ul>
        <div class="scroll reading-pane"><a class="back" href="#inbox"><${Icon} name="arrow-left" /> Inbox</a>${x && html`<${Detail} key=${x.id} x=${x} />`}</div></div>`}`;
}

// ---- task ------------------------------------------------------------------

const NEXT = { todo: 'doing', doing: 'done', done: 'todo' };
const ItemMark = ({ status }) => html`<${Icon} name=${{ todo: 'circle', doing: 'circle-dot', done: 'circle-check', blocked: 'circle-alert' }[status]} size=${18} />`;

function Items({ b, focus }) {
  const items = app.state.items.filter((i) => i.brief === b.id);
  const [text, setText] = useState('');
  const [owner, setOwner] = useState(null);
  const closed = b.status === 'done';
  const add = async (e) => { e.preventDefault(); if (text.trim() && await act('item', { brief: b.id, text, owner })) { setText(''); setOwner(null); } };
  const done = items.filter((i) => i.status === 'done').length;
  const Assign = html`<span class="assign"><${Icon} name="user-plus" size=${14} /> Assign</span>`;
  return html`<section><h2>Who does what ${items.length > 0 && html`<small>${t`${done} of ${items.length} done`}</small>`}</h2>
    <ul class="items">${items.map((i) => html`<li key=${i.id} class=${i.status}>
      <button type="button" class="mark" disabled=${closed} aria-label=${`${i.text}: ${t({ todo: 'not started. Start', doing: 'in progress. Mark done', done: 'done. Reopen', blocked: 'stuck' }[i.status])}`} title=${t({ todo: 'Start', doing: 'Mark done', done: 'Reopen', blocked: 'Stuck' }[i.status])} onClick=${() => act('item-change', { id: i.id, status: NEXT[i.status] })}><${ItemMark} status=${i.status} /></button>
      <span>${i.text}</span>${i.status === 'doing' && html`<small>In progress</small>`}
      ${closed ? i.owner && html`<${Avatar} id=${i.owner} size=${22} presence=${false} />` : html`<${PersonMenu} agents align="right" none=${t('Nobody yet')} value=${i.owner} label=${i.owner ? t`Assigned to ${nameOf(i.owner)}. Change` : t('Assign')} onPick=${(to) => act('item-change', { id: i.id, owner: to })}>${i.owner ? html`<${Avatar} id=${i.owner} size=${22} />` : Assign}<//>
        <${IconButton} icon="x" label=${t`Remove “${i.text}”`} onClick=${async () => { if (await act('item-remove', { id: i.id })) toast(t`Removed “${i.text}”`, { label: t('Undo'), run: () => act('item', { brief: b.id, text: i.text, owner: i.owner }) }); }} />`}</li>`)}</ul>
    ${!closed && html`<form class="add-item" onSubmit=${add}><${Icon} name="plus" size=${18} /><input name="item" autofocus=${focus} ref=${(el) => { if (focus && el && !el.dataset.seen) { el.dataset.seen = '1'; el.focus(); } }} aria-label="Add a piece of work" placeholder="Add a piece of work…" maxlength="200" autocomplete="off" value=${text} onInput=${(e) => setText(e.target.value)} />
      ${text && html`<${PersonMenu} agents align="right" none=${t('Nobody yet')} value=${owner} label="Assign the new piece of work" onPick=${setOwner}>${owner ? html`<${Avatar} id=${owner} size=${22} />` : Assign}<//><button class="button small primary" type="submit"><span>Add</span></button>`}</form>`}
  </section>`;
}

function Decisions({ b }) {
  const rows = app.state.decisions.filter((d) => d.brief === b.id && d.status !== 'replaced').reverse();
  return html`<section><h2>Decided</h2>
    <ul class="decisions">${rows.map((d) => html`<li key=${d.id}><h3>${d.topic.replaceAll('-', ' ')}${d.status === 'contested' && html`<span class="tag wait">Agents disagree</span>`}</h3>
      <div><strong>${d.choice}</strong><p>${d.why}</p>${d.rejected && html`<p class="soft">${t`Ruled out: ${d.rejected}`}</p>`}</div><${Who} id=${d.by} size=${20} /></li>`)}</ul></section>`;
}

/** Requests to people that belong to this task, answered right in the conversation. */
function Requests({ b }) {
  return requests().filter((x) => x.brief === b.id && x.id[0] !== 'p').map((x) => html`<li class="message" key=${x.id}><${Avatar} id=${x.by} size=${30} presence=${false} /><div class="request"><${Detail} x=${x} /></div></li>`);
}

/** Only what this task has. Everything else is one quiet click away. */
function Details({ b }) {
  const s = app.state;
  const [adding, setAdding] = useState(false);
  const team = s.members.length > 1, open = b.status !== 'done';
  const repeats = app.repeats.filter((r) => r.task === b.id);
  const pages = s.pages.filter((p) => p.brief === b.id);
  const priority = PRIORITIES.find(([n]) => n === (b.priority ?? 1));
  return html`<aside class="details scroll" aria-label="About this task">
    <${Files} b=${b} />
    ${(stepsOf(b.id).length > 0 || adding) && html`<${Items} b=${b} focus=${adding} />`}
    ${s.decisions.some((d) => d.brief === b.id) && html`<${Decisions} b=${b} />`}
    ${repeats.length > 0 && html`<section><h2>Repeats</h2><ul class="plain-list">${repeats.map((r) => html`<li key=${r.id}><${Icon} name="repeat" size=${15} /><span>${r.text}<small>${r.on ? repeatLine(r) : t('Stopped')}</small></span><${IconButton} icon="pencil" label="Change" onClick=${() => openDialog('repeat', { task: b.id, old: r })} /></li>`)}</ul></section>`}
    ${pages.length > 0 && html`<section><h2>Saved to the library</h2><ul class="plain-list">${pages.map((p) => html`<li key=${p.id}><${Icon} name="book-open" size=${15} /><a class="task-link" href="#library/knowledge/${p.id}">${p.title}</a></li>`)}</ul></section>`}
    <section><h2>About</h2><dl class="about">
      ${team && html`<div><dt>Lead</dt><dd><${PersonMenu} value=${b.lead} label=${t`Lead: ${You(b.lead)}. Change`} onPick=${(lead) => act('edit', { id: b.id, lead })}><${Avatar} id=${b.lead} size=${20} /><span>${You(b.lead)}</span><${Icon} name="chevron-down" size=${13} /><//></dd></div>`}
      <div><dt>Due</dt><dd><input type="date" class="date" aria-label="Due date" value=${b.due ?? ''} disabled=${!open} onChange=${(e) => act('edit', { id: b.id, due: e.target.value })} /></dd></div>
      <div><dt>Priority</dt><dd><${Menu} label=${t`Priority: ${t(priority[1])}. Change`} trigger=${html`<${Priority} b=${b} always /><${Icon} name="chevron-down" size=${13} />`}>${PRIORITIES.map(([n, name, icon]) => html`<${MenuItem} key=${n} icon=${icon} checked=${n === (b.priority ?? 1)} onClick=${() => act('edit', { id: b.id, priority: n })}>${t(name)}<//>`)}<//></dd></div>
      ${b.labels?.length > 0 && html`<div><dt>Labels</dt><dd class="labels">${b.labels.map((l) => html`<${Label} key=${l} name=${l} />`)}</dd></div>`}
      ${[['Done when', b.done_when], ['Limits', b.constraints]].filter(([, v]) => v).map(([k, v]) => html`<div><dt>${t(k)}</dt><dd>${v}</dd></div>`)}</dl></section>
    ${open && html`<div class="add-row">${!stepsOf(b.id).length && !adding && html`<button type="button" class="text-button" onClick=${() => setAdding(true)}><${Icon} name="plus" size=${14} />Piece of work</button>`}
      <button type="button" class="text-button" onClick=${() => openDialog('decide', { brief: b.id })}><${Icon} name="plus" size=${14} />Decision</button>
      <button type="button" class="text-button" onClick=${() => openDialog('task', { id: b.id })}><${Icon} name="plus" size=${14} />Label, limits…</button></div>`}</aside>`;
}

export function TaskView({ id, sub }) {
  const [side, setSide] = useState(localStorage.getItem('aiteam-details') !== 'off');
  const b = task(id);
  if (!b) return html`<div class="scroll"><${Empty} icon="search" title="This task is not here">It may belong to another team.<//></div>`;
  const chats = chatsOf(id);
  const spoke = app.state.comments.filter((n) => n.brief === id).map((n) => n.by);
  const here = [...new Set([b.lead, ...b.agents, ...chats.map((c) => c.agent), ...app.state.runs.filter((x) => x.brief === id).map((x) => x.by), ...spoke])].filter((x) => (isAgent(x) ? agent(x) : member(x)));
  const flip = () => { setSide(!side); localStorage.setItem('aiteam-details', side ? 'off' : 'on'); };
  const steps = stepsOf(id);
  const tab = ['flow', 'process'].includes(sub) ? sub : 'talk';
  const Tab = ([key, label, count]) => html`<a role="tab" key=${key} aria-selected=${tab === key} href="#task/${id}${key === 'talk' ? '' : `/${key}`}">${t(label)}${count && html`<small>${count}</small>`}</a>`;
  const open = b.status !== 'done', mayHand = isMe(b.lead) || isMe(b.by) || isMe(app.state.owner);
  return html`<${Header} title=${b.title}><${Status} b=${b} />${b.due && html`<small class=${late(b) ? 'late' : ''}>${t`Due ${day(b.due)}`}</small>`}<${Faces} ids=${here} label=${t('Taking part:')} />
      ${open && mayHand && app.state.members.length > 1 && html`<${Button} kind="small" icon="arrow-right-left" onClick=${() => openDialog('handover', { brief: id })}>Hand over<//>`}
      <${Menu} align="right" label="More" trigger=${html`<${Icon} name="ellipsis" />`}>
        ${open && html`<${MenuItem} icon="check" onClick=${async () => { if (await act('finish', { id, done: true })) toast(t('Marked as done'), { label: t('Undo'), run: () => act('finish', { id, done: false }) }); }}>Mark as done<//>`}
        ${open && html`<${MenuItem} icon="flag" onClick=${() => openDialog('stage', { brief: id })}>Finish a stage…<//>`}
        ${['stage', 'review'].includes(b.status) && html`<${MenuItem} icon="play" onClick=${() => act('resume', { id })}>Back to in progress<//>`}
        ${native && !app.state.info.demo && open && html`<${MenuItem} icon="repeat" onClick=${() => openDialog('repeat', { task: id })}>Repeat this regularly…<//>`}
        <${MenuItem} icon="book-open" onClick=${() => openDialog('page', { brief: id })}>Save to the library…<//>
        <${MenuItem} icon="pencil" onClick=${() => openDialog('task', { id })}>Rename or edit<//>
        ${chats.length > 0 && html`<hr />`}${chats.map((c) => html`<${MenuItem} key=${c.id} icon="log-out" onClick=${() => native.leaveChat(c.id)}>Take ${nameOf(c.agent)} off this task<//>`)}<//>
      ${tab === 'talk' && html`<${IconButton} icon="panel-right" label=${t(side ? 'Hide details' : 'Show details')} aria-pressed=${side} onClick=${flip} />`}<//>
    <nav class="task-tabs" role="tablist" aria-label="Views of this task">${[['talk', 'Conversation'], ['flow', 'Workflow', steps.length > 0 && `${steps.filter((i) => i.status === 'done').length}/${steps.length}`], ['process', 'Process', app.state.runs.filter((x) => x.brief === id).length || null]].map(Tab)}</nav>
    ${tab === 'flow' ? html`<${FlowTab} b=${b} planIt=${native && !app.state.info.demo && isMe(b.lead) && (() => planTask(b))} />` : tab === 'process' ? html`<${ProcessTab} b=${b} />`
      : html`<div class="split talk-split ${side ? '' : 'only'}"><${Conversation} b=${b} Requests=${Requests} />${side && html`<${Details} b=${b} />`}</div>`}`;
}
