// How work moves through a team: handing tasks to people, workflows, asking each other's agents for help,
// stage results, files, and a record of what every agent did. Added to Store, which keeps the event log.
import { RuleError, describeComputer, list, text } from './rules.js';

export const FREE_RUNS = 20; // how often agents may start agents on one task before a person has to allow more
export const MAX_ROUNDS = 3; // how often a check may send work back before a person looks at it
const MAX_JOB_DEPTH = 3;
// An agent works for its owner, or for the whole team. Up to 0.6.2 there was also 'ask': for others after a question.
export const SHARE = ['me', 'ask', 'team'];
const STEP_KINDS = ['work', 'check'];
/** "m2/claude" is the Claude on the computer a person joined with, "m2/claude@k1" the one on another of their computers. */
const partsOf = (id) => { const [, member, tool, place = ''] = /^([^/]*)\/([^@]*)(?:@(.*))?$/.exec(String(id ?? '')) ?? []; return { member, tool, place }; };
const TOOL_ID = /^[a-z0-9-]{1,30}$/;
const LIVE_STEPS = 6;
const LOST_AFTER_MS = 4 * 60_000;

const first = (name) => name.split(' ')[0];
/** Keeps a relative file name inside the task's folder on every computer. */
function fileName(value) {
  const parts = text(value, 'name', { max: 240 }).split(/[\\/]+/).filter((p) => p && p !== '.');
  if (!parts.length || parts.some((p) => p === '..' || p.startsWith('.') || /[\u0000-\u001f:]/.test(p))) throw new RuleError('This file name cannot be used.');
  return parts.join('/');
}

export const Work = (Base) => class extends Base {
  constructor(...args) {
    super(...args);
    this.budgetOf = FREE_RUNS;
  }

  // ---- the agents a team can use -------------------------------------------

  /** Each person's app tells which agents are ready on that computer, and who may use them. */
  setTools(member, { tools, computer }, place = '') {
    const next = list(tools, 'tools', 20).map((t) => {
      if (!TOOL_ID.test(t?.id ?? '')) throw new RuleError('Unknown agent.');
      return { id: t.id, name: text(t.name, 'name', { max: 40 }), product: text(t.product, 'product', { max: 40 }), ready: Boolean(t.ready), share: SHARE.includes(t.share) ? t.share : 'me' };
    });
    const now = place ? this.computers.get(place) : this.members.get(member);
    const about = computer ? describeComputer(computer) : undefined;
    const known = place ? { name: now.name, platform: now.platform } : now.computer;
    if (JSON.stringify(next) !== JSON.stringify(now.tools ?? []) || (about && JSON.stringify(about) !== JSON.stringify(known))) this.commit('member.tools', member, { tools: next, ...(place && { computer: place }), about });
  }

  placeOf(id) { return partsOf(id).place; }
  worker(id) {
    const { member: m, tool, place } = partsOf(id);
    const who = this.members.get(m);
    if (!who || who.removed) return null;
    const where = place ? this.computers.get(place) : who;
    const t = (!place || where?.member === m) && where?.tools?.find((x) => x.id === tool);
    return t ? { ...t, id: `${m}/${tool}${place && `@${place}`}`, tool, member: m, place, name: `${first(who.name)}’s ${t.name}${place && ` (${where.name})`}` } : null;
  }
  workers() {
    return [...this.members.values()].filter((m) => !m.removed).flatMap((m) => [{ id: '', tools: m.tools }, ...[...this.computers.values()].filter((c) => c.member === m.id)]
      .flatMap((c) => (c.tools ?? []).map((t) => this.worker(`${m.id}/${t.id}${c.id && `@${c.id}`}`))));
  }
  /** The person behind a member, an agent or a pooled agent. */
  personOf(id) { return this.members.has(id) ? id : this.agents.get(id)?.owner ?? (String(id).includes('/') ? partsOf(id).member : null); }

  /** Somebody's own agent uses up that person's plan, so others give work to the person, who decides which agent does it. */
  mayUse(w, by) { return w.share !== 'me' || this.personOf(by) === w.member; }
  usable(id, by) {
    const w = this.worker(id);
    if (w && !this.mayUse(w, by)) { const who = this.nameOf(w.member); throw new RuleError(`${w.name} is only for ${who}. Give this to ${who} instead.`, 403); }
    return id;
  }

  /** Finds whoever an agent means: by id or by name, person or agent. */
  someone(name, by) {
    if (!name || /^(anyone|nobody)$/i.test(name)) return null;
    const same = (x) => x.id === name || x.name.toLowerCase() === String(name).toLowerCase();
    const found = this.workers().find((w) => same(w) && w.ready) ?? [...this.members.values()].find((m) => !m.removed && same(m)) ?? [...this.agents.values()].find((a) => !a.revoked && same(a));
    if (!found) throw new RuleError(`Nobody here is called "${name}". Use a name from the team tool.`, 404);
    return this.usable(this.pooled(found.id), by);
  }
  /** An agent that is already on a task belongs to a tool in the pool, which can be started again. */
  pooled(id) {
    const a = this.agents.get(id);
    return this.workers().find((w) => a && w.member === a.owner && w.product === a.client && w.place === (a.computer && a.computer !== 'first' ? a.computer : ''))?.id ?? id;
  }

  /** Who can be given work by this person or their agents. */
  describeTeam(by) {
    return {
      people: [...this.members.values()].filter((m) => !m.removed).map((m) => ({ name: m.name, working_on: m.status || undefined })),
      agents: this.workers().filter((w) => w.ready && this.mayUse(w, by)).map((w) => ({ name: w.name, program: w.product, starts: w.share === 'team' || w.member === this.personOf(by) ? 'right away' : `for ${first(this.nameOf(w.member))} right away, for others after ${first(this.nameOf(w.member))} agrees` })),
    };
  }

  // ---- asking an agent to do something -------------------------------------

  /** People and agents can both ask. Whether it runs is decided on the computer of the agent's owner. */
  request(by, { brief, worker, text: words, item = null }) {
    const b = this.brief(brief);
    const w = this.worker(worker);
    if (!w) throw new RuleError('This agent is not available any more.', 404);
    if (!w.ready) throw new RuleError(`${w.name} is not set up yet.`, 409);
    this.usable(w.id, by);
    const auto = !this.isHuman(by) || item !== null;
    const depth = this.isHuman(by) ? 1 : 1 + Math.max(0, ...[...this.jobs.values()].filter((j) => j.agent === by && j.status === 'running').map((j) => j.depth));
    if (depth > MAX_JOB_DEPTH) throw new RuleError('This has been passed on too many times. Do it yourself, or ask a person.', 409);
    if (auto && b.autoRuns >= b.budget) {
      if (b.flow === 'running') this.commit('brief.phase', 'system', { id: b.id, flow: 'paused', reason: 'limit' });
      throw new RuleError(`Agents have started each other ${b.autoRuns} times on this task. A person has to allow more.`, 409);
    }
    const id = this.nextId('j');
    this.commit('job.asked', by, { id, brief: b.id, item, worker: w.id, to: w.member, text: text(words, 'text', { max: 8000 }), auto, depth });
    return { id, status: 'open', agent: w.name, waits_for: this.needsOk(this.jobs.get(id)) ? this.nameOf(w.member) : undefined };
  }
  /** Steps in a workflow are asked for by whoever started it. */
  needsOk(j) {
    const from = this.isHuman(j.by) || this.agents.has(j.by) ? this.personOf(j.by) : null;
    return from !== j.to && this.worker(j.worker)?.share !== 'team';
  }
  /** `place` is the computer that calls, so that only the one with this agent takes the work. */
  myJob(member, id, states, place) {
    const j = this.find(this.jobs, id, 'job');
    if (j.to !== member) throw new RuleError('Only the owner of this agent can do this.', 403);
    if (place !== undefined && place !== this.placeOf(j.worker)) throw new RuleError('This agent is on another computer.', 403);
    if (!states.includes(j.status)) throw new RuleError('This was already dealt with.', 409);
    return j;
  }
  takeJob(member, { id }, place) { this.myJob(member, id, ['asked'], place); this.commit('job.changed', member, { id, status: 'running' }); }
  jobAgent(member, { id, agent, run }, place) { this.myJob(member, id, ['running'], place); this.commit('job.changed', member, { id, agent: this.agents.get(agent)?.owner === member ? agent : undefined, run }); }
  declineJob(member, { id, reason }) {
    const j = this.myJob(member, id, ['asked']);
    this.commit('job.changed', member, { id, status: 'declined', reason: text(reason, 'reason', { max: 500, required: false }) });
    if (j.item) this.block(j.item, `${this.nameOf(member)} did not start ${this.nameOf(j.worker)}${reason ? `: ${reason}` : '.'}`);
  }
  cancelJob(member, { id }) {
    const j = this.find(this.jobs, id, 'job');
    if (!['asked', 'running'].includes(j.status)) throw new RuleError('This was already dealt with.', 409);
    this.commit('job.changed', member, { id, status: 'cancelled' });
    if (j.item) this.block(j.item, `${this.nameOf(member)} stopped it.`);
  }
  endJob(member, { id, ok, reply, outputs, verdict }, place) {
    const j = this.find(this.jobs, id, 'job');
    if (j.status === 'cancelled') return;
    this.myJob(member, id, ['running'], place);
    const words = text(reply, 'reply', { max: 8000, required: false });
    this.commit('job.changed', member, { id, status: ok ? 'done' : 'failed', reply: words });
    if (!j.item || !this.items.has(j.item) || this.briefs.get(j.brief).status === 'done') return;
    if (!ok) this.block(j.item, words || 'The agent stopped.');
    else this.finishStep(j.agent ?? member, { id: j.item, result: words, outputs, verdict }, { auto: true });
  }

  // ---- workflows -----------------------------------------------------------

  steps(brief) { return [...this.items.values()].filter((i) => i.brief === brief); }
  stepReady(i) { return i.status === 'todo' && (i.after ?? []).every((id) => !this.items.has(id) || this.items.get(id).status === 'done'); }

  /**
   * Sets the steps of a task. Steps name the earlier steps they wait for by position, so a workflow can branch
   * and join but never loop; only a check can send work back. Finished steps always stay.
   */
  plan(by, { brief, steps }) {
    const b = this.brief(brief);
    const human = this.isHuman(by);
    if (!human && b.flow && b.flow !== 'draft') throw new RuleError('The plan is already running. Ask a person to change it.', 409);
    const wanted = list(steps, 'steps', 30);
    if (!wanted.length) throw new RuleError('A workflow needs at least one step.');
    const old = this.steps(b.id);
    const rows = wanted.map((s, n) => {
      // Models tend to forget this, and then everything would start at once, even the final check.
      if (!human && n > 0 && !Array.isArray(s?.after)) throw new RuleError(`Step ${n + 1} ("${String(s?.title ?? '').slice(0, 60)}") does not say which earlier steps it needs. Send the whole plan again with "after" for every step, for example [1, 2], or [] if it can start right away.`);
      const after = [...new Set(list(s?.after, 'after').map(Number))];
      if (after.some((k) => !Number.isInteger(k) || k < 1 || k > n)) throw new RuleError(`Step ${n + 1} can only wait for earlier steps.`);
      const kind = STEP_KINDS.includes(s.kind) ? s.kind : 'work';
      if (kind === 'check' && !after.length) throw new RuleError(`Step ${n + 1} is a check, so it has to come after the step it checks.`);
      const who = s.who ?? s.owner;
      const same = human && old.find((i) => i.id === s.id && i.owner === who); // a step may stay with somebody's own agent
      return { id: old.some((i) => i.id === s.id) ? s.id : null, text: text(s.title ?? s.text, `title of step ${n + 1}`, { max: 200 }), how: text(s.how, `how of step ${n + 1}`, { max: 2000, required: false }), kind, after, owner: same ? who : human ? this.assignee(who, by) : this.someone(who, by) };
    });
    const asker = this.personOf(by);
    const keep = new Set(rows.map((r) => r.id));
    for (const i of old) if (!keep.has(i.id) && !['done', 'doing'].includes(i.status)) this.commit('item.removed', by, { id: i.id });
    const ids = [];
    for (const { id, after, ...row } of rows) {
      const waits = after.map((k) => ids[k - 1]);
      if (id && ['done', 'doing'].includes(this.items.get(id).status)) { ids.push(id); continue; }
      if (id) {
        const i = this.items.get(id);
        // Whoever changes what a step says or who does it is the one who asks for it from then on.
        const same = ['text', 'how', 'kind', 'owner'].every((k) => (i[k] ?? '') === (row[k] ?? ''));
        this.commit('item.changed', by, { id, brief: b.id, ...row, after: waits, ...(!same && { asker }) });
      }
      const at = id ?? this.nextId('i');
      if (!id) this.commit('item.added', by, { id: at, brief: b.id, ...row, after: waits, asker });
      ids.push(at);
    }
    const free = !human && b.autonomy === 'free';
    if (!human || !b.flow) this.commit('brief.phase', by, { id: b.id, flow: free ? 'running' : 'draft', planner: human ? undefined : by, starter: free ? asker : undefined });
    this.advance(b.id);
    return { steps: ids.map((id, n) => ({ step: n + 1, id })), status: b.flow, note: !human && !free ? 'A person looks at the plan and starts it. You are done for now.' : undefined };
  }

  runFlow(member, { id, on }) {
    const b = this.brief(this.find(this.briefs, id, 'task').id);
    if (!this.steps(b.id).length) throw new RuleError('Add at least one step first.');
    if (on) this.commit('brief.phase', member, { id: b.id, flow: 'running', reason: null, starter: member, budget: b.autoRuns >= b.budget ? b.autoRuns + FREE_RUNS : b.budget });
    else this.commit('brief.phase', member, { id: b.id, flow: 'paused', reason: 'person' });
    this.advance(b.id);
  }

  /**
   * Starts everything whose turn has come. Called after every change that could make it so. A step is asked for by the
   * person who started the workflow with it, or who changed it since. It must never pass for a request of somebody else:
   * a person's own requests start their agents without a question.
   */
  advance(id) {
    const b = this.briefs.get(id);
    if (b.flow !== 'running' || b.status === 'done') return;
    for (const i of this.steps(id)) {
      if (b.flow !== 'running' || !this.stepReady(i) || !String(i.owner).includes('/')) continue; // people start their own steps
      this.commit('item.changed', 'system', { id: i.id, brief: id, status: 'doing', started: this.now(), problem: null });
      try { this.request(i.asker ?? this.personOf(i.by) ?? b.by, { brief: id, worker: i.owner, text: i.text, item: i.id }); } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        if (b.reason === 'limit') this.commit('item.changed', 'system', { id: i.id, brief: id, status: 'todo' }); else this.block(i.id, err.message);
      }
    }
    const all = this.steps(id);
    const next = all.some((i) => i.status === 'doing') ? 'open' : all.some((i) => i.status === 'done') ? 'stage' : b.status;
    if (['open', 'stage'].includes(b.status) && next !== b.status) this.commit('brief.phase', 'system', { id, status: next });
    if (all.length && all.every((i) => i.status === 'done') && !['review', 'done'].includes(b.status)) {
      const last = all.reduce((x, y) => ((y.finished ?? 0) >= (x.finished ?? 0) ? y : x));
      this.commit('delivery.made', last.doneBy ?? b.lead, { id: this.nextId('r'), brief: id, summary: (last.result || last.text).slice(0, 1500), evidence: all.filter((i) => i.kind === 'check').map((i) => ({ check: i.text.slice(0, 300), result: (i.result || 'Passed').slice(0, 500) })), risks: '' });
    }
  }

  block(id, problem) {
    const i = this.items.get(id);
    if (!i) return;
    this.commit('item.changed', 'system', { id, brief: i.brief, status: 'blocked', problem: String(problem).slice(0, 500), problemAt: this.now() });
    this.advance(i.brief);
  }

  /** Everything that builds on a step, directly or not. */
  dependants(id) {
    const found = new Set();
    const walk = (at) => { for (const i of this.items.values()) if (i.after?.includes(at) && !found.has(i.id)) { found.add(i.id); walk(i.id); } };
    walk(id);
    return found;
  }

  finishStep(by, { id, result, verdict, outputs }, { auto = !this.isHuman(by) } = {}) {
    const i = this.find(this.items, id, 'step');
    const b = this.brief(i.brief);
    if (i.status === 'done') throw new RuleError('This step is already done.', 409);
    if (b.flow && !['doing', 'blocked'].includes(i.status) && !this.stepReady(i)) throw new RuleError('This step waits for earlier ones.', 409);
    const words = text(result, 'result', { max: 8000, required: false });
    const files = list(outputs, 'outputs', 60).filter((o) => this.outputs.get(o)?.brief === b.id);
    if (i.kind === 'check' && !['pass', 'redo'].includes(verdict)) {
      if (!auto) throw new RuleError('Say whether it passes.');
      this.commit('item.changed', by, { id, brief: b.id, result: words });
      this.block(id, 'The check did not say clearly whether the work passes. Read the answer and decide.');
      return;
    }
    if (verdict === 'redo') {
      const target = i.after.findLast((x) => this.items.has(x));
      if (!target) {
        const why = 'The step before this check was removed, so there is nothing to send back.';
        if (!auto) throw new RuleError(why, 409);
        this.commit('item.changed', by, { id, brief: b.id, result: words });
        this.block(id, why);
        return;
      }
      const rounds = (i.rounds ?? 0) + 1;
      if (rounds >= MAX_ROUNDS && auto) {
        this.commit('item.changed', by, { id, brief: b.id, result: words, rounds });
        this.block(id, `Sent back ${rounds} times without agreement. Decide yourself, or change the instructions.`);
        return;
      }
      this.commit('item.changed', by, { id: target, brief: b.id, status: 'todo', feedback: words || 'Please improve this.', redo: true });
      for (const d of this.dependants(target)) if (d !== id && ['done', 'blocked'].includes(this.items.get(d).status)) this.commit('item.changed', by, { id: d, brief: b.id, status: 'todo' });
      this.commit('item.changed', by, { id, brief: b.id, status: 'todo', result: words, rounds });
    } else {
      this.commit('item.changed', by, { id, brief: b.id, status: 'done', result: words, finished: this.now(), doneBy: by, feedback: null, problem: null });
      this.commit('stage.done', by, { id: this.nextId('s'), brief: b.id, item: id, title: i.text, note: words, outputs: files });
    }
    this.advance(b.id);
  }

  retryStep(member, { id, owner }) {
    const i = this.find(this.items, id, 'step');
    if (i.status === 'done') throw new RuleError('This step is already done.', 409);
    if ([...this.jobs.values()].some((j) => j.item === id && ['asked', 'running'].includes(j.status))) throw new RuleError('This step has already been given out. Stop it first.', 409);
    const next = owner === undefined ? i.owner : this.assignee(owner, member);
    this.usable(next, member);
    this.commit('item.changed', member, { id, brief: this.brief(i.brief).id, status: 'todo', problem: null, rounds: 0, asker: member, owner: next });
    const b = this.briefs.get(i.brief);
    if (b.flow === 'paused') this.runFlow(member, { id: b.id, on: true }); else this.advance(i.brief);
  }

  saveTemplate(member, { name, brief }) {
    const steps = this.steps(this.find(this.briefs, brief, 'task').id);
    if (!steps.length) throw new RuleError('Add at least one step first.');
    const order = steps.map((s) => s.id);
    // Agents are kept by kind, so whoever uses the workflow gets their own.
    const id = this.nextId('t');
    this.commit('template.saved', member, { id, name: text(name, 'name', { max: 60 }), steps: steps.map((s) => ({ text: s.text, how: s.how ?? '', kind: s.kind ?? 'work', who: String(s.owner ?? '').includes('/') ? partsOf(s.owner).tool : null, after: (s.after ?? []).map((a) => order.indexOf(a) + 1).filter(Boolean) })) });
    return { id };
  }
  removeTemplate(member, { id }) { this.find(this.templates, id, 'workflow'); this.commit('template.removed', member, { id }); }

  // ---- giving a task to someone else ---------------------------------------

  handOver(member, { brief, to, note }) {
    const b = this.brief(this.find(this.briefs, brief, 'task').id);
    if (![b.lead, b.by, this.owner].includes(member)) throw new RuleError(`Only ${this.nameOf(b.lead)}, who leads this task, can hand it over.`, 403);
    const next = this.person(to);
    if (next === b.lead) throw new RuleError(`${this.nameOf(next)} already leads this task.`, 409);
    const open = [...this.handovers.values()].find((h) => h.brief === b.id && h.status === 'open');
    if (open) throw new RuleError(`${this.nameOf(open.to)} has not answered the last handover yet.`, 409);
    const id = this.nextId('h');
    this.commit('handover.made', member, { id, brief: b.id, from: b.lead, to: next, note: text(note, 'note', { max: 2000, required: false }) });
    return { id };
  }
  answerHandover(member, { id, verdict, note }) {
    const h = this.find(this.handovers, id, 'handover');
    if (h.status !== 'open') throw new RuleError('This was already answered.', 409);
    if (h.to !== member) throw new RuleError(`Only ${this.nameOf(h.to)} can answer this.`, 403);
    if (!['accepted', 'declined'].includes(verdict)) throw new RuleError('verdict must be "accepted" or "declined".');
    const words = text(note, 'note', { max: 500, required: verdict === 'declined' });
    this.commit('handover.answered', member, { id, brief: h.brief, verdict, note: words });
    if (verdict === 'accepted' && this.briefs.get(h.brief).flow) this.commit('brief.phase', member, { id: h.brief, starter: member });
    if (verdict === 'declined') this.comment(member, { brief: h.brief, text: `@${this.nameOf(h.from)} ${words}` });
  }

  /** A stage result: something worth showing before the whole task is finished. */
  stage(by, { brief, title, note, outputs }) {
    const b = this.brief(brief);
    const id = this.nextId('s');
    this.commit('stage.done', by, { id, brief: b.id, title: text(title, 'title', { max: 200 }), note: text(note, 'note', { max: 8000, required: false }), outputs: list(outputs, 'outputs', 60).filter((o) => this.outputs.get(o)?.brief === b.id) });
    if (['open', 'assigned'].includes(b.status) && b.flow !== 'running') this.commit('brief.phase', by, { id: b.id, status: 'stage' });
    return { id };
  }
  resume(member, { id }) {
    const b = this.brief(this.find(this.briefs, id, 'task').id);
    if (['stage', 'review'].includes(b.status)) this.commit('brief.phase', member, { id, status: 'open' });
  }

  // ---- files and the record of what agents did -----------------------------

  addOutput(by, { brief, name, size, hash, kind, run }) {
    const b = this.brief(brief, { writable: false });
    const label = fileName(name);
    const same = [...this.outputs.values()].filter((o) => o.brief === b.id && o.name === label && o.kind === (kind === 'material' ? 'material' : 'result'));
    const latest = same.at(-1);
    if (latest?.hash === hash) return { id: latest.id, version: latest.version };
    const id = this.nextId('o');
    this.commit('output.added', by, { id, brief: b.id, name: label, size: Number(size) || 0, hash, kind: kind === 'material' ? 'material' : 'result', run: this.runs.has(run) ? run : null, version: (latest?.version ?? 0) + 1, replaces: latest?.id ?? null });
    return { id, version: this.outputs.get(id).version };
  }

  startRun(agent, { brief, job, asked, model }) {
    const b = this.brief(brief, { writable: false });
    const j = job && this.jobs.get(job);
    const id = this.nextId('w');
    this.commit('run.started', agent, { id, brief: b.id, job: j?.id ?? null, item: j?.item ?? null, for: j ? (this.isHuman(j.by) || this.agents.has(j.by) ? j.by : j.to) : this.agents.get(agent).owner, asked: String(asked ?? '').slice(0, 600), product: this.agents.get(agent).client, model: String(model ?? '').slice(0, 80) });
    if (b.status === 'stage') this.commit('brief.phase', 'system', { id: b.id, status: 'open' });
    return { id };
  }
  runSteps(steps) { return list(steps, 'steps', 400).slice(-120).map((s) => ({ title: String(s?.title ?? '').slice(0, 200), kind: String(s?.kind ?? 'other').slice(0, 12), status: ['working', 'done', 'failed', 'declined'].includes(s?.status) ? s.status : 'done' })); }
  myRun(agent, id) {
    const r = this.find(this.runs, id, 'run');
    if (r.by !== agent) throw new RuleError('This is not your run.', 403);
    return r;
  }
  /** What an agent is doing this moment. Only the finished record is written to disk. */
  progress(agent, { id, steps, model }) {
    const r = this.myRun(agent, id);
    if (r.status !== 'running') return;
    this.pulse.set(id, this.now());
    r.steps = this.runSteps(steps);
    if (model) r.model = String(model).slice(0, 80);
    this.emit('presence');
  }
  endRun(agent, { id, status, steps, reply, model, seconds, outputs }) {
    if (this.myRun(agent, id).status !== 'running') return;
    this.commit('run.ended', agent, { id, status: ['done', 'failed', 'stopped'].includes(status) ? status : 'done', steps: this.runSteps(steps), reply: String(reply ?? '').slice(0, 1200), ...(model && { model: String(model).slice(0, 80) }), seconds: Math.max(0, Math.round(Number(seconds) || 0)), outputs: list(outputs, 'outputs', 60).filter((o) => this.outputs.has(o)) });
  }
  /** A computer that went away cannot say so. Its app reports every minute while an agent works. */
  lost(r) { return r.status === 'running' && this.now() - Math.max(r.at, this.pulse.get(r.id) ?? 0) > LOST_AFTER_MS; }
  /** The task an agent is busy with, so it need not name it every time. */
  busyWith(agent) { const on = new Set([...this.runs.values()].filter((r) => r.by === agent && r.status === 'running' && !this.lost(r)).map((r) => r.brief)); return on.size === 1 ? [...on][0] : undefined; }
  fullRun(id) { return this.find(this.runs, id, 'run'); }

  /** Everything the next person or agent needs, in the order it is useful. Files travel separately. */
  context(brief, item = null) {
    const b = this.find(this.briefs, brief, 'task');
    const here = (map) => [...map.values()].filter((x) => x.brief === b.id);
    const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s);
    const outputs = here(this.outputs).filter((o) => !o.replacedBy);
    const lines = [`# ${b.title}`, `Goal: ${b.goal}`];
    if (b.done_when) lines.push(`Done when: ${b.done_when}`);
    if (b.constraints) lines.push(`Limits: ${b.constraints}`);
    if (b.due) lines.push(`Due: ${b.due}`);
    const part = (title, rows) => { if (rows.length) lines.push('', `## ${title}`, ...rows.map((r) => `- ${r}`)); };
    const stuck = [...here(this.questions).filter((q) => q.status === 'open').map((q) => `Open question from ${this.nameOf(q.by)}: ${q.text}`), ...here(this.gates).filter((g) => g.status === 'open').map((g) => `Waiting for approval: ${g.action}`)];
    const last = here(this.handovers).findLast((h) => h.note);
    if (last) stuck.unshift(`${this.nameOf(last.from)} wrote when handing over: ${last.note}`);
    part('Where it stands', stuck);
    const known = this.pages.size ? this.search(`${b.title} ${b.goal} ${this.items.get(item)?.text ?? ''}`, 5) : [];
    part('In the team’s knowledge base (use knowledge_read for the whole page)', known.map((p) => `${p.title} (${p.id})${p.checked ? '' : ', not confirmed by a person'}: ${cut(p.excerpt, 160)}`));
    part('Decided', here(this.decisions).filter((d) => d.status !== 'replaced').map((d) => `${d.topic.replaceAll('-', ' ')}: ${d.choice} (${cut(d.why, 200)})`));
    const names = (i) => (i.after ?? []).map((id) => this.items.get(id)?.text).filter(Boolean);
    part('Steps', this.steps(b.id).map((i) => `[${{ done: 'done', doing: 'in progress', blocked: 'stuck', todo: 'not started' }[i.status]}] ${i.text}${i.owner ? `, ${this.nameOf(i.owner)}` : ''}${names(i).length && i.status !== 'done' ? `, after: ${names(i).join('; ')}` : ''}${i.status === 'done' && i.result ? `\n  Result: ${cut(i.result, 700)}` : ''}${i.problem ? `\n  Stuck: ${i.problem}` : ''}`));
    part('Stage results', here(this.stages).filter((s) => !s.item).map((s) => `${s.title}, by ${this.nameOf(s.by)}${s.note ? `: ${cut(s.note, 500)}` : ''}`));
    part('Files in the folder', outputs.map((o) => `${o.kind === 'material' ? 'Materials/' : ''}${o.name}${o.version > 1 ? ` (version ${o.version})` : ''}`));
    part('Answers from people', here(this.questions).filter((q) => q.status === 'answered' && this.isHuman(q.answeredBy)).slice(-8).map((q) => `${q.text} → ${cut(q.answer, 300)}`));
    if (!item) part('Last messages', here(this.comments).slice(-8).map((n) => `${this.nameOf(n.by)}: ${cut(n.text.replace(/\s+/g, ' '), 400)}`));
    return { text: lines.join('\n'), outputs: outputs.map(({ id, name, kind, hash, size, by, version }) => ({ id, name, kind, hash, size, by, version })) };
  }

  /** The parts of the team's view that belong to this file. */
  workView() {
    const all = (map) => [...map.values()];
    return {
      workers: this.workers(), handovers: all(this.handovers), stages: all(this.stages).slice(-200), templates: all(this.templates),
      outputs: all(this.outputs).slice(-600),
      jobs: all(this.jobs).slice(-120).map((j) => ({ ...j, text: j.text.slice(0, 600), reply: j.reply?.slice(0, 300), needsOk: j.status === 'asked' && this.needsOk(j) })),
      runs: all(this.runs).slice(-150).map(({ steps, reply, ...r }) => ({ ...r, stepCount: steps.length, ...(this.lost(r) && { status: 'lost' }), live: r.status === 'running' ? steps.slice(-LIVE_STEPS) : undefined })),
    };
  }
};
