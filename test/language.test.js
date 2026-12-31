import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getLanguage, localized, missed, sentences, setLanguage, t, tError } from '../public/i18n.js';
import { ZH, ZH_MESSAGES } from '../public/zh.js';
import { explain } from '../app/drivers.js';
import { NO_ANSWER, NO_WAY } from '../src/net.js';
import { isProse, keyOf, scan } from './words.mjs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const holes = (s) => (s.match(/\{\d+\}/g) ?? []).sort().join();

/** Names, keys on the keyboard, examples of addresses, and words written for agents, which stay in English. */
const SAME = new Set(['Mac', 'Windows', 'Linux', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Arrow', 'Enter', 'Tab', 'J', 'K', 'v{0}', '⌘N', '⌘K', 'primary risky', 'not ready', 'button, a, input, .menu', 'a, input, button', 'GitHub: ', 'API_KEY', 'Bearer {{GITHUB_TOKEN}}',
  'github.com/anthropics/skills', 'https://example.com/mcp', 'npx @playwright/mcp@latest', 'aiteam://join/…', 'Exa', 'Context7', 'DeepWiki', 'Hugging Face', 'GitHub', 'Anthropic', 'Claude Code', 'OpenAI (GPT)', 'Codex', 'Google', 'Gemini CLI', 'Antigravity', 'Grok Build', 'Grok Bot', 'Moonshot AI', 'Kimi CLI', 'DeepSeek', 'DeepSeek Harness', 'Alibaba', 'Qwen Code', 'Z.ai (GLM)', 'MiniMax', 'MiniMax Code', 'ByteDance',
  'I added files to the Materials folder. Please take them into account.']);

/** Every sentence of the interface, with the file it stands in. */
function shown() {
  const out = new Map();
  const put = (key, file) => { if (!SAME.has(key) && !out.has(key)) out.set(key, file); };
  for (const name of fs.readdirSync(new URL('../public/', import.meta.url)).filter((f) => /\.js$/.test(f) && !/^(vendor|xterm|xterm-fit|icons|i18n|zh|markdown)\.js$/.test(f))) {
    const { strings, templates } = scan(read(`public/${name}`));
    for (const { tag, parts } of templates) if (tag === 'html') sentences(parts).forEach((k) => put(k, name)); else if (tag === 't') put(keyOf(parts), name);
    for (const s of strings) if ((s.shown && /[a-z]/.test(s.text)) || (isProse(s.text) && !/(===|!==|case|from|import|\.includes\(|join\()$/.test(s.before) && !s.text.startsWith('Before doing any of this yourself'))) put(s.text, name);
  }
  const { strings, templates } = scan(read('app/main.js'));
  for (const { tag, parts } of templates) if (tag === 'tr') put(keyOf(parts), 'main.js');
  for (const s of strings) if (/\btr\($|role\('[a-zA-Z]+',$/.test(s.before)) put(s.text, 'main.js');
  return out;
}

test('every sentence of the interface exists in Chinese', () => {
  const all = shown();
  assert.ok(all.size > 900, `only ${all.size} sentences found`);
  assert.deepEqual([...all].filter(([k]) => !(k in ZH)).map(([k, file]) => `${file}: ${k}`), []);
});

test('the Chinese table has no leftovers, and fills in the same values', () => {
  const all = shown();
  const single = ['ui', 'views', 'tools'].flatMap((f) => scan(read(`public/${f}.js`)).strings.map((s) => s.text)); // words looked up through a variable
  assert.deepEqual(Object.keys(ZH).filter((k) => !all.has(k) && !single.includes(k)), []);
  for (const [k, v] of Object.entries(ZH)) assert.equal(holes(v), holes(k), k);
  for (const [k, v] of Object.entries(ZH_MESSAGES)) for (const h of v.match(/\{\d+\}/g) ?? []) assert.ok(k.includes(h), k);
});

test('messages people can run into exist in Chinese', () => {
  // The rest of the server's messages answer agents, or programs that send nonsense.
  const forPeople = ['app/library.js', 'app/setup.js', 'app/updater.js', 'app/main.js', 'app/chats.js', 'app/voice.js', 'app/runner.js'];
  const missing = [];
  for (const file of forPeople) {
    const source = read(file);
    const { strings, templates } = scan(source);
    const near = (at) => /(Error\([^;]*|message: [^;]*)$/.test(source.slice(Math.max(0, at - 200), at));
    for (const { parts, at } of templates) if (near(at) && isProse(keyOf(parts)) && !(keyOf(parts) in ZH_MESSAGES) && !(keyOf(parts) in ZH)) missing.push(`${file}: ${keyOf(parts)}`);
    for (const s of strings) if (near(s.at) && isProse(s.text) && !/tr\($/.test(s.before) && !(s.text in ZH_MESSAGES) && !(s.text in ZH)) missing.push(`${file}: ${s.text}`);
  }
  // What goes wrong while joining a team is seen by people who have just installed the app.
  for (const text of [NO_ANSWER, NO_WAY, 'Cannot reach your team right now. Carry on, but do not take any action that needs approval.']) if (!(text in ZH_MESSAGES)) missing.push(`src/net.js: ${text}`);
  assert.deepEqual(missing.filter((x) => !/Unknown choice|A repeating request|Your team$|Could not /.test(x)), []);
});

test('values may change places, and what people wrote is never translated', () => {
  const tag = localized((strings, ...values) => strings.reduce((all, s, i) => all + (i ? values[i - 1] : '') + s));
  try {
    setLanguage('zh');
    assert.equal(getLanguage(), 'zh');
    assert.equal(t`${2} of ${5} steps done`, '共 5 步，已完成 2 步');
    const button = (word) => tag`<button title="Save">${word}</button>`;
    assert.equal(button('Save'), '<button title="保存">Save</button>');
    assert.equal(tError('Only Lin, who leads this task, can hand it over.'), '只有负责人Lin可以移交这个任务。');
    for (const env of [{}, { HTTPS_PROXY: 'http://127.0.0.1:7897' }]) assert.match(tError(explain('ECONNREFUSED', env)), /代理软件/);
    assert.equal(tError('Your account cannot use gpt-6.3-astra, so gpt-6.2-sol answers'), '你的账号还不能使用 gpt-6.3-astra，已改用 gpt-6.2-sol 回答');
    assert.equal(tError('An unknown message'), 'An unknown message');
    assert.deepEqual(missed(), []);
    t('A sentence nobody translated');
    assert.deepEqual(missed(), ['A sentence nobody translated']);
  } finally { setLanguage('en'); }
  assert.equal(t`${2} of ${5} steps done`, '2 of 5 steps done');
});

test('news from the team never empties a field somebody is typing in', () => {
  // Everything is drawn again when news arrive. A plain "value" would put the old text back each time.
  for (const name of fs.readdirSync(new URL('../public/', import.meta.url)).filter((f) => /\.js$/.test(f) && !/^(vendor|xterm|xterm-fit)\.js$/.test(f))) {
    for (const [tag] of read(`public/${name}`).matchAll(/<(?:input|textarea|select)\b(?:[^>$]|\$\{(?:[^{}]|\{[^{}]*\}|`[^`]*`)*\}|=>)*>/g)) {
      if (/\bon(Input|Change|Click)=/.test(tag) || /type="(checkbox|radio)"/.test(tag)) continue;
      assert.doesNotMatch(tag, /\s(value|checked)=\$/, `${name}: ${tag}`);
    }
  }
});

test('the list of shortcuts has its own look, apart from the window around it', () => {
  // A list and the window around it once shared a name, which mixed up their looks.
  const css = read('public/style.css'), dialogs = [...read('public/dialogs.js').matchAll(/^const DIALOGS = \{(.*)\};$/gm)][0][1];
  const names = [...dialogs.matchAll(/(?:^|,)\s*'?([\w-]+)'?:/g)].map((m) => m[1]);
  assert.ok(names.includes('shortcuts') && names.length > 15);
  assert.doesNotMatch(css, /(^|\n)\.shortcuts\b/);
  assert.match(read('public/dialogs.js'), /class="keys-list"/);
  assert.match(css, /\.keys-list \{/);
});
