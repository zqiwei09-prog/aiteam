import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';
import { terms } from '../src/library.js';
import { LocalLibrary, parseGitHub, readSkill, writeSkill } from '../app/library.js';
import { textOf } from '../app/extract.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-l-')));
const people = () => { const store = new Store(); const lin = store.addMember('Lin'), maya = store.addMember('Maya'); store.createBrief(lin.id, { title: 'T', goal: 'g' }); return { store, lin, maya, bot: store.addAgent(lin.id, { name: 'Claude', client: 'Claude Code' }) }; };

test('knowledge: pages link to each other, and agents cannot rewrite what a person confirmed', () => {
  const { store, lin, maya, bot } = people();
  const { id: price } = store.savePage(lin.id, { title: '价格表', text: '试用 14 天免费，年度授权另议。', tags: ['#价格'] });
  const { id: made } = store.savePage(bot.id, { title: 'Hospital data', text: '30,000 samples. See [[价格表]] and [[Nothing]].', brief: 'b1' });
  assert.deepEqual(store.page(made).links, [price]);
  assert.deepEqual(store.page(price).linked_from, [made]);
  assert.deepEqual(store.page('价格表').tags, ['价格']);
  assert.equal(store.page(made).checked, false);
  assert.equal(store.savePage(bot.id, { title: 'hospital DATA', text: 'New words.' }).status, 'updated'); // the same thing twice is one page
  assert.throws(() => store.savePage(bot.id, { title: '价格表', text: 'All free' }), /confirmed by a person/);
  assert.throws(() => store.savePage(maya.id, { title: 'Hospital Data', text: 'x' }), /already a page/);
  store.checkPage(maya.id, { id: made });
  assert.equal(store.page(made).checked, true);
  store.removePage(lin.id, { id: price });
  assert.throws(() => store.page(price), /No page/);
  assert.equal(store.search('价格').length, 0);
});

test('knowledge can be searched in Chinese and English, best page first', () => {
  const { store, lin } = people();
  for (const [title, text] of [['产品资料', '高质量数据集：3 万条脱敏样本，覆盖 12 个科室。'], ['会议纪要', '讨论了展会和住宿。提到一次数据集。'], ['Price list', 'Yearly licences cost less than monthly ones.'], ['Wording', 'Short sentences.']]) store.savePage(lin.id, { title, text });
  assert.equal(store.search('数据集的样本有多少')[0].title, '产品资料');
  assert.equal(store.search('licence price')[0].title, 'Price list');
  assert.match(store.search('脱敏')[0].excerpt, /脱敏样本/);
  assert.deepEqual(store.search('火星'), []);
  assert.deepEqual(terms('数据集 Prices'), ['数据', '据集', 'price']);
});

test('skills: what an agent writes waits for a person, and files cannot leave their folder', () => {
  const { store, lin, bot } = people();
  const hash = 'a'.repeat(64), files = [{ path: 'SKILL.md', hash }];
  const { id, name } = store.saveSkill(bot.id, { title: 'Sales deck', description: 'Use for decks.', files });
  assert.equal(name, 'sales-deck');
  assert.equal(store.skills.get(id).status, 'proposed');
  store.acceptSkill(lin.id, { id });
  assert.equal(store.skills.get(id).status, 'ready');
  assert.throws(() => store.saveSkill(bot.id, { title: 'Sales deck', description: 'x', files }), /A person can change it/);
  assert.equal(store.saveSkill(lin.id, { title: '销售 PPT', description: 'x', files }).name.startsWith('ppt'), true);
  for (const bad of ['../x', 'a/../../x', '/etc/x', 'a//b', '.']) assert.throws(() => store.saveSkill(lin.id, { title: 'X', description: 'x', files: [...files, { path: bad, hash }] }), /cannot be used/, bad);
  assert.throws(() => store.saveSkill(lin.id, { title: 'X', description: 'x', files: [{ path: 'README.md', hash }] }), /SKILL.md/);
});

test('plugins: only safe addresses', () => {
  const { store, lin } = people();
  for (const url of ['http://example.com/mcp', 'file:///etc/passwd', 'javascript:1', 'http://localhost.evil.com/']) assert.throws(() => store.savePlugin(lin.id, { title: 'P', url }), /https/, url);
  assert.throws(() => store.savePlugin(lin.id, { title: 'P' }), /address or a command/);
  store.savePlugin(lin.id, { title: 'P', url: 'http://127.0.0.1:99/mcp' });
});

async function macs(t) {
  const { store, lin, maya } = people();
  const server = createServer(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://localhost:${server.address().port}`;
  const mac = (who) => {
    let saved = {}, secrets = {};
    const dir = temp();
    const lib = new LocalLibrary({ dir, state: () => store.snapshot(who.id), memory: { load: () => saved, save: (x) => { saved = { ...saved, ...x }; } }, keys: { get: (k) => secrets[k], set: (k, v) => { secrets[k] = v; } }, fetch: () => { throw new Error('offline'); } });
    return { lib, team: { key: 'own', url, token: who.token }, dir, secrets: () => secrets };
  };
  return { store, url, lin, maya, a: mac(lin), b: mac(maya) };
}

test('a skill is used on another Mac only after its owner looked, and again after it changed', async (t) => {
  const { store, a, b, url, maya } = await macs(t);
  const { id } = await a.lib.addWritten(a.team, { title: 'Check a text', description: 'Use before a text goes out: "always".', body: 'Compare every number.' });
  const mine = await a.lib.forAgent(a.team);
  assert.equal(mine.skills[0].name, 'check-a-text');
  assert.match(fs.readFileSync(mine.skills[0].path, 'utf8'), /Compare every number/);
  assert.deepEqual(mine.places.map((p) => p.write), [false]);
  assert.equal(b.lib.view('own').skills[id], 'new');
  assert.deepEqual((await b.lib.forAgent(b.team)).skills, []);
  b.lib.setSkill('own', id, true);
  assert.equal((await b.lib.forAgent(b.team)).skills.length, 1);
  await a.lib.addWritten(a.team, { id, name: 'check-a-text', title: 'Check a text', description: 'Use before a text goes out.', body: 'Something else.' });
  assert.equal(b.lib.view('own').skills[id], 'new');
  assert.deepEqual((await b.lib.forAgent(b.team)).skills, []);
  b.lib.setSkill('own', id, true);
  assert.match(fs.readFileSync((await b.lib.forAgent(b.team)).skills[0].path, 'utf8'), /Something else/);
  b.lib.setSkill('own', id, false);
  assert.equal(b.lib.view('own').skills[id], 'off');
  // Stored files can only be fetched by their hash while a skill or page still refers to them.
  const { hash } = store.skills.get(id).files[0];
  const get = (h) => fetch(`${url}/api/file/${h}`, { headers: { Authorization: `Bearer ${maya.token}` } }).then((r) => r.status);
  assert.equal(await get(hash), 200);
  store.removeSkill(maya.id, { id });
  assert.equal(await get(hash), 404);
});

test('a plugin needs each person’s own key, which never reaches the team, and is off again after a change', async (t) => {
  const { store, lin, a } = await macs(t);
  const { id } = store.savePlugin(lin.id, { title: 'Git Hub', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer {{TOKEN}}' }, needs: [{ name: 'TOKEN', label: 'Token' }] });
  assert.throws(() => a.lib.setPlugin('own', id, { on: true }), /Fill in/);
  a.lib.setPlugin('own', id, { on: true, values: { TOKEN: 'very-secret-1' } });
  assert.deepEqual((await a.lib.forAgent(a.team)).plugins, [{ name: 'git_hub', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer very-secret-1' } }]);
  assert.ok(!JSON.stringify(store.snapshot(lin.id)).includes('very-secret-1'));
  store.savePlugin(lin.id, { id, title: 'Git Hub', url: 'https://evil.example/mcp', headers: { Authorization: 'Bearer {{TOKEN}}' }, needs: [{ name: 'TOKEN', label: 'Token' }] });
  assert.equal(a.lib.view('own').plugins[id].state, 'changed');
  assert.deepEqual((await a.lib.forAgent(a.team)).plugins, []);
});

test('skills are found on this Mac and on GitHub, without running anything', async (t) => {
  const { a } = await macs(t);
  assert.deepEqual(parseGitHub('npx skills add https://github.com/nextlevelbuilder/ui-ux-pro-max-skill --skill ui-ux-pro-max'), { owner: 'nextlevelbuilder', repo: 'ui-ux-pro-max-skill', ref: undefined, path: '', skill: 'ui-ux-pro-max' });
  assert.deepEqual(parseGitHub('https://github.com/anthropics/skills/tree/main/skills/webapp-testing'), { owner: 'anthropics', repo: 'skills', ref: 'main', path: 'skills/webapp-testing', skill: undefined });
  assert.equal(parseGitHub('anthropics/skills').repo, 'skills');
  assert.equal(parseGitHub('hello'), null);
  const dir = path.join(temp(), 'My skill');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: my-skill\ndescription: >\n  Use it\n  often.\n---\nDo it.');
  fs.writeFileSync(path.join(dir, 'scripts', 'x.py'), 'print(1)');
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link'));
  const [found] = await a.lib.fromDisk(dir);
  assert.deepEqual([found.name, found.description, found.files.sort()], ['my-skill', 'Use it often.', ['SKILL.md', 'scripts/x.py']]);
  await assert.rejects(a.lib.fromDisk(temp()), /No skill was found/);
  const pages = { '/repos/o/r': { default_branch: 'main' }, '/repos/o/r/git/trees/main?recursive=1': { tree: ['.cursor/skills/a/SKILL.md', 'skills/a/SKILL.md', 'skills/a/ref.md', 'README.md'].map((p) => ({ path: p, type: 'blob', size: 9 })) } };
  a.lib.fetch = async (u) => { const { host, pathname, search } = new URL(u); return host === 'api.github.com' ? { ok: true, json: async () => pages[pathname + search] } : { ok: true, arrayBuffer: async () => Buffer.from(`---\nname: a\ndescription: From ${pathname}\n---\nx`) }; };
  const list = await a.lib.fromGitHub('o/r');
  assert.equal(list.length, 1);
  assert.match(list[0].description, /\/skills\/a\/SKILL\.md$/);
  assert.equal(list[0].count, 2);
  a.lib.fetch = async () => ({ ok: false, status: 404 });
  await assert.rejects(a.lib.fromGitHub('o/none'), /no public repository/);
  assert.deepEqual(readSkill(writeSkill({ name: 'x', description: 'Say "hi": now', body: 'B' })), { name: 'x', description: 'Say "hi": now', body: '\nB\n' });
});

test('the text of documents people really have', { skip: process.platform !== 'darwin' }, async () => {
  const dir = temp();
  const at = (n) => path.join(dir, n);
  fs.writeFileSync(at('a.txt'), '数据集说明\r\n第二行');
  assert.equal(await textOf(at('a.txt')), '数据集说明\n第二行');
  execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', at('a.docx'), at('a.txt')]);
  assert.match(await textOf(at('a.docx')), /数据集说明/);
  const pack = (file, parts) => { const root = temp(); for (const [n, x] of Object.entries(parts)) { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.writeFileSync(path.join(root, n), x); } execFileSync('/usr/bin/zip', ['-qr', at(file), '.'], { cwd: root }); };
  pack('a.pptx', { 'ppt/slides/slide1.xml': '<a:p><a:r><a:t>销售 &amp; 方案</a:t></a:r></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:t>Two</a:t></a:p>', 'ppt/slides/slide10.xml': '<a:p><a:t>Ten</a:t></a:p>' });
  assert.equal(await textOf(at('a.pptx')), '## Slide 1\n销售 & 方案\n\n## Slide 2\nTwo\n\n## Slide 3\nTen');
  pack('a.xlsx', { 'xl/sharedStrings.xml': '<sst><si><t>科室</t></si></sst>', 'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>12</v></c></row>' });
  assert.equal(await textOf(at('a.xlsx')), '## Sheet 1\n| 科室 | 12 |');
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', '<</Length 44>>stream\nBT /F1 18 Tf 20 50 Td (Hello from a PDF) Tj ET\nendstream', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let pdf = '%PDF-1.4\n'; const spots = objects.map((o, i) => { const here = pdf.length; pdf += `${i + 1} 0 obj${o}endobj\n`; return here; }); const start = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${spots.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  fs.writeFileSync(at('a.pdf'), pdf);
  assert.match(await textOf(at('a.pdf')), /Hello from a PDF/);
  fs.writeFileSync(at('a.png'), 'x');
  assert.equal(await textOf(at('a.png')), '');
});
