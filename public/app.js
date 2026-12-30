import { t } from './strings.js';
import { TOOLS, setup } from './tools.js';

if (navigator.userAgent.includes('Electron')) document.documentElement.classList.add('app');
const $ = (id) => document.getElementById(id);
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('token')) localStorage.setItem('aiteam-token', hash.get('token'));
if (location.hash) history.replaceState(null, '', location.pathname);

let token = localStorage.getItem('aiteam-token');
let state = null, focusBrief = null, composing = false, stale = false, online = true;
const drafts = new Map(); // text typed into cards survives live updates

// ---- helpers ---------------------------------------------------------------

/** Builds an element. Strings always become text nodes, so agent text is never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return el;
}

async function api(path, body) {
  const res = await fetch(`/api/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').className = 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').className = ''; }, 5000);
}

async function act(path, body, draftKey) {
  try {
    const out = await api(`human/${path}`, body);
    if (draftKey) drafts.delete(draftKey);
    await refresh();
    return out;
  } catch (err) { toast(err.message); return null; }
}

const name = (id) => state.names[id] ?? id;
const isAgent = (id) => /^a\d+$/.test(id);
function ago(at) {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? t.now : m < 60 ? t.min(m) : m < 1440 ? t.hr(Math.floor(m / 60)) : t.day(Math.floor(m / 1440));
}
/** An agent keeps one colour everywhere, like a cord on a patch panel. */
const who = (id) => h('span.who', { class: `who ${isAgent(id) ? `cord${Number(id.slice(1)) % 6}` : 'person'}` }, h('i.jack', { 'aria-hidden': true }), name(id));
const field = (label, input) => h('label.field', {}, h('span', {}, label), input);
const inView = (x) => !focusBrief || x.brief === focusBrief;
const button = (label, onclick, kind = '') => h(`button${kind && '.' + kind}`, { type: 'button', onclick }, label);

function draft(key, placeholder) {
  const el = h('textarea', { rows: 1, placeholder, 'aria-label': placeholder, 'data-key': key, value: drafts.get(key) ?? '' });
  el.addEventListener('input', () => { drafts.set(key, el.value); grow(el); });
  return el;
}
function grow(el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; }

// ---- what needs a person ---------------------------------------------------

function gateCard(g) {
  const key = `gate:${g.id}`;
  const decide = (verdict) => act('gate', { id: g.id, verdict, note: drafts.get(key) }, key);
  return h('article.card', {},
    h('header', {}, who(g.by), h('span', {}, t.wants), h('span.tag', {}, t.kinds[g.kind]), h('span.tag', { class: g.reversible ? 'tag' : 'tag danger' }, g.reversible ? t.undoYes : t.undoNo), h('time', {}, ago(g.at))),
    h('h3', {}, g.action), h('p', {}, h('b', {}, t.because), ' ', g.because), draft(key, t.noteOpt),
    h('footer', {}, button(t.approve, () => decide('approved'), 'primary'), button(t.deny, () => decide('denied'))));
}

function questionCard(q) {
  const key = `question:${q.id}`;
  return h('article.card', {},
    h('header', {}, who(q.by), h('span', {}, t.asks), h('time', {}, ago(q.at))),
    h('h3', {}, q.text), q.context && h('p', {}, q.context),
    q.reason && h('p.quiet', {}, t.reason[q.reason], q.hint && ` ${q.hint}`), draft(key, t.answerPh),
    h('footer', {}, button(t.answer, () => act('answer', { question: q.id, answer: drafts.get(key) }, key), 'primary')));
}

function conflictCard(c) {
  return h('article.card', {},
    h('header', {}, h('span', {}, t.disagree), h('b', {}, c.topic), h('time', {}, ago(c.at))),
    h('div.sides', {}, c.decisions.map((id) => state.decisions.find((d) => d.id === id)).map((d) => h('section', {},
      who(d.by), h('h3', {}, d.choice), h('p', {}, d.why), button(t.pick, () => act('settle', { id: c.id, winner: d.id }))))));
}

function deliveryCard(d) {
  const key = `delivery:${d.id}`;
  const b = state.briefs.find((x) => x.id === d.brief);
  const review = (verdict) => {
    if (verdict === 'changes' && !drafts.get(key)?.trim()) { toast(t.needNote); return document.querySelector(`[data-key="${key}"]`)?.focus(); }
    return act('review', { id: d.id, verdict, note: drafts.get(key) }, key);
  };
  return h('article.card', {},
    h('header', {}, who(d.by), h('span', {}, t.delivered), h('b', {}, b.title), h('time', {}, ago(d.at))),
    h('h3', {}, d.summary), h('p.quiet', {}, h('b', {}, t.done_when), ' ', b.done_when),
    d.evidence.length ? h('div', {}, h('b.small', {}, t.evidence), h('ul.checks', {}, d.evidence.map((e) => h('li', {}, h('span', {}, e.check), h('span', {}, e.result))))) : h('p.warn', {}, t.noEvidence),
    d.risks && h('p', {}, h('b', {}, t.risks), ' ', d.risks), draft(key, t.changesPh),
    h('footer', {}, button(t.accept, () => review('accepted'), 'primary'), button(t.changes, () => review('changes'))));
}

function needsYou() {
  const pick = (list, test, card) => list.filter((x) => x.status === 'open' && test(x) && inView(x)).map(card);
  return [
    ...pick(state.gates, () => true, gateCard), ...pick(state.conflicts, (c) => c.reachedHuman, conflictCard),
    ...pick(state.questions, (q) => q.reachedHuman, questionCard), ...pick(state.deliveries, () => true, deliveryCard),
  ];
}

// ---- the rest of the page --------------------------------------------------

function decisionsPanel() {
  const rows = state.decisions.filter((d) => d.status !== 'replaced' && inView(d)).reverse();
  if (!rows.length) return h('p.empty', {}, t.noDecisions);
  return h('ul.decisions', {}, rows.map((d) => h('li', {},
    h('div.topic', {}, d.topic, d.status === 'contested' && h('span.tag.danger', {}, t.disputed)),
    h('div', {}, h('strong', {}, d.choice), h('p', {}, d.why), d.rejected && h('p.quiet', {}, h('b', {}, t.rejected), ' ', d.rejected)),
    h('div.by', {}, who(d.by), !isAgent(d.by) && h('small', {}, t.human)))));
}

function agentsPanel() {
  if (!state.agents.length) return h('p.empty', {}, t.noAgents);
  return h('ul.agents', {}, state.agents.map((a) => h('li', {},
    h('div.line', {}, who(a.id), h('small', {}, a.owner === state.me ? t.yours : t.owner(name(a.owner)), a.client !== a.name && ` · ${a.client}`),
      button(t.revoke, async () => { if (confirm(t.revokeAsk(a.name))) await act('revoke', { id: a.id }); }, 'link')),
    h('p', {}, a.status?.doing ?? (a.connected ? t.idle : t.offlineAgent)),
    a.status?.scope.length ? h('p.scope', { title: t.scope }, a.status.scope.map((s) => h('code', {}, s))) : null)));
}

function betweenPanel() {
  const items = [
    ...state.questions.filter((q) => isAgent(q.to) && inView(q)).map((q) => ({ at: q.at, el: h('li', {},
      h('div.link-line', {}, who(q.by), h('span.cord', { 'aria-hidden': true }), who(q.to)), h('p', {}, q.text),
      q.status === 'answered' ? h('p.reply', {}, who(q.answeredBy), ' ', q.answer) : h('p.quiet', {}, q.reachedHuman ? t.passed : t.waitingFor(name(q.to)))) })),
    ...state.conflicts.filter(inView).map((c) => {
      const [a, b] = c.decisions.map((id) => state.decisions.find((d) => d.id === id));
      const won = c.winner && state.decisions.find((d) => d.id === c.winner);
      return { at: c.at, el: h('li', {},
        h('div.link-line', {}, who(b.by), h('span.cord.clash', { 'aria-hidden': true }), who(a.by)),
        h('p', {}, t.disagree, ' ', h('b', {}, c.topic)),
        won ? h('p.reply', {}, who(c.settledBy), ` ${isAgent(c.settledBy) ? t.conceded : t.humanSettled} `, h('b', {}, won.choice), c.note && h('span.note', {}, c.note)) : h('p.quiet', {}, c.reachedHuman ? t.passed : `${b.choice} / ${a.choice}`)) };
    }),
  ].sort((x, y) => y.at - x.at);
  return items.length ? h('ul.between', {}, items.map((i) => i.el)) : h('p.empty', {}, t.noBetween);
}

function briefStrip() {
  const pick = (id) => () => { focusBrief = id; render(); };
  return h('nav.briefs', { 'aria-label': 'Briefs' },
    state.briefs.length > 1 && h('button.brief', { type: 'button', 'aria-pressed': String(!focusBrief), onclick: pick(null) }, h('b', {}, t.allBriefs)),
    state.briefs.map((b) => h('button.brief', { type: 'button', 'aria-pressed': String(focusBrief === b.id || state.briefs.length === 1), onclick: pick(b.id) },
      h('b', {}, b.title), h('span', { class: `state ${b.status}` }, t.status[b.status]))));
}

function render() {
  if (composing) { stale = true; return; }
  const active = document.activeElement;
  const keep = active?.dataset?.key ? { key: active.dataset.key, from: active.selectionStart, to: active.selectionEnd } : null;
  const needs = needsYou();
  const total = state.metrics;
  const b = state.briefs.find((x) => x.id === focusBrief) ?? (state.briefs.length === 1 ? state.briefs[0] : null);
  document.title = needs.length ? `(${needs.length}) AIteam` : 'AIteam';

  $('app').replaceChildren(
    h('div.top', {},
      h('a.logo', { href: '/' }, h('img', { src: 'icon.svg', alt: '', width: 26, height: 26 }), h('span', {}, h('b.ai', {}, 'AI'), 'team')),
      h('p.score', {}, h('b', {}, t.settled(total.settled)), h('span', {}, t.reached(total.reached))),
      h('div.actions', {}, button(t.rules, rulesDialog, 'link'), button(t.invite, inviteDialog, 'link'), button(t.connect, connectDialog), button(t.newBrief, briefDialog, 'primary'))),
    ...(state.info.demo ? [h('p.demo', {}, t.demo)] : []), ...(online ? [] : [h('p.demo.warn', {}, t.offline)]),
    ...(state.briefs.length ? [
      briefStrip(),
      ...(b ? [h('dl.goal', {}, [['goal', b.goal], ['done_when', b.done_when], ['constraints', b.constraints]].filter(([, v]) => v).map(([k, v]) => h('div', {}, h('dt', {}, t[k]), h('dd', {}, v))))] : []),
      h('main', {},
        h('div.col', {},
          h('section.needs', { class: needs.length ? 'needs on' : 'needs' }, h('h2', {}, t.needs, ' ', needs.length > 0 && h('span.count', {}, String(needs.length))),
            needs.length ? needs : h('p.empty', {}, h('b', {}, t.nothing), ' ', t.nothingSub)),
          h('section', {}, h('h2', {}, t.decisions, b && b.status !== 'done' && button(t.override, () => decideDialog(b), 'link')), decisionsPanel())),
        h('div.col.side', {}, h('section', {}, h('h2', {}, t.team), agentsPanel()), h('section', {}, h('h2', {}, t.between), betweenPanel()))),
    ] : [h('div.first', {}, h('h1', {}, t.firstTitle), h('p', {}, t.firstBody), h('div.actions', {}, button(t.newBrief, briefDialog, 'primary'), state.info.app && button(t.watchDemo, () => window.open('/demo'))))]),
  );
  document.querySelectorAll('textarea[data-key]').forEach((el) => { if (el.value) grow(el); });
  if (keep) {
    const el = document.querySelector(`[data-key="${keep.key}"]`);
    if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(keep.from, keep.to); }
  }
}

// ---- dialogs ---------------------------------------------------------------

function openDialog(title, body, { submit, onSubmit } = {}) {
  const form = h('form', {}, h('h2', {}, title), body,
    h('footer', {}, submit && h('button.primary', { type: 'submit' }, submit), button(submit ? t.cancel : t.close, () => $('dialog').close())));
  form.addEventListener('submit', async (e) => { e.preventDefault(); await onSubmit(Object.fromEntries(new FormData(form))); });
  $('dialog').replaceChildren(form);
  if (!$('dialog').open) $('dialog').showModal();
}

const area = (n, placeholder, rows = 2, required = true) => h('textarea', { name: n, placeholder, rows, required });
const copyBox = (value) => h('div.copy', {}, h('pre', {}, value), button(t.copy, async (e) => { await navigator.clipboard.writeText(value); e.target.textContent = t.copied; }));

function briefDialog() {
  openDialog(t.newBrief, [field(t.title, h('input', { name: 'title', placeholder: t.titlePh, required: true, maxlength: 120 })), field(t.goal, area('goal', t.goalPh, 3)), field(t.done_when, area('done_when', t.donePh, 3)), field(t.constraints, area('constraints', t.consPh, 2, false))],
    { submit: t.create, onSubmit: async (v) => { const out = await act('brief', v); if (out) { focusBrief = out.id; $('dialog').close(); render(); } } });
}

function decideDialog(b) {
  openDialog(t.override, [field(t.topic, h('input', { name: 'topic', required: true, maxlength: 80, list: 'topics' })),
    h('datalist', { id: 'topics' }, [...new Set(state.decisions.filter((d) => d.brief === b.id).map((d) => d.topic))].map((x) => h('option', { value: x }))),
    field(t.choice, area('choice', '')), field(t.why, area('why', ''))],
  { submit: t.override, onSubmit: async (v) => { if (await act('decide', { ...v, brief: b.id })) $('dialog').close(); } });
}

function connectDialog() {
  const makers = [...new Set(TOOLS.map((x) => x.maker))];
  const select = h('select', { name: 'tool' }, makers.map((m) => h('optgroup', { label: m }, TOOLS.filter((x) => x.maker === m).map((x) => h('option', { value: x.id }, x.name)))));
  // While sharing, agents on this Mac should still use the address that never changes.
  const choose = state.info.localUrl && state.info.localUrl !== state.info.url && location.hostname === 'localhost';
  const where = choose && field(t.runsOn, h('select', { name: 'where' }, h('option', { value: 'here' }, t.thisMac), h('option', { value: 'away' }, t.otherComputer)));
  openDialog(t.connect, [field(t.agentName, h('input', { name: 'name', placeholder: t.agentNamePh, required: true, maxlength: 40 })), field(t.tool, select), where],
    { submit: t.add, onSubmit: async ({ name: label, tool, where: place }) => {
      const out = await act('connect', { name: label, client: TOOLS.find((x) => x.id === tool).name });
      if (!out) return;
      const s = setup(tool, { url: place === 'here' ? state.info.localUrl : state.info.url, token: out.token, mcp: state.info.mcp, mcpEnv: state.info.mcpEnv });
      openDialog(label, [
        s.warning && h('p.warn', {}, s.warning),
        s.steps.length > 0 && h('ol', {}, s.steps.map((x) => h('li', {}, x))),
        h('p', {}, s.intro, ' ', t.tokenOnce), copyBox(s.copy), s.extra && copyBox(s.extra),
        h('p', {}, t.then), s.notes.map((x) => h('p.quiet', {}, x)),
        h('p.link-state', { 'data-agent': out.id, role: 'status' }, t.linkWaiting),
      ]);
    } });
}

/** Tells the person the connection worked while the instructions are still open. */
function updateLinkState() {
  const el = document.querySelector('.link-state');
  if (!el || !state.agents.find((a) => a.id === el.dataset.agent)?.connected) return;
  el.textContent = t.linkDone;
  el.classList.add('ok');
}

function inviteDialog() {
  const local = ['localhost', '127.0.0.1'].includes(new URL(state.info.url).hostname);
  openDialog(t.invite, [local && h('p.quiet', {}, t.inviteLocal), field(t.name, h('input', { name: 'name', required: true, maxlength: 40 }))],
    { submit: t.inviteBtn, onSubmit: async (v) => { const out = await act('invite', v); if (out) openDialog(v.name, [h('p', {}, t.inviteDone), copyBox(`${state.info.url}/#token=${out.token}`)]); } });
}

function rulesDialog() {
  openDialog(t.rules, [h('p', {}, t.rulesIntro), h('div.rules', {}, state.gateKinds.map((kind) => {
    const select = h('select', { onchange: () => act('policy', { kind, mode: select.value }) }, ['ask', 'auto'].map((m) => h('option', { value: m, selected: state.policy[kind] === m }, t[m])));
    return field(t.kinds[kind], select);
  })), h('p.quiet', {}, t.rulesLimit)]);
}

function signIn(message) {
  $('app').replaceChildren(h('form.first', { onsubmit: (e) => {
    e.preventDefault();
    const v = new FormData(e.target).get('token').trim();
    token = v.includes('token=') ? new URLSearchParams(v.split('#').pop()).get('token') : v;
    localStorage.setItem('aiteam-token', token);
    start();
  } }, h('h1', {}, t.signin), h('p', {}, t.signinBody), message && h('p.warn', { role: 'alert' }, message), h('input', { name: 'token', type: 'password', required: true, 'aria-label': t.signin }), h('button.primary', { type: 'submit' }, t.signinBtn)));
}

// ---- live updates ----------------------------------------------------------

async function refresh() { state = await api('state'); render(); updateLinkState(); }

async function start() {
  if (!token) return signIn();
  try { await refresh(); } catch (err) {
    if (err.status === 401 || err.status === 403) return signIn(t.badToken);
    return setTimeout(start, 2000);
  }
  for (;;) {
    try {
      const res = await fetch('/api/events', { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) return signIn(t.badToken);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      online = true;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (decoder.decode(value, { stream: true }).includes('data:')) await refresh();
      }
    } catch { /* fall through and reconnect */ }
    if (online) { online = false; render(); }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Pasting a personal link into an open tab only changes the hash, which does not reload by itself.
window.addEventListener('hashchange', () => { if (location.hash.includes('token=')) location.reload(); });
document.addEventListener('compositionstart', () => { composing = true; });
document.addEventListener('compositionend', () => { composing = false; if (stale) { stale = false; setTimeout(render); } });
setInterval(() => { if (state && !$('dialog').open) render(); }, 60_000);
start();
