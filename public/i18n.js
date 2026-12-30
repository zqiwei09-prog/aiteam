// Shows the interface in another language. English is written directly in the code; other languages are looked up by
// the English sentence. Only text that stands in the code is translated, never what people or agents wrote.
import { ZH, ZH_MESSAGES } from './zh.js';

const TABLES = { zh: ZH }, MESSAGES = { zh: ZH_MESSAGES };
export const LANGUAGES = [['en', 'English'], ['zh', '中文']];
let language = 'en';
let table = null;
let patterns = null;
const missing = new Set(); // sentences without a translation, for the tests

export function setLanguage(next) {
  language = TABLES[next] ? next : 'en';
  table = TABLES[language] ?? null;
  patterns = null;
  known = new WeakMap();
}
export const getLanguage = () => language;
export const missed = () => [...missing];

const lookup = (key) => {
  if (!table || !/\p{L}/u.test(key.replace(/\{\d+\}/g, ''))) return key;
  const hit = table[key];
  if (hit === undefined) missing.add(key);
  return hit ?? key;
};
const fill = (text, values) => text.replace(/\{(\d+)\}/g, (_, n) => values[n] ?? '');

/** t('Save') or t`Waiting for ${name}`. In the second form the key is "Waiting for {0}". */
export function t(text, ...values) {
  if (typeof text === 'string') return fill(lookup(text), values);
  return fill(lookup(text.reduce((all, part, n) => all + (n ? `{${n - 1}}` : '') + part, '')), values);
}

/** Messages that come from the team's server, the Mac app or an agent's program, which speak English. */
export function tError(message) {
  if (!table || !message) return message;
  const own = MESSAGES[language];
  if (own[message] ?? table[message]) return own[message] ?? table[message];
  patterns ??= Object.keys(own).filter((k) => /\{\d+\}/.test(k)).map((k) => { const order = []; return { k, order, test: new RegExp(`^${k.split(/(\{\d+\})/).map((p) => (/^\{\d+\}$/.test(p) ? (order.push(Number(p.slice(1, -1))), '([\\s\\S]+?)') : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`) }; });
  for (const { k, order, test } of patterns) {
    const m = test.exec(message);
    if (m) { const values = []; order.forEach((n, i) => { values[n] = m[i + 1]; }); return fill(own[k], values); }
  }
  return message;
}

// ---- templates -------------------------------------------------------------

const MARK = '\u0001';
const ATTRIBUTES = /(\s(?:title|label|placeholder|aria-label|hint|about|alt)=")([^"]*)(")/g;
let known = new WeakMap(); // template → its translation

/** Calls `each(sentence)` for every piece of text in a template and puts back what it returns. */
function rewrite(source, each) {
  const swap = (text) => {
    const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!middle) return text;
    const values = [];
    const key = middle.replace(/\s+/g, ' ').replace(new RegExp(`${MARK}(\\d+)${MARK}`, 'g'), (_, n) => { values.push(n); return `{${values.length - 1}}`; });
    if (!/\p{L}/u.test(key.replace(/\{\d+\}/g, ''))) return text;
    return before + each(key).replace(/\{(\d+)\}/g, (_, n) => MARK + values[n] + MARK) + after;
  };
  // Tags stay as they are, apart from the attributes people read.
  return source.replace(/<[^>]*>|[^<]+/g, (part) => (part[0] === '<' ? part.replace(ATTRIBUTES, (_, a, text, b) => a + swap(text) + b) : swap(part)));
}
const joined = (strings) => strings.reduce((all, part, n) => all + (n ? `${MARK}${n - 1}${MARK}` : '') + part);

export function sentences(strings) { const out = []; rewrite(joined(strings), (key) => { out.push(key); return key; }); return out; }

/** Wraps a template function so that its text comes out in the chosen language. Values may change places. */
export const localized = (tag) => (strings, ...values) => {
  if (!table) return tag(strings, ...values);
  let made = known.get(strings);
  if (!made) {
    const parts = rewrite(joined(strings), lookup).split(new RegExp(`${MARK}(\\d+)${MARK}`));
    made = { strings: parts.filter((_, n) => n % 2 === 0), order: parts.filter((_, n) => n % 2).map(Number) };
    known.set(strings, made);
  }
  return tag(made.strings, ...made.order.map((n) => values[n]));
};
