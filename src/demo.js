// A scripted story that exercises the real HTTP API. No model is called.
const t = {
  you: 'Lin', maya: 'Maya', jun: 'Jun',
  brief: { title: 'Launch the paid plan', goal: 'Small teams can upgrade from the pricing page and pay by card.', done_when: 'A new customer can pay on staging, gets a receipt, and the pricing page shows the final price.', constraints: 'No new vendors without approval. Do not email existing customers.' },
  kimi1: 'Comparing prices of five similar tools', codex1: 'Building the billing API', claude1: 'Building the upgrade page',
  provider: ['billing provider', 'Stripe Checkout (hosted page)', 'Card details never touch our servers, so the security review stays small.', 'Our own card form: weeks of compliance work.'],
  price: ['price', '$12 per person per month', 'Four of the five tools compared charge $10 to $15 per person.', 'Flat team price: loses money on teams above eight people.'],
  trial1: ['trial length', '14 days, no card needed', 'The research shows teams need about a week just to invite everyone.'],
  trial2: ['trial length', '7 days, card required', 'It is the shortest default and limits free usage.'],
  concede: 'Teams need a week just to get set up, so 7 days would end the trial before they try it. I had no data for mine.',
  ask: 'Which address should the page send people to after they pay?', askTopic: 'billing provider', askCtx: 'I have /welcome ready but can change it.',
  ans: 'Send them to /welcome?session={id}. The API checks the session before it unlocks the plan.',
  human: 'Should yearly billing be part of this launch?', humanCtx: 'The brief only mentions paying by card. Three of the five tools offer a yearly discount.',
  gate: 'Deploy billing API v0.4 to production, with payments switched off', because: 'All 14 billing tests pass on staging and Claude needs the live address.',
  held: 'Deployment declined. Holding on staging and waiting for direction', live: 'Billing API is live. Watching for errors',
  deliver: 'The upgrade page is on staging: price, 14-day trial, Stripe Checkout and the welcome screen.',
  ev: [['Paid with a Stripe test card on staging', 'Plan unlocked in 4 seconds, receipt received'], ['Opened the page on a phone-sized screen', 'No overflow, button reachable'], ['Used a declined test card', 'Clear message, no plan unlocked']],
  items: [['Compare prices of similar tools', 'kimi'], ['Billing API', 'codex'], ['Upgrade page', 'claude'], ['Write the pricing copy', 'maya', [1]]],
  others: [{ title: 'Answer the first support questions', goal: 'New customers find answers to the ten most common questions.', lead: 'jun', note: 'Maya has the list of questions.' }, { title: 'Understand why trials end early', goal: 'Three reasons with evidence, and what we change first.', lead: 'maya' }],
  work: {
    kimi: ['kimi-k3', 'Compare the prices of five similar tools', [['web', 'Search the web for “team AI tools pricing”'], ['read', 'Read Materials/Competitors.csv'], ['edit', 'Write Price comparison.md']], 'Price comparison.md', '# Price comparison\n\nFour of five tools charge $10 to $15 per person and month.\n'],
    codex: ['gpt-5.5-codex', 'Build the billing API', [['read', 'Read api/routes.ts'], ['edit', 'Change api/billing.ts'], ['run', 'Run the billing tests']], 'Billing API notes.md', '# Billing API\n\nAll 14 tests pass on staging.\n'],
    claude: ['claude-opus-5-6', 'Build the upgrade page', [['read', 'Read Price comparison.md'], ['edit', 'Write web/upgrade.html'], ['run', 'Open the page on a phone-sized screen']], 'Upgrade page.html', '<h1>Upgrade</h1>\n'],
  },
  mayaStatus: 'Pricing copy, then support questions', junStatus: 'Reviewing the upgrade page',
  talk1: 'I will write the pricing copy today. @Claude please leave the headline to me.', talk2: 'Will do. I left a placeholder where the headline goes.', talk3: '@Lin the copy is ready whenever you want to look.',
  risks: 'Not tested with real cards. Yearly billing is not included.',
};

export function runDemo(store, url, { pace = 2600 } = {}) {
  const you = store.addMember(t.you), maya = store.addMember(t.maya), jun = store.addMember(t.jun);
  const kimi = store.addAgent(you.id, { name: 'Kimi', client: 'Kimi CLI' });
  const codex = store.addAgent(maya.id, { name: 'Codex', client: 'Codex' });
  const claude = store.addAgent(jun.id, { name: 'Claude', client: 'Claude Code' });
  store.nameTeam(you.id, { name: 'Harbor' });
  const tool = (id, name, product, share = 'ask') => ({ id, name, product, ready: true, share });
  store.setTools(you.id, { tools: [tool('kimi', 'Kimi', 'Kimi CLI'), tool('claude', 'Claude', 'Claude Code')] });
  store.setTools(maya.id, { tools: [tool('codex', 'Codex', 'Codex', 'team')] });
  store.setTools(jun.id, { tools: [tool('claude', 'Claude', 'Claude Code')] });
  store.createBrief(you.id, { ...t.brief, agents: [kimi.id, codex.id, claude.id] });
  const ids = { kimi: kimi.id, codex: codex.id, claude: claude.id, maya: maya.id, you: you.id };
  store.plan(you.id, { brief: 'b1', steps: t.items.map(([title, who, after]) => ({ title, who: ids[who], after })) });
  store.runFlow(you.id, { id: 'b1', on: true });
  for (const { note, ...task } of t.others) store.createBrief(you.id, { ...task, lead: ids[task.lead] ?? jun.id, note });
  store.answerHandover(maya.id, { id: 'h2', verdict: 'accepted' });
  store.stage(maya.id, { brief: 'b3', title: 'Ten interviews summarised', note: 'Setup time comes up in eight of ten.' });
  for (const [m, status] of [[maya, t.mayaStatus], [jun, t.junStatus]]) { store.arrive(m.id); store.setStatus(m.id, { text: status }); }

  const pause = (n = 1) => new Promise((r) => setTimeout(r, pace * n));
  const as = (agent) => async (action, body) => {
    const res = await fetch(`${url}/api/agent/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ brief: 'b1', ...body }) });
    const out = await res.json();
    if (!res.ok) throw new Error(`${action}: ${out.error}`);
    return out;
  };
  const [k, x, c] = [as(kimi), as(codex), as(claude)];
  const decision = ([topic, choice, why, rejected]) => ({ topic, choice, why, rejected });
  const at = Date.now();
  /** Records what an agent did, as the app does for real ones. */
  const work = (agent, call, name) => {
    const [model, asked, steps, file, content] = t.work[name];
    const list = (n) => steps.slice(0, n).map(([kind, title], i) => ({ kind, title, status: i === n - 1 && n < 9 ? 'working' : 'done' }));
    let run;
    return {
      begin: async () => { run = (await call('run-start', { brief: 'b1', asked, model })).id; await call('run-progress', { id: run, steps: list(1) }); },
      go: () => call('run-progress', { id: run, steps: list(2) }),
      end: async () => {
        const res = await fetch(`${url}/api/file?${new URLSearchParams({ brief: 'b1', name: file, run })}`, { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` }, body: content });
        await call('run-end', { id: run, status: 'done', steps: list(9), reply: `${file} is ready.`, seconds: (Date.now() - at) / 1000 + 40, outputs: [(await res.json()).id] });
      },
    };
  };
  const [kw, xw, cw] = [work(kimi, k, 'kimi'), work(codex, x, 'codex'), work(claude, c, 'claude')];

  async function story() {
    const done = (id) => ({ id, status: 'done' });
    store.setPresence(maya.id, { viewing: 'b1' });
    store.changeItem(maya.id, { id: 'i4', status: 'doing' });
    await k('checkin', { doing: t.kimi1, scope: ['research/pricing'] }); await k('item', { id: 'i1', status: 'doing' }); await kw.begin(); await pause(0.4);
    await x('checkin', { doing: t.codex1, scope: ['api/billing'] }); await x('item', { id: 'i2', status: 'doing' }); await xw.begin(); await pause(0.4);
    await c('checkin', { doing: t.claude1, scope: ['web/upgrade'] }); await c('item', { id: 'i3', status: 'doing' }); await cw.begin(); await kw.go(); await pause();
    store.comment(maya.id, { brief: 'b1', text: t.talk1 }); await pause();
    await x('decide', decision(t.provider)); await pause();
    await k('decide', decision(t.price)); await kw.end(); await k('item', done('i1')); await xw.go(); await c('comment', { text: t.talk2 }); await pause();
    await c('decide', decision(t.trial1)); await pause();
    const { conflict } = await x('decide', decision(t.trial2)); await pause(1.6);
    await x('concede', { conflict, why: t.concede }); await pause();
    const q = await c('ask', { question: t.ask, topic: t.askTopic, context: t.askCtx }); await pause(1.4);
    await x('answer', { question: q.id, answer: t.ans, sure: true }); await pause();
    store.changeItem(maya.id, done('i4')); store.comment(maya.id, { brief: 'b1', text: t.talk3 }); store.setPresence(jun.id, { state: 'away' });
    await k('ask', { question: t.human, to: 'human', context: t.humanCtx }); await pause();
    await xw.end(); await x('item', done('i2'));
    const gate = await x('gate', { kind: 'deploy', action: t.gate, because: t.because, reversible: true }); await pause();
    await cw.end(); await c('item', done('i3'));
    await c('deliver', { summary: t.deliver, evidence: t.ev.map(([check, result]) => ({ check, result })), risks: t.risks });
    let verdict;
    do { verdict = await x('wait', { id: gate.id, seconds: 45 }); } while (verdict.status === 'open');
    if (store.briefs.get('b1').status !== 'done') await x('checkin', { doing: verdict.status === 'approved' ? t.live : t.held, scope: ['api/billing'] });
  }
  return { token: you.token, done: story() };
}
