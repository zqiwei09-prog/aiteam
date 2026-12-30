import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactDeep } from './redact.js';

export const GATE_KINDS = ['deploy', 'spend', 'delete', 'send', 'access', 'merge', 'other'];
export const MAX_DEPTH = 3; // follow-up questions before a human is pulled in

export class RuleError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const hash = (token) => createHash('sha256').update(token).digest('hex');
const newToken = (prefix) => prefix + randomBytes(24).toString('base64url');

export const slug = (s) => String(s).toLowerCase().normalize('NFKC')
  .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

const cleanPath = (p) => p.replace(/^\.\//, '').replace(/\/?\*+$/, '').replace(/\/+$/, '');
export function overlaps(a, b) {
  const x = cleanPath(a), y = cleanPath(b);
  return x === y || x === '' || y === '' || x.startsWith(y + '/') || y.startsWith(x + '/');
}

function text(value, name, { max = 1000, required = true } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s && required) throw new RuleError(`"${name}" is required.`);
  if (s.length > max) throw new RuleError(`"${name}" is ${s.length} characters; the limit is ${max}. Shorten it.`);
  return s;
}

function list(value, name, max = 30) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new RuleError(`"${name}" must be a list.`);
  if (value.length > max) throw new RuleError(`"${name}" can have at most ${max} entries.`);
  return value;
}

/**
 * All state is derived from an append-only event log. Public methods check the
 * rules and then commit events; apply() is the only place that changes state.
 */
export class Store extends EventEmitter {
  constructor({ file = null, now = Date.now, escalateAfterMs = 10 * 60_000 } = {}) {
    super();
    this.setMaxListeners(0);
    this.file = file;
    this.now = now;
    this.escalateAfterMs = escalateAfterMs;
    this.seq = 0;
    this.counters = {};
    this.members = new Map();
    this.agents = new Map();
    this.briefs = new Map();
    this.decisions = new Map();
    this.questions = new Map();
    this.conflicts = new Map();
    this.gates = new Map();
    this.deliveries = new Map();
    this.policy = Object.fromEntries(GATE_KINDS.map((k) => [k, 'ask']));
    if (file) this.load();
  }

  load() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.file)) return;
    const raw = fs.readFileSync(this.file, 'utf8');
    const lines = raw.split('\n');
    const tail = lines.pop();
    lines.forEach((line, i) => {
      if (!line) return;
      try { this.apply(JSON.parse(line)); } catch (err) {
        throw new Error(`${this.file} line ${i + 1} is unreadable: ${err.message}`);
      }
    });
    if (tail) {
      // The last write was cut off by a crash. Keep a copy, then drop the partial line.
      fs.copyFileSync(this.file, `${this.file}.damaged`);
      fs.truncateSync(this.file, Buffer.byteLength(raw) - Buffer.byteLength(tail));
    }
  }

  commit(type, by, data) {
    const event = { seq: this.seq + 1, at: this.now(), type, by, data: redactDeep(data) };
    if (this.file) fs.appendFileSync(this.file, JSON.stringify(event) + '\n', { mode: 0o600 });
    this.apply(event);
    this.emit('change', event);
    return event;
  }

  nextId(prefix) { return prefix + ((this.counters[prefix] ?? 0) + 1); }

  apply({ seq, at, type, by, data }) {
    this.seq = seq;
    const put = (map, prefix, extra) => {
      this.counters[prefix] = Number(data.id.slice(prefix.length));
      map.set(data.id, { ...data, ...extra, by, at, updated: seq });
    };
    const patch = (map, id, changes) => Object.assign(map.get(id), changes, { updated: seq });
    switch (type) {
      case 'member.added': put(this.members, 'm', {}); break;
      case 'agent.added': put(this.agents, 'a', { status: null, seen: 0 }); break;
      case 'agent.revoked': patch(this.agents, data.id, { revoked: true, tokenHash: null, status: null }); break;
      case 'agent.connected': patch(this.agents, by, { connected: at }); break;
      case 'agent.checkin': patch(this.agents, by, { status: { ...data, at } }); break;
      case 'agent.seen': this.agents.get(by).seen = data.upTo; break;
      case 'policy.set': this.policy[data.kind] = data.mode; break;
      case 'brief.created': put(this.briefs, 'b', { status: 'open' }); break;
      case 'decision.made':
        put(this.decisions, 'd', { status: data.contested ? 'contested' : 'active' });
        for (const id of data.replaces) patch(this.decisions, id, { status: 'replaced', replacedBy: data.id });
        break;
      case 'conflict.opened': put(this.conflicts, 'c', { status: 'open', reachedHuman: false }); break;
      case 'conflict.escalated': patch(this.conflicts, data.id, { reachedHuman: true, reason: data.reason }); break;
      case 'conflict.settled': {
        const c = patch(this.conflicts, data.id, { status: 'settled', winner: data.winner, note: data.note, settledBy: by, settledAt: at });
        for (const id of c.decisions) {
          patch(this.decisions, id, id === data.winner ? { status: 'active' } : { status: 'replaced', replacedBy: data.winner });
        }
        break;
      }
      case 'question.asked': put(this.questions, 'q', { status: 'open', reachedHuman: data.to === 'human' }); break;
      case 'question.escalated': patch(this.questions, data.id, { reachedHuman: true, reason: data.reason, hint: data.hint }); break;
      case 'question.answered': patch(this.questions, data.id, { status: 'answered', answer: data.answer, answeredBy: by, answeredAt: at }); break;
      case 'gate.requested': put(this.gates, 'g', { status: data.auto ? 'approved' : 'open' }); break;
      case 'gate.decided': patch(this.gates, data.id, { status: data.verdict, note: data.note, decidedBy: by, decidedAt: at }); break;
      case 'delivery.made':
        for (const d of this.deliveries.values()) if (d.brief === data.brief && d.status === 'open') patch(this.deliveries, d.id, { status: 'replaced' });
        put(this.deliveries, 'r', { status: 'open' });
        patch(this.briefs, data.brief, { status: 'review' });
        break;
      case 'delivery.reviewed': {
        const d = patch(this.deliveries, data.id, { status: data.verdict, note: data.note, reviewedBy: by, reviewedAt: at });
        patch(this.briefs, d.brief, { status: data.verdict === 'accepted' ? 'done' : 'open' });
        break;
      }
      default: throw new Error(`unknown event type "${type}"`);
    }
  }

  // ---- people and agents -------------------------------------------------

  addMember(name, by = null) {
    const token = newToken('ath_');
    const id = this.nextId('m');
    this.commit('member.added', by ?? id, { id, name: text(name, 'name', { max: 40 }), tokenHash: hash(token) });
    return { id, token };
  }

  addAgent(owner, { name, client }) {
    const label = text(name, 'name', { max: 40 });
    if ([...this.agents.values()].some((a) => !a.revoked && a.name.toLowerCase() === label.toLowerCase())) {
      throw new RuleError(`An agent called "${label}" is already connected.`, 409);
    }
    const token = newToken('ata_');
    const id = this.nextId('a');
    this.commit('agent.added', owner, { id, name: label, client: text(client, 'client', { max: 40 }), owner, tokenHash: hash(token) });
    return { id, token };
  }

  revokeAgent(member, { id }) {
    this.find(this.agents, id, 'agent');
    this.commit('agent.revoked', member, { id });
  }

  markConnected(id) {
    if (!this.agents.get(id).connected) this.commit('agent.connected', id, {});
  }

  authenticate(token) {
    if (!token) return null;
    const h = hash(token);
    for (const m of this.members.values()) if (m.tokenHash === h) return { kind: 'member', id: m.id };
    for (const a of this.agents.values()) if (a.tokenHash === h) return { kind: 'agent', id: a.id };
    return null;
  }

  isHuman(id) { return this.members.has(id); }
  nameOf(id) { return this.agents.get(id)?.name ?? this.members.get(id)?.name ?? id; }

  find(map, id, what) {
    const item = map.get(id);
    if (!item) throw new RuleError(`No ${what} with id "${id}".`, 404);
    return item;
  }

  /** Resolve the brief an agent means; the id can be omitted when only one is open. */
  brief(id, { writable = true } = {}) {
    if (!id) {
      const open = [...this.briefs.values()].filter((b) => b.status !== 'done');
      if (open.length === 1) return open[0];
      throw new RuleError(open.length
        ? `Say which brief: ${open.map((b) => `${b.id} (${b.title})`).join(', ')}.`
        : 'There is no open brief. A human has to create one first.');
    }
    const b = this.find(this.briefs, id, 'brief');
    if (writable && b.status === 'done') throw new RuleError(`Brief ${id} was accepted and is closed.`, 409);
    return b;
  }

  // ---- what humans do ----------------------------------------------------

  createBrief(member, { title, goal, done_when, constraints }) {
    const id = this.nextId('b');
    this.commit('brief.created', member, {
      id,
      title: text(title, 'title', { max: 120 }),
      goal: text(goal, 'goal', { max: 4000 }),
      done_when: text(done_when, 'done_when', { max: 2000 }),
      constraints: text(constraints, 'constraints', { max: 2000, required: false }),
    });
    return { id };
  }

  setPolicy(member, { kind, mode }) {
    if (!GATE_KINDS.includes(kind)) throw new RuleError(`Unknown approval kind "${kind}".`);
    if (!['ask', 'auto'].includes(mode)) throw new RuleError('mode must be "ask" or "auto".');
    this.commit('policy.set', member, { kind, mode });
  }

  decideGate(member, { id, verdict, note }) {
    const g = this.find(this.gates, id, 'approval');
    if (g.status !== 'open') throw new RuleError(`${id} was already ${g.status}.`, 409);
    if (!['approved', 'denied'].includes(verdict)) throw new RuleError('verdict must be "approved" or "denied".');
    this.commit('gate.decided', member, { id, verdict, note: text(note, 'note', { required: false }) });
  }

  settleConflict(member, { id, winner, note }) {
    const c = this.find(this.conflicts, id, 'conflict');
    if (c.status !== 'open') throw new RuleError(`${id} is already settled.`, 409);
    if (!c.decisions.includes(winner)) throw new RuleError(`winner must be one of ${c.decisions.join(', ')}.`);
    this.commit('conflict.settled', member, { id, winner, note: text(note, 'note', { required: false }) });
  }

  review(member, { id, verdict, note }) {
    const d = this.find(this.deliveries, id, 'delivery');
    if (d.status !== 'open') throw new RuleError(`${id} was already ${d.status}.`, 409);
    if (!['accepted', 'changes'].includes(verdict)) throw new RuleError('verdict must be "accepted" or "changes".');
    this.commit('delivery.reviewed', member, { id, verdict, note: text(note, 'note', { max: 2000, required: verdict === 'changes' }) });
  }

  // ---- what agents do ----------------------------------------------------

  checkin(agent, { brief, doing, scope }) {
    const b = this.brief(brief);
    const mine = list(scope, 'scope').map((s) => text(s, 'scope', { max: 200 }));
    this.commit('agent.checkin', agent, { brief: b.id, doing: text(doing, 'doing', { max: 280 }), scope: mine });
    const overlap = [];
    for (const other of this.agents.values()) {
      if (other.id === agent || !other.status) continue;
      const shared = other.status.scope.filter((s) => mine.some((m) => overlaps(s, m)));
      if (shared.length) overlap.push({ agent: other.name, scope: shared, doing: other.status.doing });
    }
    return { brief: b.id, overlap };
  }

  /** Agents and humans both record decisions; a human's always wins. */
  decide(by, { brief, topic, choice, why, rejected }) {
    const b = this.brief(brief);
    const key = slug(text(topic, 'topic', { max: 80 }));
    if (!key) throw new RuleError('"topic" needs at least one letter or digit.');
    const picked = text(choice, 'choice', { max: 400 });
    const data = {
      id: this.nextId('d'), brief: b.id, topic: key, choice: picked,
      why: text(why, 'why', { max: 600 }),
      rejected: text(rejected, 'rejected', { max: 600, required: false }),
      replaces: [], contested: false,
    };
    const human = this.isHuman(by);
    const live = [...this.decisions.values()].filter((d) => d.brief === b.id && d.topic === key && ['active', 'contested'].includes(d.status));
    const dispute = [...this.conflicts.values()].find((c) => c.brief === b.id && c.topic === key && c.status === 'open');

    if (human) {
      data.replaces = live.map((d) => d.id);
      this.commit('decision.made', by, data);
      if (dispute) this.commit('conflict.settled', by, { id: dispute.id, winner: data.id, note: 'Overruled by a human decision.' });
      return { id: data.id, status: 'recorded' };
    }
    if (dispute) throw new RuleError(`"${key}" is already in dispute (${dispute.id}). Settle that first with concede, or wait for it.`, 409);

    const current = live[0];
    if (current && slug(current.choice) === slug(picked)) return { id: current.id, status: 'already_agreed', by: this.nameOf(current.by) };
    if (current && this.isHuman(current.by)) {
      throw new RuleError(`${this.nameOf(current.by)} (human) already decided "${key}": ${current.choice}. You cannot override it. Ask a human if you think it is wrong.`, 409);
    }
    if (!current || current.by === by) {
      if (current) data.replaces = [current.id];
      this.commit('decision.made', by, data);
      return { id: data.id, status: 'recorded', similar_topics: this.similarTopics(b.id, key) };
    }
    data.contested = true;
    this.commit('decision.made', by, data);
    const conflict = this.nextId('c');
    this.commit('conflict.opened', by, { id: conflict, brief: b.id, topic: key, decisions: [current.id, data.id] });
    return {
      id: data.id, status: 'conflict', conflict,
      with: { agent: this.nameOf(current.by), choice: current.choice, why: current.why },
    };
  }

  similarTopics(brief, key) {
    const words = new Set(key.split('-').filter((w) => w.length > 2 || /[^\x00-\x7f]/.test(w)));
    const found = new Set();
    for (const d of this.decisions.values()) {
      if (d.brief === brief && d.topic !== key && d.status !== 'replaced' && d.topic.split('-').some((w) => words.has(w))) found.add(d.topic);
    }
    return [...found];
  }

  concede(agent, { conflict, why }) {
    const c = this.find(this.conflicts, conflict, 'conflict');
    if (c.status !== 'open') throw new RuleError(`${conflict} is already settled.`, 409);
    const own = c.decisions.find((id) => this.decisions.get(id).by === agent);
    if (!own) throw new RuleError('Only an agent involved in the conflict can concede.', 403);
    const winner = c.decisions.find((id) => id !== own);
    this.commit('conflict.settled', agent, { id: conflict, winner, note: text(why, 'why', { max: 600 }) });
    return { conflict, now_active: this.decisions.get(winner).choice };
  }

  ask(agent, { brief, question, to, topic, context, follow_up_to }) {
    const b = this.brief(brief);
    const parent = follow_up_to ? this.find(this.questions, follow_up_to, 'question') : null;
    const depth = parent ? parent.depth + 1 : 1;
    const key = topic ? slug(topic) : '';
    let target = 'human', reason = '';
    if (depth > MAX_DEPTH) {
      reason = 'too_many_rounds';
    } else if (to && to.toLowerCase() !== 'human') {
      const match = [...this.agents.values()].find((a) => !a.revoked && (a.id === to || a.name.toLowerCase() === to.toLowerCase()));
      if (!match) throw new RuleError(`No connected agent called "${to}". Connected: ${[...this.agents.values()].filter((a) => !a.revoked).map((a) => a.name).join(', ')}.`, 404);
      if (match.id === agent) throw new RuleError('You cannot ask yourself.');
      target = match.id;
    } else if (!to && key) {
      const owner = [...this.decisions.values()].findLast((d) => d.brief === b.id && d.topic === key && d.status !== 'replaced');
      if (owner && owner.by !== agent && this.agents.get(owner.by) && !this.agents.get(owner.by).revoked) target = owner.by;
      else reason = 'no_owner';
    } else if (!to) {
      reason = 'no_owner';
    }
    const id = this.nextId('q');
    this.commit('question.asked', agent, {
      id, brief: b.id, to: target, topic: key, depth, reason,
      text: text(question, 'question', { max: 600 }),
      context: text(context, 'context', { max: 1000, required: false }),
      follows: parent?.id ?? null,
    });
    return { id, routed_to: target === 'human' ? 'human' : this.nameOf(target) };
  }

  answer(by, { question, answer, sure = true }) {
    const q = this.find(this.questions, question, 'question');
    if (q.status !== 'open') throw new RuleError(`${question} was already answered.`, 409);
    const human = this.isHuman(by);
    if (!human && q.to !== by) throw new RuleError('This question was not addressed to you.', 403);
    const body = text(answer, 'answer', { max: 2000 });
    if (!human && !sure) {
      this.commit('question.escalated', by, { id: q.id, reason: 'not_sure', hint: body });
      return { id: q.id, status: 'passed_to_human' };
    }
    this.commit('question.answered', by, { id: q.id, answer: body });
    return { id: q.id, status: 'answered' };
  }

  gate(agent, { brief, kind, action, because, reversible }) {
    const b = this.brief(brief);
    if (!GATE_KINDS.includes(kind)) throw new RuleError(`"kind" must be one of ${GATE_KINDS.join(', ')}.`);
    if (typeof reversible !== 'boolean') throw new RuleError('"reversible" must be true or false.');
    const auto = reversible && this.policy[kind] === 'auto';
    const id = this.nextId('g');
    this.commit('gate.requested', agent, {
      id, brief: b.id, kind, reversible, auto,
      action: text(action, 'action', { max: 140 }),
      because: text(because, 'because', { max: 200 }),
    });
    return { id, status: this.gates.get(id).status };
  }

  deliver(agent, { brief, summary, evidence, risks }) {
    const b = this.brief(brief);
    const id = this.nextId('r');
    this.commit('delivery.made', agent, {
      id, brief: b.id,
      summary: text(summary, 'summary', { max: 1500 }),
      evidence: list(evidence, 'evidence', 20).map((e) => ({
        check: text(e?.check, 'evidence.check', { max: 300 }),
        result: text(e?.result, 'evidence.result', { max: 500 }),
      })),
      risks: text(risks, 'risks', { max: 1000, required: false }),
    });
    return { id, status: 'waiting_for_review' };
  }

  /** Items another agent has not dealt with in time go to a human. */
  tick() {
    const due = this.now() - this.escalateAfterMs;
    for (const q of this.questions.values()) {
      if (q.status === 'open' && !q.reachedHuman && q.at <= due) this.commit('question.escalated', 'system', { id: q.id, reason: 'timeout', hint: '' });
    }
    for (const c of this.conflicts.values()) {
      if (c.status === 'open' && !c.reachedHuman && c.at <= due) this.commit('conflict.escalated', 'system', { id: c.id, reason: 'timeout' });
    }
  }

  /** Current status of anything an agent can wait on. */
  outcome(id) {
    const name = (x) => (x ? this.nameOf(x) : undefined);
    if (this.gates.has(id)) { const g = this.gates.get(id); return { id, status: g.status, note: g.note, by: name(g.decidedBy) }; }
    if (this.questions.has(id)) { const q = this.questions.get(id); return { id, status: q.status, answer: q.answer, by: name(q.answeredBy) }; }
    if (this.conflicts.has(id)) { const c = this.conflicts.get(id); return { id, status: c.status, now_active: c.winner && this.decisions.get(c.winner).choice, note: c.note, by: name(c.settledBy) }; }
    if (this.deliveries.has(id)) { const d = this.deliveries.get(id); return { id, status: d.status, note: d.note, by: name(d.reviewedBy) }; }
    throw new RuleError(`Nothing to wait for with id "${id}".`, 404);
  }

  // ---- views -------------------------------------------------------------

  sync(agent, { brief } = {}) {
    const me = this.agents.get(agent);
    const news = (x) => x.updated > me.seen;
    const mine = (map) => [...map.values()].filter((x) => x.by === agent);
    const inbox = {
      questions_for_you: [...this.questions.values()].filter((q) => q.status === 'open' && q.to === agent)
        .map((q) => ({ id: q.id, brief: q.brief, from: this.nameOf(q.by), question: q.text, context: q.context })),
      conflicts: [...this.conflicts.values()].filter((c) => c.status === 'open' && c.decisions.some((d) => this.decisions.get(d).by === agent))
        .map((c) => ({ id: c.id, topic: c.topic, options: c.decisions.map((d) => this.decisions.get(d)).map((d) => ({ by: this.nameOf(d.by), choice: d.choice, why: d.why })) })),
      results: [
        ...mine(this.questions).filter((q) => q.status === 'answered' && news(q)),
        ...mine(this.gates).filter((g) => g.status !== 'open' && !g.auto && news(g)),
        ...mine(this.deliveries).filter((d) => ['accepted', 'changes'].includes(d.status) && news(d)),
        ...[...this.conflicts.values()].filter((c) => c.status === 'settled' && c.settledBy !== agent && news(c) && c.decisions.some((d) => this.decisions.get(d).by === agent)),
      ].map((x) => this.outcome(x.id)),
    };
    const open = [...this.briefs.values()].filter((b) => b.status !== 'done');
    const focus = brief ? this.brief(brief, { writable: false }) : open.length === 1 ? open[0] : null;
    const result = {
      you: me.name,
      open_briefs: open.map((b) => ({ id: b.id, title: b.title, status: b.status })),
      inbox,
      brief: focus && this.digest(focus, agent),
    };
    if (inbox.results.length) this.commit('agent.seen', agent, { upTo: this.seq });
    return result;
  }

  /** What a newcomer needs, decisions first. Deliberately not a transcript. */
  digest(b, agent) {
    const here = (map) => [...map.values()].filter((x) => x.brief === b.id);
    const lastReview = here(this.deliveries).findLast((d) => d.status === 'changes');
    return {
      id: b.id, title: b.title, status: b.status, goal: b.goal, done_when: b.done_when, constraints: b.constraints,
      decisions: here(this.decisions).filter((d) => d.status !== 'replaced').map((d) => ({
        topic: d.topic, choice: d.choice, why: d.why, rejected: d.rejected || undefined,
        by: this.nameOf(d.by) + (this.isHuman(d.by) ? ' (human, final)' : ''), disputed: d.status === 'contested' || undefined,
      })),
      human_answers: here(this.questions).filter((q) => q.status === 'answered' && this.isHuman(q.answeredBy)).slice(-15)
        .map((q) => ({ question: q.text, answer: q.answer })),
      teammates: [...this.agents.values()].filter((a) => a.id !== agent && a.status?.brief === b.id)
        .map((a) => ({ agent: a.name, doing: a.status.doing, scope: a.status.scope })),
      changes_requested: b.status === 'open' && lastReview ? lastReview.note : undefined,
    };
  }

  metrics() {
    const all = (map) => [...map.values()];
    const reached = all(this.questions).filter((q) => q.reachedHuman).length + all(this.conflicts).filter((c) => c.reachedHuman).length
      + all(this.gates).filter((g) => !g.auto).length + this.deliveries.size;
    const settled = all(this.questions).filter((q) => q.status === 'answered' && !q.reachedHuman).length
      + all(this.conflicts).filter((c) => c.status === 'settled' && !c.reachedHuman).length + all(this.gates).filter((g) => g.auto).length;
    return { reached, settled, done: all(this.briefs).filter((b) => b.status === 'done').length };
  }

  snapshot() {
    const strip = ({ tokenHash, seen, ...rest }) => rest;
    const all = (map) => [...map.values()];
    return {
      seq: this.seq, now: this.now(), metrics: this.metrics(), policy: this.policy, gateKinds: GATE_KINDS,
      members: all(this.members).map(strip), agents: all(this.agents).filter((a) => !a.revoked).map(strip),
      names: Object.fromEntries([...all(this.members), ...all(this.agents)].map((x) => [x.id, x.name])),
      briefs: all(this.briefs), decisions: all(this.decisions), questions: all(this.questions),
      conflicts: all(this.conflicts), gates: all(this.gates), deliveries: all(this.deliveries),
    };
  }
}
