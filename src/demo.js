// A scripted story that exercises the real HTTP API. No model is called.
const EN = {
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
  risks: 'Not tested with real cards. Yearly billing is not included.', team: 'Harbor', stage: ['Ten interviews summarised', 'Setup time comes up in eight of ten.'], ready: (file) => `${file} is ready.`,
};

const ZH = {
  you: '林然', maya: '马雅', jun: '李俊',
  brief: { title: '上线付费版', goal: '小团队可以在价格页升级，并用银行卡付款。', done_when: '新客户能在测试环境完成付款并收到收据，价格页显示最终价格。', constraints: '未经批准不引入新供应商，不给现有客户发邮件。' },
  kimi1: '正在对比五款同类工具的价格', codex1: '正在开发计费接口', claude1: '正在制作升级页面',
  provider: ['支付服务商', 'Stripe 托管收银台', '卡号不会经过我们的服务器，安全审查更简单。', '自己做收银表单：合规工作要好几周。'],
  price: ['价格', '每人每月 12 美元', '对比的五款工具里有四款每人收 10 到 15 美元。', '按团队统一收费：超过八个人就亏钱。'],
  trial1: ['试用期多长', '14 天，不需要绑卡', '调研显示，团队光是把人邀请齐就要一周左右。'],
  trial2: ['试用期多长', '7 天，需要绑卡', '这是最短的常见做法，能减少免费使用。'],
  concede: '团队光准备就要一周，7 天的话还没用上就到期了。我的方案没有数据支持。',
  ask: '付款之后，页面应该跳到哪个地址？', askTopic: '支付服务商', askCtx: '我准备好了 /welcome，也可以改。',
  ans: '跳到 /welcome?session={id}。接口会先核对会话，再开通套餐。',
  human: '这次上线要包含按年付费吗？', humanCtx: '任务里只提到刷卡付款。五款工具里有三款提供年付折扣。',
  gate: '把计费接口 v0.4 发布到正式环境，付款功能先关闭', because: '测试环境的 14 项计费测试全部通过，Claude 需要正式地址。',
  held: '发布被拒绝，先留在测试环境，等待指示', live: '计费接口已上线，正在观察有没有报错',
  deliver: '升级页面已在测试环境：价格、14 天试用、Stripe 收银台和欢迎页都好了。',
  ev: [['在测试环境用 Stripe 测试卡付款', '4 秒内开通套餐，收到收据'], ['用手机大小的屏幕打开页面', '没有溢出，按钮点得到'], ['使用会被拒绝的测试卡', '提示清楚，没有开通套餐']],
  items: [['对比同类工具的价格', 'kimi'], ['计费接口', 'codex'], ['升级页面', 'claude'], ['写价格页文案', 'maya', [1]]],
  others: [{ title: '回答第一批客服问题', goal: '新客户能找到十个最常见问题的答案。', lead: 'jun', note: '问题清单在马雅那里。' }, { title: '弄清试用为什么提前结束', goal: '找出三个有依据的原因，以及先改什么。', lead: 'maya' }],
  work: {
    kimi: ['kimi-k3', '对比五款同类工具的价格', [['web', 'Search the web for “团队 AI 工具 价格”'], ['read', 'Read 资料/竞品.csv'], ['edit', 'Write 价格对比.md']], '价格对比.md', '# 价格对比\n\n五款工具里有四款每人每月收 10 到 15 美元。\n'],
    codex: ['gpt-5.5-codex', '开发计费接口', [['read', 'Read api/routes.ts'], ['edit', 'Change api/billing.ts'], ['run', '运行计费测试']], '计费接口说明.md', '# 计费接口\n\n14 项测试在测试环境全部通过。\n'],
    claude: ['claude-opus-5-6', '制作升级页面', [['read', 'Read 价格对比.md'], ['edit', 'Write web/upgrade.html'], ['run', '用手机大小的屏幕打开页面']], '升级页面.html', '<h1>升级</h1>\n'],
  },
  mayaStatus: '写价格页文案，然后处理客服问题', junStatus: '正在审阅升级页面',
  talk1: '价格页文案我今天写。@Claude 标题请留给我。', talk2: '好的，标题的位置我先空着。', talk3: '@林然 文案写好了，有空可以看看。',
  risks: '没有用真实银行卡测试，不包含按年付费。', team: '远港科技', stage: ['已整理十场访谈', '十场里有八场提到准备时间太长。'], ready: (file) => `${file} 已完成。`,
};

export function runDemo(store, url, { pace = 2600, language = 'en' } = {}) {
  const t = language === 'zh' ? ZH : EN;
  const you = store.addMember(t.you), maya = store.addMember(t.maya), jun = store.addMember(t.jun);
  const kimi = store.addAgent(you.id, { name: 'Kimi', client: 'Kimi CLI' });
  const codex = store.addAgent(maya.id, { name: 'Codex', client: 'Codex' });
  const claude = store.addAgent(jun.id, { name: 'Claude', client: 'Claude Code' });
  store.nameTeam(you.id, { name: t.team });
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
  store.stage(maya.id, { brief: 'b3', title: t.stage[0], note: t.stage[1] });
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
        await call('run-end', { id: run, status: 'done', steps: list(9), reply: t.ready(file), seconds: (Date.now() - at) / 1000 + 40, outputs: [(await res.json()).id] });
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
