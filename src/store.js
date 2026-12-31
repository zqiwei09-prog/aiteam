import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { redactDeep } from './redact.js';
import { RuleError, describeComputer, list, text } from './rules.js';
import { Library } from './library.js';
import { FREE_RUNS, Work } from './work.js';

export { RuleError };

export const GATE_KINDS = ['deploy', 'spend', 'delete', 'send', 'access', 'merge', 'other'];
export const MAX_DEPTH = 3; // follow-up questions before a human is pulled in
const INVITE_DAYS = 7;
const QUIET_AFTER_MS = 15 * 60_000; // an agent that has not called for this long is shown as quiet
const BEAT_LASTS_MS = 3 * 60_000;
const ITEM_STATES = ['todo', 'doing', 'done'];
// What the activity feed shows. Everything else is bookkeeping.
const FEED = new Set(['member.added', 'member.removed', 'agent.connected', 'agent.checkin', 'brief.created', 'brief.changed', 'item.added', 'item.changed', 'comment.added',
  'decision.made', 'conflict.opened', 'conflict.settled', 'question.asked', 'question.answered', 'question.escalated', 'gate.requested', 'gate.decided', 'delivery.made', 'delivery.reviewed',
  'handover.made', 'handover.answered', 'stage.done', 'job.asked', 'brief.phase', 'page.saved', 'skill.saved', 'plugin.saved']);

const LINK_MINUTES = 10;
const FIRST = 'first'; // how the computer somebody joined with is called
const hash = (token) => createHash('sha256').update(token).digest('hex');
const newToken = (prefix) => prefix + randomBytes(24).toString('base64url');

export const slug = (s) => String(s).toLowerCase().normalize('NFKC')
  .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

const cleanPath = (p) => p.replace(/^\.\//, '').replace(/\/?\*+$/, '').replace(/\/+$/, '');
export function overlaps(a, b) {
  const x = cleanPath(a), y = cleanPath(b);
  return x === y || x === '' || y === '' || x.startsWith(y + '/') || y.startsWith(x + '/');
}

/**
 * All state is derived from an append-only event log. Public methods check the
 * rules and then commit events; apply() is the only place that changes state.
 */
class Base extends EventEmitter {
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
    this.items = new Map();
    this.comments = new Map();
    this.handovers = new Map();
    this.stages = new Map();
    this.outputs = new Map(); // files, whose content lies next to the event log
    this.runs = new Map(); // what an agent did in one go
    this.jobs = new Map(); // requests to an agent on somebody's computer
    this.templates = new Map();
    this.pages = new Map();
    this.pagesSeq = 0;
    this.skills = new Map();
    this.plugins = new Map();
    this.feed = [];
    this.team = null;
    this.invite = null;
    this.computers = new Map(); // the further computers people use; the first one of each belongs to the member itself
    this.links = new Map(); // links that sign a person in on another computer; never written to disk
    this.live = new Map(); // who is here right now; never written to disk
    this.pulse = new Map(); // last call from each agent; never written to disk
    this.beats = new Map(); // what AIteam on the agent's own computer sees it doing; never written to disk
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
        if (err.newer) throw new Error('Your team was last used with a newer version of AIteam. Please install the latest version. Nothing is lost.');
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
    const { seq } = this;
    const size = this.file && fs.existsSync(this.file) ? fs.statSync(this.file).size : 0;
    try {
      if (this.file) fs.appendFileSync(this.file, JSON.stringify(event) + '\n', { mode: 0o600 });
      this.apply(event);
    } catch (err) { // what cannot be applied now could not be read at the next start either
      this.seq = seq;
      if (this.file && fs.existsSync(this.file)) fs.truncateSync(this.file, size);
      throw err;
    }
    this.emit('change', event);
    return event;
  }

  nextId(prefix) { return prefix + ((this.counters[prefix] ?? 0) + 1); }

  apply({ seq, at, type, by, data }) {
    this.seq = seq;
    if (FEED.has(type) && !(type === 'brief.phase' && !data.flow) && !(['job.asked', 'stage.done'].includes(type) && data.item) && !(type === 'item.changed' && by === 'system')) {
      this.feed.push({ seq, at, type, by, id: data.id, brief: data.brief, note: data.doing ?? data.flow ?? data.status ?? data.verdict });
      if (this.feed.length > 200) this.feed.shift();
    }
    const put = (map, prefix, extra) => {
      this.counters[prefix] = Math.max(this.counters[prefix] ?? 0, Number(data.id.slice(prefix.length))); // an agent that comes back has an old number
      map.set(data.id, { ...data, ...extra, by, at, updated: seq });
    };
    const patch = (map, id, changes) => Object.assign(map.get(id), changes, { updated: seq });
    switch (type) {
      case 'member.added': put(this.members, 'm', {}); break;
      case 'member.removed': patch(this.members, data.id, { removed: true, tokenHash: null }); for (const c of this.computers.values()) if (c.member === data.id) this.computers.delete(c.id); break;
      case 'computer.linked': put(this.computers, 'k', {}); break;
      case 'computer.removed': if (data.id === FIRST) patch(this.members, data.member, { tokenHash: null, tools: [], signedOut: true }); else this.computers.delete(data.id); break;
      case 'member.status': patch(this.members, by, { status: data.text, statusAt: at }); break;
      case 'team.named': this.team = data.name; break;
      case 'invite.created': this.invite = data; break;
      case 'invite.reset': this.invite = null; break;
      case 'agent.added': put(this.agents, 'a', { status: null, seen: 0 }); break;
      case 'agent.revoked':
        patch(this.agents, data.id, { revoked: true, tokenHash: null, status: null });
        // Nobody is left to act on the answer, so its open requests are withdrawn.
        for (const map of [this.gates, this.questions]) for (const x of map.values()) if (x.by === data.id && x.status === 'open') patch(map, x.id, { status: 'withdrawn' });
        break;
      case 'agent.connected': patch(this.agents, by, { connected: at }); break;
      case 'agent.checkin': patch(this.agents, by, { status: { ...data, at } }); break;
      case 'agent.seen': this.agents.get(by).seen = data.upTo; break;
      case 'policy.set': this.policy[data.kind] = data.mode; break;
      case 'brief.created': put(this.briefs, 'b', { status: 'open', lead: data.lead ?? by, agents: data.agents ?? [], flow: null, autoRuns: 0, budget: FREE_RUNS }); break;
      case 'brief.placed': this.briefs.get(data.id).order = data.order; break;
      case 'brief.phase': patch(this.briefs, data.id, { ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)), ...(data.flow && { flowAt: at }) });
        // Whoever starts a workflow has seen its steps, and asks for them.
        if (data.flow === 'running' && data.starter) for (const i of this.items.values()) if (i.brief === data.id && i.status !== 'done') i.asker = data.starter;
        break;
      case 'brief.changed': patch(this.briefs, data.id, data); break;
      case 'item.added': put(this.items, 'i', { status: 'todo' }); break;
      case 'item.changed': if (this.items.has(data.id)) patch(this.items, data.id, data); break; // up to 0.6.2, a step could be sent back after it was removed
      case 'item.removed': this.items.delete(data.id); break;
      case 'comment.added': put(this.comments, 'n', {}); break;
      case 'request.routed': patch(this.requests(data.id), data.id, { routed: data.to }); break;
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
        if (data.verdict === 'accepted') for (const a of this.agents.values()) if (a.status?.brief === d.brief) a.status = null;
        break;
      }
      case 'member.tools': patch(data.computer ? this.computers : this.members, data.computer || by, { tools: data.tools, ...(data.about && (data.computer ? data.about : { computer: data.about })) }); break;
      case 'handover.made': put(this.handovers, 'h', { status: 'open' }); patch(this.briefs, data.brief, { lead: data.to, status: 'assigned' }); break;
      case 'handover.answered': {
        const h = patch(this.handovers, data.id, { status: data.verdict, answer: data.note, answeredAt: at });
        patch(this.briefs, h.brief, { status: 'open', ...(data.verdict === 'declined' && { lead: h.from }) });
        break;
      }
      case 'stage.done': put(this.stages, 's', {}); break;
      case 'output.added': put(this.outputs, 'o', {}); if (data.replaces) patch(this.outputs, data.replaces, { replacedBy: data.id }); break;
      case 'run.started': put(this.runs, 'w', { status: 'running', steps: [] }); break;
      case 'run.ended': patch(this.runs, data.id, { ...data, endedAt: at }); break;
      case 'job.asked': put(this.jobs, 'j', { status: 'asked' }); if (data.auto) this.briefs.get(data.brief).autoRuns += 1; break;
      case 'job.changed': patch(this.jobs, data.id, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))); break;
      case 'template.saved': put(this.templates, 't', {}); break;
      case 'template.removed': this.templates.delete(data.id); break;
      case 'page.saved': { const old = this.pages.get(data.id); if (old) patch(this.pages, data.id, { ...data, by, at }); else put(this.pages, 'e', { first: at }); this.pagesSeq = seq; break; }
      case 'page.checked': patch(this.pages, data.id, { checked: true }); break;
      case 'page.removed': this.pages.delete(data.id); this.pagesSeq = seq; break;
      case 'skill.saved': if (this.skills.has(data.id)) patch(this.skills, data.id, { ...data, by, at }); else put(this.skills, 'u', {}); break;
      case 'skill.accepted': patch(this.skills, data.id, { status: 'ready' }); break;
      case 'skill.removed': this.skills.delete(data.id); break;
      case 'plugin.saved': if (this.plugins.has(data.id)) patch(this.plugins, data.id, { ...data, by, at }); else put(this.plugins, 'x', {}); break;
      case 'plugin.removed': this.plugins.delete(data.id); break;
      default: throw Object.assign(new Error(`unknown event type "${type}"`), { newer: true });
    }
  }

  // ---- people and agents -------------------------------------------------

  addMember(name, by = null) {
    const token = newToken('ath_');
    const id = this.nextId('m');
    this.commit('member.added', by ?? id, { id, name: text(name, 'name', { max: 40 }), tokenHash: hash(token) });
    return { id, token };
  }

  nameTeam(member, { name }) {
    this.ownerOnly(member);
    this.commit('team.named', member, { name: text(name, 'name', { max: 40 }) });
  }

  get owner() { return this.members.values().next().value?.id; }
  ownerOnly(member) { if (member !== this.owner) throw new RuleError(`Only ${this.nameOf(this.owner)}, who hosts this team, can do this.`, 403); }

  /** One link for the whole team. It stops working after a week or when the host resets it. */
  currentInvite(member) {
    if (!this.invite || this.invite.expires <= this.now()) {
      this.commit('invite.created', member, { secret: randomBytes(16).toString('hex'), expires: this.now() + INVITE_DAYS * 86_400_000 });
    }
    return this.invite;
  }

  resetInvite(member) {
    this.ownerOnly(member);
    this.commit('invite.reset', member, {});
  }

  join({ secret, name, computer, mine }) {
    const linked = this.addComputer({ secret, computer });
    if (linked) return linked;
    const known = this.invite && this.invite.expires > this.now() && hash(String(secret)) === hash(this.invite.secret);
    if (mine) throw new RuleError(known ? 'This is an invitation for somebody new. On the computer you already use, open Settings, choose “Add another computer” and copy the link from there.' : 'This link has expired or was already used. Make a new one on the computer you already use.', 403);
    const label = text(name, 'name', { max: 40 });
    if (!this.invite || this.invite.expires <= this.now() || hash(String(secret)) !== hash(this.invite.secret)) throw new RuleError('This invitation has expired or was reset. Ask your teammate for a new one.', 403);
    if (this.taken(label)) throw new RuleError(`Someone called "${label}" is already on this team. If that is you, go back and choose “I already use AIteam”. Otherwise add an initial or surname.`, 409);
    return this.addMember(label);
  }

  // ---- one person, several computers --------------------------------------

  /** The computers of a person, as [{ id, name, platform, at }]. The first one has no record of its own. */
  computersOf(member) {
    const m = this.members.get(member);
    return [...(m.signedOut ? [] : [{ id: FIRST, name: m.computer?.name ?? '', platform: m.computer?.platform ?? '', at: m.at }]), ...[...this.computers.values()].filter((c) => c.member === member).map(({ id, name, platform, at }) => ({ id, name, platform, at }))];
  }
  /** A secret that signs this person in on one more computer. It works once, for ten minutes. */
  linkComputer(member) {
    for (const [k, l] of this.links) if (l.member === member || l.expires <= this.now()) this.links.delete(k);
    if (this.computersOf(member).length >= 10) throw new RuleError('You already use AIteam on ten computers. Remove one first.', 409);
    const secret = randomBytes(16).toString('hex');
    const expires = this.now() + LINK_MINUTES * 60_000;
    this.links.set(hash(secret), { member, expires });
    return { secret, expires };
  }
  addComputer({ secret, computer }) {
    const link = this.links.get(hash(String(secret)));
    if (!link) return null;
    this.links.delete(hash(String(secret)));
    if (link.expires <= this.now() || this.members.get(link.member)?.removed) return null;
    const token = newToken('ath_');
    const id = this.nextId('k');
    this.commit('computer.linked', link.member, { id, member: link.member, ...describeComputer(computer), tokenHash: hash(token) });
    return { id: link.member, token, computer: id };
  }
  /** Signs a person out on one of their computers, for example a lost one. Its agents stop working. */
  removeComputer(member, { id }) {
    const mine = this.computersOf(member);
    if (!mine.some((c) => c.id === id)) throw new RuleError('This computer is not signed in any more.', 404);
    if (member === this.owner && id === FIRST) throw new RuleError('This computer hosts the team, so it cannot be removed.', 409);
    if (mine.length === 1) throw new RuleError('This is your only computer. Leave the team instead.', 409);
    for (const j of this.jobs.values()) if (j.to === member && ['asked', 'running'].includes(j.status) && (this.placeOf(j.worker) || FIRST) === id) this.cancelJob(member, { id: j.id });
    for (const a of this.agents.values()) if (a.owner === member && !a.revoked && a.computer !== null && (a.computer ?? FIRST) === id) this.commit('agent.revoked', member, { id: a.id });
    this.commit('computer.removed', member, { id, member });
  }
  /** Leaves the team, or only this computer if the person still uses others. */
  signOut(member, computer) {
    if (this.computersOf(member).length > 1) { this.removeComputer(member, { id: computer || FIRST }); return { left: false }; }
    this.removeMember(member, { id: member });
    return { left: true };
  }

  taken(label) {
    const same = (x) => x.name.toLowerCase() === label.toLowerCase();
    return [...this.members.values()].some((m) => !m.removed && same(m)) || [...this.agents.values()].some((a) => !a.revoked && same(a));
  }

  /** The host can remove anyone; everyone can leave. */
  removeMember(member, { id }) {
    if (id !== member) this.ownerOnly(member);
    this.find(this.members, id, 'person');
    if (id === this.owner) throw new RuleError('The person hosting the team cannot be removed.', 409);
    for (const a of this.agents.values()) if (a.owner === id && !a.revoked) this.commit('agent.revoked', member, { id: a.id });
    this.commit('member.removed', member, { id });
    for (const h of this.handovers.values()) if (h.to === id && h.status === 'open') this.commit('handover.answered', member, { id: h.id, brief: h.brief, verdict: 'declined', note: '' });
    for (const j of this.jobs.values()) if (j.to === id && ['asked', 'running'].includes(j.status)) this.cancelJob(member, { id: j.id });
    // Tasks that person led go back to whoever gave them, so nothing is left without a lead.
    for (const b of this.briefs.values()) if (b.lead === id && b.status !== 'done') this.commit('brief.changed', member, { id: b.id, lead: this.members.get(b.by)?.removed ? this.owner : b.by, status: 'open' });

  }

  setStatus(member, { text: words }) {
    this.commit('member.status', member, { text: text(words, 'text', { max: 100, required: false }) });
  }

  // Presence is kept in memory only: it is about now, not history.
  arrive(member) {
    const p = this.live.get(member) ?? { streams: 0, state: 'active', viewing: null };
    this.live.set(member, { ...p, streams: p.streams + 1 });
    this.emit('presence');
    return () => {
      const now = this.live.get(member);
      this.live.set(member, { ...now, streams: now.streams - 1, viewing: now.streams > 1 ? now.viewing : null, seen: this.now() });
      this.emit('presence');
    };
  }

  setPresence(member, { state, viewing }) {
    const p = this.live.get(member) ?? { streams: 0 };
    const next = { ...p, state: state === 'away' ? 'away' : 'active', viewing: this.briefs.has(viewing) ? viewing : null };
    if (next.state === p.state && next.viewing === p.viewing) return;
    this.live.set(member, next);
    this.emit('presence');
  }

  /** Called on every agent request, so the team can see which agents are really running. */
  heard(agent) {
    const before = this.pulse.get(agent) ?? 0;
    this.pulse.set(agent, this.now());
    if (this.now() - before > 60_000) this.emit('presence');
  }

  /** Sent by the AIteam app that runs the agent. It says that something happens, never what. */
  beat(agent, { state }) {
    if (!['starting', 'working', 'your_turn', 'stopped'].includes(state)) throw new RuleError('Unknown state.');
    const before = this.beats.get(agent);
    this.beats.set(agent, { state, at: this.now(), since: before?.state === state ? before.since : this.now() });
    if (before?.state !== state) this.emit('presence');
  }

  /** `computer` is where the agent runs, or null for one that was connected by hand and can be anywhere. */
  addAgent(owner, { name, client, reuse }, computer = null) {
    const label = text(name, 'name', { max: 40 });
    // An agent the same person added long ago and never used gives its place to the new one.
    const old = reuse && [...this.agents.values()].find((a) => a.name === label && a.owner === owner && !a.connected && !a.revoked && this.now() - a.at > 3600_000);
    if (old) {
      const token = newToken('ata_');
      this.commit('agent.added', owner, { id: old.id, name: label, client: text(client, 'client', { max: 40 }), owner, computer, tokenHash: hash(token) });
      return { id: old.id, token };
    }
    if (this.taken(label)) throw new RuleError(`The name "${label}" is already used in this team.`, 409);
    const token = newToken('ata_');
    const id = this.nextId('a');
    this.commit('agent.added', owner, { id, name: label, client: text(client, 'client', { max: 40 }), owner, computer, tokenHash: hash(token) });
    return { id, token };
  }

  revokeAgent(member, { id }) {
    const a = this.find(this.agents, id, 'agent');
    if (a.owner !== member) this.ownerOnly(member);
    this.commit('agent.revoked', member, { id });
  }

  markConnected(id) {
    if (!this.agents.get(id).connected) this.commit('agent.connected', id, {});
  }

  authenticate(token) {
    if (!token) return null;
    const h = hash(token);
    for (const m of this.members.values()) if (m.tokenHash === h) return { kind: 'member', id: m.id, computer: '' };
    for (const c of this.computers.values()) if (c.tokenHash === h) return { kind: 'member', id: c.member, computer: c.id };
    for (const a of this.agents.values()) if (a.tokenHash === h) return { kind: 'agent', id: a.id };
    return null;
  }

  isHuman(id) { return this.members.has(id); }
  nameOf(id) { return this.agents.get(id)?.name ?? this.members.get(id)?.name ?? this.worker(id)?.name ?? (id === 'system' ? 'AIteam' : id); }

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

  person(id) {
    const m = this.find(this.members, id, 'person');
    if (m.removed) throw new RuleError(`${m.name} is no longer on this team.`, 409);
    return m.id;
  }

  agentIds(ids) {
    return [...new Set(list(ids, 'agents'))].map((id) => {
      const a = this.find(this.agents, id, 'agent');
      if (a.revoked) throw new RuleError(`${a.name} is no longer connected.`, 409);
      return a.id;
    });
  }

  changeBrief(member, { id, lead, agents, title, goal, done_when, constraints, due, autonomy, priority, labels }) {
    const b = this.brief(this.find(this.briefs, id, 'task').id);
    const next = { id: b.id };
    if (lead !== undefined) next.lead = this.person(lead);
    if (agents !== undefined) next.agents = this.agentIds(agents);
    if (title !== undefined) next.title = text(title, 'title', { max: 120 });
    if (goal !== undefined) next.goal = text(goal, 'goal', { max: 4000 });
    if (done_when !== undefined) next.done_when = text(done_when, 'done_when', { max: 2000, required: false });
    if (constraints !== undefined) next.constraints = text(constraints, 'constraints', { max: 2000, required: false });
    if (due !== undefined) next.due = this.day(due);
    if (autonomy !== undefined) next.autonomy = autonomy === 'free' ? 'free' : 'ask';
    if (priority !== undefined) next.priority = this.rankOf(priority);
    if (labels !== undefined) next.labels = this.labelsOf(labels);
    this.commit('brief.changed', member, next);
  }
  rankOf(priority) { if (![0, 1, 2, 3].includes(Number(priority))) throw new RuleError('priority must be 0 (low) to 3 (urgent).'); return Number(priority); }
  labelsOf(labels) { return [...new Set(list(labels, 'labels', 6).map((l) => text(l, 'label', { max: 24 }).replace(/^#/, '')))]; }

  /** Moves a card on the board. The states an answer from somebody else decides cannot be reached by dragging. */
  moveBrief(member, { id, status, order }) {
    const b = this.find(this.briefs, id, 'task');
    if (order !== undefined && Number.isFinite(order)) this.commit('brief.placed', member, { id, order });
    if (status === undefined || status === b.status) return;
    if (b.status === 'assigned') throw new RuleError(`${this.nameOf(b.lead)} has not taken this task on yet.`, 409);
    if (!['open', 'stage', 'review', 'done'].includes(status)) throw new RuleError('A task gets there when you give it to somebody.', 409);
    if (status === 'done' || b.status === 'done') { this.finish(member, { id, done: status === 'done' }); if (status !== 'done' && status !== 'open') this.commit('brief.phase', member, { id, status }); return; }
    this.commit('brief.phase', member, { id, status });
  }

  day(value) {
    const s = text(value, 'due', { max: 10, required: false });
    if (s && (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(Date.parse(s)))) throw new RuleError('The date must look like 2027-01-31.');
    return s;
  }

  /** People decide when a task is finished, and can pick it up again. */
  finish(member, { id, done }) {
    const b = this.find(this.briefs, id, 'task');
    this.commit('brief.changed', member, { id: b.id, status: done ? 'done' : 'open' });
    if (done) for (const d of this.deliveries.values()) if (d.brief === b.id && d.status === 'open') this.commit('delivery.reviewed', member, { id: d.id, verdict: 'accepted', note: '' });
  }

  // ---- shared by people and agents ----------------------------------------

  /** Who does what. An item belongs to a person, an agent or nobody yet. */
  addItem(by, { brief, text: words, owner }) {
    const b = this.brief(brief);
    const id = this.nextId('i');
    this.commit('item.added', by, { id, brief: b.id, text: text(words, 'text', { max: 200 }), owner: this.assignee(owner, by), asker: this.personOf(by) });
    return { id };
  }

  changeItem(by, { id, status, owner, text: words }) {
    const item = this.find(this.items, id, 'item');
    const b = this.brief(item.brief);
    if (status === 'done' && b.flow && b.flow !== 'draft' && item.status !== 'done') {
      // AIteam finishes a step itself once the agent has answered and its files have arrived.
      if (!this.isHuman(by) && [...this.jobs.values()].some((j) => j.item === id && j.status === 'running')) return { note: 'Noted. The step is finished when your message ends.' };
      return this.finishStep(by, { id, verdict: item.kind === 'check' ? 'pass' : undefined });
    }
    const next = { id, brief: item.brief };
    if (status !== undefined) {
      if (!ITEM_STATES.includes(status)) throw new RuleError(`status must be one of ${ITEM_STATES.join(', ')}.`);
      next.status = status;
    }
    if (owner !== undefined) next.owner = this.assignee(owner, by);
    else if (status === 'doing' && !item.owner) next.owner = by;
    if (words !== undefined) next.text = text(words, 'text', { max: 200 });
    if (words !== undefined || owner !== undefined) {
      if ([...this.jobs.values()].some((j) => j.item === id && ['asked', 'running'].includes(j.status))) throw new RuleError('This step has already been given out. Stop it first.', 409);
      next.asker = this.personOf(by);
    }
    this.commit('item.changed', by, next);
    this.advance(b.id);
    return undefined;
  }

  removeItem(member, { id }) {
    const b = this.brief(this.find(this.items, id, 'item').brief);
    this.commit('item.removed', member, { id });
    this.advance(b.id);
  }

  assignee(id, by) {
    if (!id) return null;
    if (String(id).includes('/')) {
      const w = this.worker(id);
      if (!w) throw new RuleError('This agent is not available any more.', 404);
      return this.usable(w.id, by);
    }
    return this.agents.has(id) ? this.agentIds([id])[0] : this.person(id);
  }

  comment(by, { brief, text: words }) {
    const b = this.brief(brief, { writable: false });
    const body = text(words, 'text', { max: 8000 });
    const id = this.nextId('n');
    this.commit('comment.added', by, { id, brief: b.id, text: body, mentions: this.mentions(body) });
    return { id };
  }

  mentions(body) {
    const found = [];
    let rest = body.toLowerCase();
    const names = [...this.members.values()].filter((m) => !m.removed).concat([...this.agents.values()].filter((a) => !a.revoked)).sort((a, b) => b.name.length - a.name.length);
    for (const { id, name } of names) {
      const at = `@${name.toLowerCase()}`;
      if (rest.includes(at)) { found.push(id); rest = rest.replaceAll(at, ' '); }
    }
    return found;
  }

  requests(id) {
    const map = { g: this.gates, q: this.questions, c: this.conflicts, r: this.deliveries }[String(id)[0]];
    if (!map?.has(id)) throw new RuleError(`No request with id "${id}".`, 404);
    return map;
  }

  route(member, { id, to }) {
    if (this.requests(id).get(id).status !== 'open') throw new RuleError('This was already dealt with.', 409);
    this.commit('request.routed', member, { id, to: this.person(to) });
  }

  /** The person expected to answer: an agent's owner approves its actions, the task lead does the rest. */
  responsible(x) {
    const wanted = x.routed ?? (this.gates.has(x.id) ? this.agents.get(x.by)?.owner : this.briefs.get(x.brief)?.lead);
    return this.members.get(wanted) && !this.members.get(wanted).removed ? wanted : this.owner;
  }

  /** What an agent is doing right now, and whom it is waiting for. */
  agentState(a) {
    if (!a.connected) return { state: 'new' };
    const mine = (map) => [...map.values()].findLast((x) => x.by === a.id && x.status === 'open');
    const gate = mine(this.gates);
    if (gate) return { state: 'waiting', for: 'approval', on: this.responsible(gate), ref: gate.id, since: gate.at };
    const q = mine(this.questions);
    if (q) return { state: 'waiting', for: 'answer', on: q.reachedHuman ? this.responsible(q) : q.to, ref: q.id, since: q.at };
    const c = [...this.conflicts.values()].find((x) => x.status === 'open' && x.decisions.some((d) => this.decisions.get(d).by === a.id));
    if (c) return { state: 'waiting', for: 'agreement', on: c.reachedHuman ? this.responsible(c) : c.decisions.map((d) => this.decisions.get(d).by).find((id) => id !== a.id), ref: c.id, since: c.at };
    const r = mine(this.deliveries);
    if (r) return { state: 'waiting', for: 'review', on: this.responsible(r), ref: r.id, since: r.at };
    const heard = Math.max(this.pulse.get(a.id) ?? 0, a.status?.at ?? 0);
    const beat = this.beats.get(a.id);
    if (beat && this.now() - beat.at < BEAT_LASTS_MS) {
      if (beat.state === 'your_turn') return { state: 'waiting', for: 'reply', on: a.owner, since: beat.since };
      if (beat.state !== 'stopped') return { state: 'working', heard: beat.at };
      if (heard <= beat.at) return { state: 'idle', heard };
    }
    if (!a.status) return { state: 'idle', heard };
    return { state: this.now() - heard > QUIET_AFTER_MS ? 'quiet' : 'working', heard };
  }

  createBrief(member, { title, goal, done_when, constraints, lead, agents, due, autonomy, note, priority = 1, labels }) {
    const id = this.nextId('b');
    this.commit('brief.created', member, {
      id,
      title: text(title, 'title', { max: 120 }),
      goal: text(goal, 'goal', { max: 4000 }),
      done_when: text(done_when, 'done_when', { max: 2000, required: false }),
      constraints: text(constraints, 'constraints', { max: 2000, required: false }),
      lead: member,
      agents: this.agentIds(agents),
      due: this.day(due),
      autonomy: autonomy === 'free' ? 'free' : 'ask',
      priority: this.rankOf(priority),
      labels: this.labelsOf(labels),
    });
    // A task for someone else waits until that person takes it.
    if (lead && this.person(lead) !== member) this.commit('handover.made', member, { id: this.nextId('h'), brief: id, from: member, to: lead, first: true, note: text(note, 'note', { max: 2000, required: false }) });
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
    // In a workflow, changes go to whoever did the last step.
    const last = verdict === 'changes' && this.briefs.get(d.brief).flow === 'running' && this.steps(d.brief).filter((i) => i.kind !== 'check').at(-1);
    if (last) { this.commit('item.changed', member, { id: last.id, brief: d.brief, status: 'todo', feedback: note, redo: true }); for (const x of this.dependants(last.id)) this.commit('item.changed', member, { id: x, brief: d.brief, status: 'todo' }); this.advance(d.brief); }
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
    // One step is not the whole task: a workflow is delivered when its last step is done.
    if (b.flow === 'running' && [...this.jobs.values()].some((j) => j.agent === agent && j.brief === b.id && j.item && j.status === 'running')) return { status: 'not_needed', note: 'AIteam hands over the whole work after the last step. Just finish your message.' };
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
    if (this.jobs.has(id)) { const j = this.jobs.get(id); return { id, status: ['asked', 'running'].includes(j.status) ? 'open' : j.status, answer: j.reply, note: j.reason, by: name(j.agent ?? j.worker), waits_for: j.status === 'asked' && this.needsOk(j) ? name(j.to) : undefined }; }
    if (this.deliveries.has(id)) { const d = this.deliveries.get(id); return { id, status: d.status, note: d.note, by: name(d.reviewedBy) }; }
    throw new RuleError(`Nothing to wait for with id "${id}".`, 404);
  }

  // ---- the content of files ------------------------------------------------

  get filesDir() {
    this.dir ??= this.file ? path.join(path.dirname(this.file), 'files') : fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-files-'));
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return this.dir;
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
        ...mine(this.jobs).filter((j) => ['done', 'failed', 'declined', 'cancelled'].includes(j.status) && news(j)),
        ...[...this.conflicts.values()].filter((c) => c.status === 'settled' && c.settledBy !== agent && news(c) && c.decisions.some((d) => this.decisions.get(d).by === agent)),
      ].map((x) => this.outcome(x.id)),
      messages: [...this.comments.values()].filter((n) => n.at && n.updated > me.seen && n.by !== agent && this.concerns(n, me))
        .map((n) => ({ brief: n.brief, from: this.nameOf(n.by) + (this.isHuman(n.by) ? ' (human)' : ''), text: n.text, mentions_you: n.mentions.includes(agent) || undefined })),
      your_items: [...this.items.values()].filter((i) => i.owner === agent && i.status !== 'done' && this.briefs.get(i.brief).status !== 'done')
        .map((i) => ({ id: i.id, brief: i.brief, text: i.text, status: i.status })),
    };
    const open = [...this.briefs.values()].filter((b) => b.status !== 'done');
    const assigned = open.filter((b) => b.agents.includes(agent));
    const focus = brief ? this.brief(brief, { writable: false }) : open.length === 1 ? open[0] : assigned.length === 1 ? assigned[0] : null;
    const result = {
      you: me.name,
      open_briefs: open.map((b) => ({ id: b.id, title: b.title, status: b.status, assigned_to_you: b.agents.includes(agent) || undefined })),
      inbox,
      brief: focus && this.digest(focus, agent),
    };
    if (inbox.results.length || inbox.messages.length) this.commit('agent.seen', agent, { upTo: this.seq });
    return result;
  }

  /** People's messages reach every agent on the task; agents' messages only reach whom they mention. */
  concerns(n, agent) {
    if (n.mentions.includes(agent.id)) return true;
    return this.isHuman(n.by) && !n.mentions.length && (agent.status?.brief === n.brief || this.briefs.get(n.brief).agents.includes(agent.id));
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
      items: here(this.items).map((i) => ({ id: i.id, text: i.text, status: i.status, owner: i.owner ? this.nameOf(i.owner) : undefined, after: i.after?.length ? i.after : undefined, result: i.result ? i.result.slice(0, 400) : undefined })),
      stage_results: here(this.stages).filter((s) => !s.item).map((s) => ({ title: s.title, by: this.nameOf(s.by), note: s.note.slice(0, 400) })),
      files: here(this.outputs).filter((o) => !o.replacedBy).map((o) => (o.kind === 'material' ? `Materials/${o.name}` : o.name)),
      changes_requested: ['open', 'stage'].includes(b.status) && lastReview ? lastReview.note : undefined,
    };
  }

  metrics() {
    const all = (map) => [...map.values()];
    const reached = all(this.questions).filter((q) => q.reachedHuman).length + all(this.conflicts).filter((c) => c.reachedHuman).length
      + all(this.gates).filter((g) => !g.auto).length + all(this.deliveries).filter((d) => d.status !== 'replaced').length;
    const settled = all(this.questions).filter((q) => q.status === 'answered' && !q.reachedHuman).length
      + all(this.conflicts).filter((c) => c.status === 'settled' && !c.reachedHuman).length + all(this.gates).filter((g) => g.auto).length;
    return { reached, settled, done: all(this.briefs).filter((b) => b.status === 'done').length };
  }

  snapshot() {
    const strip = ({ tokenHash, seen, computer, ...rest }) => rest; // what somebody's computers are called is their own business
    const all = (map) => [...map.values()];
    const routed = (x) => (x.status === 'open' ? { ...x, for: this.responsible(x) } : x);
    return {
      seq: this.seq, now: this.now(), metrics: this.metrics(), policy: this.policy, gateKinds: GATE_KINDS,
      team: this.team ?? `${this.nameOf(this.owner)}'s team`, owner: this.owner,
      members: all(this.members).filter((m) => !m.removed).map((m) => {
        const p = this.live.get(m.id);
        return { ...strip(m), presence: p?.streams > 0 ? p.state : 'offline', viewing: p?.streams > 0 ? p.viewing : null, seen: p?.seen };
      }),
      agents: all(this.agents).filter((a) => !a.revoked).map((a) => ({ ...strip(a), now: this.agentState(a) })),
      names: Object.fromEntries([...all(this.members), ...all(this.agents)].map((x) => [x.id, x.name])),
      ...this.workView(), ...this.libraryView(),
      briefs: all(this.briefs), decisions: all(this.decisions), items: all(this.items).map((i) => ({ ...i, result: i.result?.slice(0, 1200), ready: this.briefs.get(i.brief).flow === 'running' && this.stepReady(i) })), comments: all(this.comments).slice(-300), feed: this.feed,
      questions: all(this.questions).map(routed), conflicts: all(this.conflicts).map(routed), gates: all(this.gates).map(routed), deliveries: all(this.deliveries).map(routed),
    };
  }
}

export class Store extends Library(Work(Base)) {}
