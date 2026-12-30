// The four screens: team, inbox, task and settings.
import { html, useState, useEffect, useRef, native, app, act, go, toast, openDialog, isAgent, isMe, you, You, nameOf, member, agent, task, decision, request, requests, mine, tasksOpen,
  ago, since, PRESENCE, KINDS, TASK_STATUS, Icon, Avatar, Who, Faces, Button, IconButton, Keys, Field, Menu, MenuItem, PersonMenu, Empty, agentLine, sessionsOf } from './ui.js';
import { SessionArea, SessionTabs, StartHere } from './sessions.js';

const taskLink = (id) => html`<a class="task-link" href="#task/${id}">${task(id)?.title}</a>`;
const Header = ({ title, children, back }) => html`<header class="bar">${back}<h1>${title}</h1><div class="bar-end">${children}</div></header>`;

// ---- team ------------------------------------------------------------------

/** Who is waiting for whom. Drawn as a cord between the two, because that is what is holding work up. */
function Waiting() {
  const rows = app.state.agents.filter((a) => a.now.state === 'waiting').sort((a, b) => a.now.since - b.now.since);
  if (!rows.length) return null;
  const what = { approval: 'needs approval', answer: 'asked a question', agreement: 'disagrees', review: 'finished, needs a review', reply: 'is waiting for a reply' };
  return html`<section class="waiting"><h2>Held up</h2><ul>${rows.map((a) => {
    const { on, for: kind, ref, since: at } = a.now;
    const yours = isMe(on);
    const here = kind === 'reply' && sessionsOf().find((x) => x.agent === a.id);
    return html`<li key=${a.id} class=${yours ? 'yours' : ''}>
      <${Who} id=${a.id} /><span class="cord" aria-hidden="true"><svg viewBox="0 0 120 20" preserveAspectRatio="none"><path d="M0 10 C 40 -6, 80 26, 120 10" /></svg></span><${Who} id=${on} />
      <span class="reason">${what[kind]}<small>${since(at)}</small></span>
      ${yours && (kind !== 'reply' || here) ? html`<${Button} kind="primary small" onClick=${() => go(here ? `task/${here.task}/${here.id}` : `inbox/${ref}`)}>${{ approval: 'Decide', answer: 'Answer', agreement: 'Decide', review: 'Review', reply: 'Open' }[kind]}<//>` : html`<span />`}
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
        <p class="presence ${m.presence}">${m.presence === 'offline' && m.seen ? `Last here ${ago(m.seen)}` : PRESENCE[m.presence]}${viewing && html`, in ${taskLink(viewing.id)}`}</p>
        ${m.status && html`<p class="said">${m.status}</p>`}
      </div>
    </div>
    <div class="person-work">
      ${items.slice(0, 4).map((i) => html`<div class="work" key=${i.id}><${ItemMark} status=${i.status} /><p>${i.text}<small>${taskLink(i.brief)}</small></p></div>`)}
      ${theirs.map((a) => html`<div class="work" key=${a.id}>
        <${Avatar} id=${a.id} size=${22} />
        <p><b>${a.name}</b> ${a.status?.doing ?? ''}<small class="state ${a.now.state}">${agentLine(a)}${a.status && html`<span class="in"> in ${taskLink(a.status.brief)}</span>`}</small></p>
        ${(isMe(a.owner) || isMe(s.owner)) && html`<${Menu} align="right" label="Options for ${a.name}" trigger=${html`<${Icon} name="chevron-down" />`}><${MenuItem} icon="plug" danger onClick=${() => openDialog('confirm', { title: `Disconnect ${a.name}?`, text: 'Its token stops working straight away and its open requests are withdrawn.', action: 'Disconnect', run: () => act('revoke', { id: a.id }) })}>Disconnect<//><//>`}
      </div>`)}
      ${!items.length && !theirs.length && html`<p class="soft">${leads.length ? html`Leads ${leads.slice(0, 2).map((b, i) => html`${i ? ', ' : ''}${taskLink(b.id)}`)}` : isMe(m.id) ? 'No work here yet.' : 'No work or agents here yet.'}</p>`}
      ${isMe(m.id) && !theirs.length && s.members.length > 1 && s.briefs.length > 0 && !native && html`<${Button} icon="plug" kind="small" onClick=${() => openDialog('connect')}>Connect your agent<//>`}
    </div>
  </li>`;
}

function feedLine(e, inside) {
  const r = request(e.id);
  const t = e.brief ?? r?.brief;
  const on = !inside && t && task(t) ? html` in ${taskLink(t)}` : '';
  switch (e.type) {
    case 'member.added': return 'joined the team';
    case 'member.removed': return html`removed ${nameOf(e.id)}`;
    case 'agent.connected': return html`connected, ${isMe(agent(e.by)?.owner) ? 'your agent' : `${nameOf(agent(e.by)?.owner)}’s agent`}`;
    case 'agent.checkin': return html`started: ${e.note}`;
    case 'brief.created': return html`created ${taskLink(e.id)}`;
    case 'brief.changed': return html`updated ${taskLink(e.id)}`;
    case 'item.added': { const i = app.state.items.find((x) => x.id === e.id); return i && html`added “${i.text}”${on}`; }
    case 'item.changed': { const i = app.state.items.find((x) => x.id === e.id); return i && e.note && html`${{ doing: 'started', done: 'finished', todo: 'put back' }[e.note]} “${i.text}”${on}`; }
    case 'comment.added': { const n = app.state.comments.find((x) => x.id === e.id); return n && html`wrote “${n.text.length > 90 ? `${n.text.slice(0, 90)}…` : n.text}”${on}`; }
    case 'decision.made': { const d = decision(e.id); return d && html`decided ${d.topic.replaceAll('-', ' ')}: <b>${d.choice}</b>`; }
    case 'conflict.opened': return html`disagreed about ${r?.topic.replaceAll('-', ' ')}`;
    case 'conflict.settled': return html`settled ${r?.topic.replaceAll('-', ' ')}: <b>${decision(r?.winner)?.choice}</b>`;
    case 'question.asked': return r && html`asked ${r.to === 'human' ? 'the team' : you(r.to)}: ${r.text}`;
    case 'question.answered': return r && html`answered ${you(r.by)}: ${r.answer}`;
    case 'question.escalated': return r && html`passed on a question from ${you(r.by)}`;
    case 'gate.requested': return r && (r.auto ? html`went ahead, allowed by your rules: ${r.action}` : html`asked for approval: ${r.action}`);
    case 'gate.decided': return r && html`${e.note} ${r.action}`;
    case 'delivery.made': return html`handed over ${inside ? 'the work' : taskLink(e.brief)}`;
    case 'delivery.reviewed': return r && html`${e.note === 'accepted' ? 'accepted' : 'asked for changes to'} ${inside ? 'the work' : taskLink(r.brief)}`;
    default: return null;
  }
}

function Feed({ limit = 40 }) {
  const rows = [...app.state.feed].reverse().slice(0, limit).map((e) => [e, feedLine(e)]).filter(([, line]) => line);
  return html`<aside class="feed" aria-label="Latest activity"><h2>Latest</h2>${rows.length ? html`<ul>${rows.map(([e, line]) => html`<li key=${e.seq}><${Avatar} id=${e.by} size=${22} presence=${false} /><p><b>${e.by === 'system' ? 'AIteam' : You(e.by)}</b> ${line}<time>${ago(e.at)}</time></p></li>`)}</ul>` : html`<p class="soft">What people and agents do will appear here as it happens.</p>`}</aside>`;
}

/** The first three things that make a team work. Disappears once they are done. */
function Start() {
  const s = app.state;
  const steps = [
    [s.members.length > 1, 'Invite your teammates', 'Send one link. Everyone who opens it joins this team.', 'Invite', 'user-plus', () => openDialog('invite')],
    [s.briefs.length > 0, 'Write the first task', 'Say what you want and how you will check it.', 'New task', 'plus', () => openDialog('task')],
    native ? [s.agents.some((a) => a.connected), 'Start an agent on it', 'Claude, Codex, Gemini, Kimi, Qwen and others run inside AIteam.', 'Start', 'play', () => (tasksOpen()[0] ? openDialog('start', { id: tasksOpen()[0].id }) : openDialog('task'))]
      : [s.agents.some((a) => a.connected), 'Connect your agent', 'Claude Code, Codex, Gemini, Kimi, Qwen and others.', 'Connect', 'plug', () => openDialog('connect')],
  ];
  if (steps.every(([done]) => done) || s.info.demo) return null;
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
      <${Button} icon="plug" onClick=${() => openDialog('connect')}>Connect an agent<//>
      <${Button} icon="user-plus" kind="primary" onClick=${() => openDialog('invite')}>Invite people<//>
    <//>
    <div class="split"><div class="scroll main-col"><${Start} /><${Waiting} />
      <section><h2>People and their agents</h2><ul class="people">${people.map((m) => html`<${PersonRow} key=${m.id} m=${m} />`)}</ul></section></div>
      <${Feed} /></div>`;
}

// ---- inbox -----------------------------------------------------------------

const requestTitle = (x) => ({ g: x.action, q: x.text, c: `Choose: ${x.topic?.replaceAll('-', ' ')}`, r: task(x.brief)?.title })[x.id[0]];
const requestKind = (x) => ({ g: 'wants approval', q: 'has a question', c: 'could not agree', r: 'finished' })[x.id[0]];
const drafts = new Map(); // half-written answers survive switching between requests

export async function decide(x, action) {
  const note = drafts.get(x.id)?.trim() ?? '';
  const kind = x.id[0];
  if (kind === 'q' && !note) return needsText('Write an answer first.');
  if (action === 'changes' && !note) return needsText('Say what needs to change first.');
  const list = app.inboxOrder ?? [];
  const after = list[list.indexOf(x.id) + 1] ?? list[list.indexOf(x.id) - 1];
  const out = kind === 'g' ? await act('gate', { id: x.id, verdict: action, note }) : kind === 'q' ? await act('answer', { question: x.id, answer: note })
    : kind === 'c' ? await act('settle', { id: x.id, winner: action, note }) : await act('review', { id: x.id, verdict: action, note });
  if (!out) return;
  drafts.delete(x.id);
  toast({ approved: 'Approved', denied: 'Declined', accepted: 'Accepted', changes: 'Changes requested' }[action] ?? (kind === 'q' ? 'Answer sent' : 'Decided'));
  if (app.route.view === 'inbox') go(after ? `inbox/${after}` : 'inbox');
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
  const others = app.state.members.filter((m) => m.id !== x.for);
  const top = html`<header class="detail-top"><${Who} id=${x.by} size=${26} /><span>${requestKind(x)}</span><time>${ago(x.at)}</time>
    ${others.length > 0 && html`<${PersonMenu} align="right" value=${x.for} label="Hand this to someone else" onPick=${async (to) => { if (await act('route', { id: x.id, to })) toast(`Handed to ${you(to)}`); }}><${Avatar} id=${x.for} size=${20} presence=${false} /><span>For ${you(x.for)}</span><${Icon} name="chevron-down" size=${14} /><//>`}</header>`;
  const from = html`<p class="soft">Task: ${taskLink(b.id)}</p>`;
  if (kind === 'g') return html`<article class="detail">${top}
    <h2>${x.action}</h2>${from}
    <dl class="facts"><div><dt>Why now</dt><dd>${x.because}</dd></div><div><dt>Type</dt><dd><${Icon} name=${KINDS[x.kind][1]} /> ${KINDS[x.kind][0]}</dd></div>
      <div><dt>If it goes wrong</dt><dd class=${x.reversible ? '' : 'danger'}>${x.reversible ? `${nameOf(x.by)} says it can be undone` : 'It cannot be undone'}</dd></div></dl>
    <${Draft} key=${x.id} x=${x} label="Note for ${nameOf(x.by)} (optional)" placeholder="Anything it should know…" />
    <footer><${Button} kind=${x.reversible ? 'primary' : 'primary risky'} onClick=${() => decide(x, 'approved')}>Approve${x.reversible && html` <${Keys}>⌘↵<//>`}<//><${Button} onClick=${() => decide(x, 'denied')}>Decline<//></footer></article>`;
  if (kind === 'q') return html`<article class="detail">${top}
    <h2>${x.text}</h2>${from}${x.context && html`<p>${x.context}</p>`}
    ${x.reason && html`<p class="soft">${{ timeout: 'No agent answered in time.', not_sure: `${nameOf(x.to)} was not sure. Its best guess: ${x.hint}`, too_many_rounds: 'The agents went back and forth without settling it.', no_owner: 'No agent on this task knows.' }[x.reason]}</p>`}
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
    ${!list.length ? html`<div class="scroll"><${Empty} icon="circle-check" title=${everyone ? 'Nobody is waiting for an answer' : 'Nothing is waiting for you'}
        action=${!everyone && all.length > 0 && html`<${Button} onClick=${() => setEveryone(true)}>See ${all.length} waiting for others<//>`}>
        ${working.length ? `${working.map((a) => a.name).join(', ')} ${working.length === 1 ? 'is' : 'are'} working. You will get a notification when a decision needs you.` : 'Approvals, questions and finished work will arrive here.'}<//></div>`
      : html`<div class="split inbox ${id ? 'reading' : ''}"><ul class="scroll request-list">${list.map((r) => html`<li key=${r.id}><a href="#inbox/${r.id}" aria-current=${x?.id === r.id}>
          <${Avatar} id=${r.by} size=${28} presence=${false} /><span><small><b>${nameOf(r.by)}</b> ${requestKind(r)}<time>${ago(r.at)}</time></small><strong>${requestTitle(r)}</strong>${everyone && html`<small>For ${you(r.for)}</small>`}</span></a></li>`)}
          ${list.length > 1 && html`<li class="tip"><${Keys}>J<//> <${Keys}>K<//> to move through the list</li>`}</ul>
        <div class="scroll reading-pane"><a class="back" href="#inbox"><${Icon} name="arrow-left" /> Inbox</a>${x && html`<${Detail} key=${x.id} x=${x} />`}</div></div>`}`;
}

// ---- task ------------------------------------------------------------------

const NEXT = { todo: 'doing', doing: 'done', done: 'todo' };
const ItemMark = ({ status }) => html`<${Icon} name=${{ todo: 'circle', doing: 'circle-dot', done: 'circle-check' }[status]} size=${18} />`;

function Items({ b }) {
  const items = app.state.items.filter((i) => i.brief === b.id);
  const [text, setText] = useState('');
  const [owner, setOwner] = useState(null);
  const closed = b.status === 'done';
  const add = async (e) => { e.preventDefault(); if (text.trim() && await act('item', { brief: b.id, text, owner })) { setText(''); setOwner(null); } };
  const done = items.filter((i) => i.status === 'done').length;
  return html`<section><h2>Who does what ${items.length > 0 && html`<small>${done} of ${items.length} done</small>`}</h2>
    <ul class="items">${items.map((i) => html`<li key=${i.id} class=${i.status}>
      <button type="button" class="mark" disabled=${closed} aria-label="${i.text}: ${{ todo: 'not started. Start', doing: 'in progress. Mark done', done: 'done. Reopen' }[i.status]}" title=${{ todo: 'Start', doing: 'Mark done', done: 'Reopen' }[i.status]} onClick=${() => act('item-change', { id: i.id, status: NEXT[i.status] })}><${ItemMark} status=${i.status} /></button>
      <span>${i.text}</span>${i.status === 'doing' && html`<small>In progress</small>`}
      ${closed ? i.owner && html`<${Avatar} id=${i.owner} size=${22} presence=${false} />` : html`<${PersonMenu} agents align="right" none="Nobody yet" value=${i.owner} label=${i.owner ? `Assigned to ${nameOf(i.owner)}. Change` : 'Assign'} onPick=${(to) => act('item-change', { id: i.id, owner: to })}>${i.owner ? html`<${Avatar} id=${i.owner} size=${22} />` : html`<span class="assign"><${Icon} name="user-plus" size=${14} /> Assign</span>`}<//>
        <${IconButton} icon="x" label="Remove “${i.text}”" onClick=${() => act('item-remove', { id: i.id })} />`}</li>`)}</ul>
    ${!closed && html`<form class="add-item" onSubmit=${add}><${Icon} name="plus" size=${18} /><input name="item" aria-label="Add a piece of work" placeholder="Add a piece of work…" maxlength="200" autocomplete="off" value=${text} onInput=${(e) => setText(e.target.value)} />
      ${text && html`<${PersonMenu} agents align="right" none="Nobody yet" value=${owner} label="Assign the new piece of work" onPick=${setOwner}>${owner ? html`<${Avatar} id=${owner} size=${22} />` : html`<span class="assign"><${Icon} name="user-plus" size=${14} /> Assign</span>`}<//><button class="button small primary" type="submit"><span>Add</span></button>`}</form>`}
  </section>`;
}

function Decisions({ b }) {
  const rows = app.state.decisions.filter((d) => d.brief === b.id && d.status !== 'replaced').reverse();
  return html`<section><h2>Decided <span class="push">${b.status !== 'done' && html`<${Button} kind="small" onClick=${() => openDialog('decide', { brief: b.id })}>Make a decision<//>`}</span></h2>
    ${rows.length ? html`<ul class="decisions">${rows.map((d) => html`<li key=${d.id}><h3>${d.topic.replaceAll('-', ' ')}${d.status === 'contested' && html`<span class="tag wait">Agents disagree</span>`}</h3>
      <div><strong>${d.choice}</strong><p>${d.why}</p>${d.rejected && html`<p class="soft">Ruled out: ${d.rejected}</p>`}</div><${Who} id=${d.by} size=${20} /></li>`)}</ul>`
      : html`<p class="soft">When an agent makes a choice that affects others, it is recorded here with the reason, and every other agent reads it.</p>`}</section>`;
}

function Discussion({ b }) {
  const s = app.state;
  const [text, setText] = useState('');
  const [pick, setPick] = useState(0);
  const input = useRef(), list = useRef();
  const talk = s.comments.filter((n) => n.brief === b.id).map((n) => ({ ...n, talk: true }));
  const events = s.feed.filter((e) => ['conflict.settled', 'gate.decided', 'delivery.made', 'delivery.reviewed', 'question.answered', 'item.changed'].includes(e.type) && (e.brief ?? request(e.id)?.brief) === b.id && (e.type !== 'item.changed' || e.note === 'done'));
  const rows = [...talk, ...events].sort((x, y) => x.at - y.at);
  useEffect(() => { list.current.scrollTop = list.current.scrollHeight; }, [rows.length]);
  const typed = /(?:^|\s)@([^@\n]{0,30})$/.exec(text)?.[1].toLowerCase();
  const names = typed === undefined ? [] : [...s.members, ...s.agents].filter((x) => !isMe(x.id) && x.name.toLowerCase().startsWith(typed)).slice(0, 6);
  const mention = (x) => { setText(text.replace(/@[^@\n]{0,30}$/, `@${x.name} `)); setPick(0); input.current.focus(); };
  const send = async () => { if (text.trim() && await act('comment', { brief: b.id, text })) setText(''); };
  const key = (e) => {
    if (e.isComposing) return;
    if (names.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); return setPick((pick + (e.key === 'ArrowDown' ? 1 : names.length - 1)) % names.length); }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return mention(names[pick] ?? names[0]); }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };
  const words = (n) => n.mentions.reduce((parts, id) => parts.flatMap((p) => (typeof p !== 'string' ? [p] : p.split(new RegExp(`(@${nameOf(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i')).map((x, i) => (i % 2 ? html`<mark class=${isMe(id) ? 'to-you' : ''}>${x}</mark>` : x)))), [n.text]);
  const here = s.members.filter((m) => m.viewing === b.id && !isMe(m.id) && m.presence === 'active');
  return html`<aside class="talk" aria-label="Discussion"><h2>Discussion ${here.length > 0 && html`<span class="push here"><${Faces} ids=${here.map((m) => m.id)} size=${20} label="Here now:" /> here now</span>`}</h2>
    <ul class="scroll" ref=${list} aria-live="polite">${rows.length ? rows.map((n) => (n.talk ? html`<li class="message" key=${n.id}><${Avatar} id=${n.by} size=${28} presence=${false} /><div><p class="by"><b>${You(n.by)}</b>${isAgent(n.by) && html` <small>agent</small>`}<time>${ago(n.at)}</time></p><p>${words(n)}</p></div></li>`
      : html`<li class="event" key=${n.seq}><p><b>${You(n.by)}</b> ${feedLine(n, true)}</p></li>`))
      : html`<li class="quiet"><p class="soft">Talk about this task here. People see it straight away, and agents working on it read it the next time they check in. Type @ to mention someone.</p></li>`}</ul>
    <div class="composer">${names.length > 0 && html`<div class="mention-list" role="listbox" aria-label="People and agents">${names.map((x, i) => html`<button type="button" role="option" aria-selected=${i === pick} key=${x.id} onClick=${() => mention(x)}><${Avatar} id=${x.id} size=${22} />${x.name}</button>`)}</div>`}
      <textarea ref=${input} name="message" rows="2" maxlength="2000" aria-label="Message" placeholder="Message people and agents on this task…" value=${text} onInput=${(e) => { setText(e.target.value); setPick(0); }} onKeyDown=${key} />
      <${IconButton} icon="send-horizontal" label="Send" disabled=${!text.trim()} onClick=${send} /></div></aside>`;
}

export function TaskView({ id, sub }) {
  const [all, setAll] = useState(false);
  const b = task(id);
  if (!b) return html`<div class="scroll"><${Empty} icon="search" title="This task is not here">It may belong to another team.<//></div>`;
  const waiting = requests().filter((x) => x.brief === id);
  const on = [...new Set([...b.agents, ...app.state.agents.filter((a) => a.status?.brief === id).map((a) => a.id)])].filter((a) => agent(a));
  const last = app.state.deliveries.findLast((d) => d.brief === id && d.status !== 'replaced');
  const toggle = (a) => act('edit', { id, agents: b.agents.includes(a) ? b.agents.filter((x) => x !== a) : [...b.agents, a] });
  const free = app.state.agents;
  return html`<${Header} title=${b.title}><span class="tag ${b.status}">${TASK_STATUS[b.status]}</span>
      <${PersonMenu} align="right" value=${b.lead} label="Lead: ${nameOf(b.lead)}. Change" onPick=${(lead) => act('edit', { id, lead })}><${Avatar} id=${b.lead} size=${22} /><span>${isMe(b.lead) ? 'You lead' : `${nameOf(b.lead)} leads`}</span><//>
      ${(on.length > 0 || !native) && html`<${Menu} align="right" label="Agents on this task" trigger=${on.length ? html`<${Faces} ids=${on} label="Agents:" />` : html`<${Icon} name="plug" /><span>Add an agent</span>`}>
        ${free.length ? free.map((a) => html`<${MenuItem} key=${a.id} checked=${b.agents.includes(a.id)} onClick=${() => toggle(a.id)}><${Avatar} id=${a.id} size=${22} /> ${a.name}<//>`) : html`<${MenuItem} icon="plug" onClick=${() => openDialog('connect')}>Connect an agent<//>`}<//>`}
      ${b.status !== 'done' && html`<${IconButton} icon="pencil" label="Edit task" onClick=${() => openDialog('task', { id })} />`}<//>
    <${SessionTabs} id=${id} current=${sub} all=${all} onAll=${() => setAll(!all)} />
    ${sub ? html`<${SessionArea} id=${id} current=${sub} all=${all} Talk=${Discussion} />` : html`<div class="split"><div class="scroll main-col">
      ${waiting.length > 0 && html`<a class="banner" href="#inbox/${waiting[0].id}"><${Icon} name="clock" /><span><b>${waiting.length === 1 ? '1 request is waiting' : `${waiting.length} requests are waiting`}</b> for ${[...new Set(waiting.map((x) => you(x.for)))].join(' and ')}</span><span class="push">Open</span></a>`}
      <${StartHere} b=${b} />
      <dl class="goal">${[['Goal', b.goal], ['Done when', b.done_when], ['Limits', b.constraints]].filter(([, v]) => v).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
      <${Items} b=${b} /><${Decisions} b=${b} />
      ${last && html`<section><h2>Handed over</h2><div class="handed"><p><${Who} id=${last.by} /> <time>${ago(last.at)}</time></p><p>${last.summary}</p><p class="soft">${{ open: `Waiting for ${you(last.for)} to review it.`, accepted: `${You(last.reviewedBy)} accepted it.`, changes: `${You(last.reviewedBy)} asked for changes: ${last.note}` }[last.status]}</p></div></section>`}
    </div><${Discussion} key=${id} b=${b} /></div>`}`;
}

// ---- settings --------------------------------------------------------------

function AppSettings() {
  const [s, setS] = useState(null);
  useEffect(() => { native.settings().then(setS); }, []);
  if (!s) return null;
  const set = (key) => async (e) => setS(await native.settings({ [key]: e.target.checked }));
  const u = app.update ?? {};
  const status = { checking: 'Checking…', downloading: `Downloading ${u.version}…`, ready: `Version ${u.version} is ready.`, current: 'You have the latest version.', error: u.message, manual: u.message }[u.state] ?? '';
  return html`<section><h2>This Mac</h2>
    <div class="setting"><div><h3>AIteam ${s.version}</h3><p>${status}</p></div>${u.state === 'ready' ? html`<${Button} kind="primary" onClick=${() => native.installUpdate()}>Restart to update<//>` : u.state === 'manual' ? html`<${Button} icon="download" onClick=${() => native.openDownloads()}>Get it from GitHub<//>` : html`<${Button} icon="refresh-cw" onClick=${() => native.checkForUpdate()} disabled=${['checking', 'downloading'].includes(u.state)}>Check for updates<//>`}</div>
    ${[['autoUpdate', 'Update automatically', 'Downloads new versions from GitHub in the background and installs them when you quit.'], ['openAtLogin', 'Open at login', 'Keeps your team and agents connected after a restart.'],
      ...(s.hosting ? [['keepAwake', 'Keep this Mac awake while hosting', 'Your teammates can only connect while this Mac is awake. Closing the lid still puts it to sleep.']] : [])].map(([key, title, text]) => html`<label class="setting"><div><h3>${title}</h3><p>${text}</p></div><input type="checkbox" class="switch" name=${key} checked=${s[key]} onChange=${set(key)} /></label>`)}
  </section>`;
}

export function SettingsView() {
  const s = app.state;
  const owner = isMe(s.owner);
  const [name, setName] = useState(s.team);
  const save = async (e) => { e.preventDefault(); if (name.trim() && name !== s.team && await act('team', { name })) toast('Team name saved'); };
  return html`<${Header} title="Settings" /><div class="scroll settings">
    <section><h2>Team</h2>
      ${owner ? html`<form class="setting" onSubmit=${save}><${Field} label="Team name"><input name="team" value=${name} maxlength="40" autocomplete="off" onInput=${(e) => setName(e.target.value)} /><//><button class="button" type="submit" disabled=${!name.trim() || name === s.team}><span>Save</span></button></form>` : html`<p class="soft">${nameOf(s.owner)} hosts this team. AIteam works while their computer is awake and online.</p>`}
      <ul class="members">${s.members.map((m) => html`<li key=${m.id}><${Avatar} id=${m.id} size=${30} /><span><b>${m.name}</b>${isMe(m.id) ? ' (you)' : ''}<small>${m.id === s.owner ? 'Hosts the team' : 'Can answer, approve and edit'}</small></span>
        ${owner && m.id !== s.owner && html`<${Button} kind="small" onClick=${() => openDialog('confirm', { title: `Remove ${m.name}?`, text: `${m.name} and their agents lose access straight away. The invitation link is reset too, so it cannot be used to come back.`, action: 'Remove', run: async () => (await act('member-remove', { id: m.id })) && act('invite-reset') })}>Remove<//>`}</li>`)}</ul>
      <div class="row"><${Button} icon="user-plus" onClick=${() => openDialog('invite')}>Invite people<//>${native && !owner && !s.info.demo && html`<${Button} icon="log-out" onClick=${() => openDialog('confirm', { title: `Leave ${s.team}?`, text: 'This Mac forgets the team. You need a new invitation to come back.', action: 'Leave team', run: () => native.leaveTeam() })}>Leave team<//>`}</div>
    </section>
    <section><h2>When agents must ask</h2><p class="soft">Actions that cannot be undone always ask. AIteam cannot stop an agent that skips the question, so keep the permission settings in your agent tool on too.</p>
      ${s.gateKinds.map((k) => html`<label class="setting" key=${k}><div class="kind"><${Icon} name=${KINDS[k][1]} /><h3>${KINDS[k][0]}</h3></div><select name=${k} value=${s.policy[k]} onChange=${(e) => act('policy', { kind: k, mode: e.target.value })}><option value="ask">Ask a person</option><option value="auto">Allow if it can be undone</option></select></label>`)}
    </section>
    ${native && !s.info.demo && html`<${AppSettings} />`}</div>`;
}
