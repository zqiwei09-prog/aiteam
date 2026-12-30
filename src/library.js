// What a team knows and can do, shared by everyone and by every agent: a knowledge base whose pages link to each
// other, skills (written instructions for a kind of work) and plugins (connections to other services).
import { createHash } from 'node:crypto';
import { RuleError, list, text } from './rules.js';

const PAGE_MAX = 60_000;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH = /^[0-9a-f]{64}$/;

/** The short name the Agent Skills format asks for. Titles without Latin letters get one from their id. */
export const shortName = (title, id) => String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || `skill-${id}`;
/** The same files always give the same version, on every computer. */
export const skillVersion = (files) => createHash('sha256').update(files.map((f) => `${f.path}\n${f.hash}`).sort().join('\n')).digest('hex');
export const pluginVersion = ({ url, command, args, headers, env, needs }) => createHash('sha256').update(JSON.stringify([url ?? '', command ?? '', args ?? [], headers ?? {}, env ?? {}, needs ?? []])).digest('hex');

/** Words for searching. Chinese, Japanese and Korean have no spaces, so single characters and pairs count as words. */
export function terms(s) {
  const out = [];
  for (const [word] of String(s).toLowerCase().normalize('NFKC').matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[\p{L}\p{N}]+/gu)) {
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)) { out.push(word.length > 3 ? word.replace(/ies$/, 'y').replace(/(x|ss|z|ch|sh)es$/, '$1').replace(/([^su])s$/, '$1') : word); continue; }
    const c = [...word];
    c.forEach((x, i) => { if (c.length === 1) out.push(x); if (c[i + 1]) out.push(x + c[i + 1]); });
  }
  return out;
}
const linked = (words) => [...words.matchAll(/\[\[([^\]\n]{1,160})\]\]/g)].map((m) => m[1].trim().toLowerCase());

export const Library = (Base) => class extends Base {
  // ---- knowledge -----------------------------------------------------------

  savePage(by, { id, title, text: words, tags, brief, source, file }) {
    const old = id ? this.find(this.pages, id, 'page') : null;
    const label = text(title ?? old?.title, 'title', { max: 160 });
    const same = [...this.pages.values()].find((p) => p.title.toLowerCase() === label.toLowerCase() && p.id !== id);
    // Agents often write about the same thing twice. That becomes a new version, not a second page.
    if (same && this.isHuman(by)) throw new RuleError(`There is already a page called "${same.title}".`, 409);
    const at = same?.id ?? id ?? this.nextId('e');
    const before = this.pages.get(at);
    if (before && !this.isHuman(by) && before.checked) throw new RuleError(`"${before.title}" was confirmed by a person. Save what is new as another page that links to [[${before.title}]].`, 409);
    if (brief) this.find(this.briefs, brief, 'task');
    if (file && !HASH.test(file.hash ?? '')) throw new RuleError('This file is not stored.');
    this.commit('page.saved', by, {
      id: at, title: before && same ? before.title : label, text: text(words ?? before?.text, 'text', { max: PAGE_MAX, required: !file && !before?.file }),
      tags: [...new Set(list(tags ?? before?.tags, 'tags', 12).map((t) => text(t, 'tag', { max: 40 }).replace(/^#/, '')))],
      brief: brief ?? before?.brief ?? null, source: text(source ?? before?.source, 'source', { max: 500, required: false }),
      file: file ? { hash: file.hash, name: text(file.name, 'name', { max: 240 }), size: Number(file.size) || 0 } : before?.file ?? null, checked: this.isHuman(by),
    });
    return { id: at, status: before ? 'updated' : 'saved' };
  }
  checkPage(member, { id }) { this.find(this.pages, id, 'page'); this.commit('page.checked', member, { id }); }
  removePage(member, { id }) { this.find(this.pages, id, 'page'); this.commit('page.removed', member, { id }); }
  page(id) {
    const p = [...this.pages.values()].find((x) => x.id === id || x.title.toLowerCase() === String(id).toLowerCase());
    if (!p) throw new RuleError(`No page "${id}" in the knowledge base.`, 404);
    return { ...p, links: this.linksOf(p), linked_from: [...this.pages.values()].filter((x) => this.linksOf(x).includes(p.id)).map((x) => x.id) };
  }
  linksOf(p) { const names = new Set(linked(p.text)); return names.size ? [...this.pages.values()].filter((x) => x.id !== p.id && names.has(x.title.toLowerCase())).map((x) => x.id) : []; }

  /** Ranks pages by how well they fit, with BM25. The index is rebuilt when a page changed. */
  search(query, limit = 8) {
    if (this.index?.seq !== this.pagesSeq) {
      const docs = [...this.pages.values()].map((p) => {
        const count = new Map();
        for (const [part, weight] of [[p.title, 4], [p.tags.join(' '), 3], [p.text, 1], [p.file?.name ?? '', 2]]) for (const t of terms(part)) count.set(t, (count.get(t) ?? 0) + weight);
        return { id: p.id, count, size: [...count.values()].reduce((a, b) => a + b, 0) };
      });
      const seen = new Map();
      for (const d of docs) for (const t of d.count.keys()) seen.set(t, (seen.get(t) ?? 0) + 1);
      this.index = { seq: this.pagesSeq, docs, seen, mean: docs.reduce((a, d) => a + d.size, 0) / (docs.length || 1) };
    }
    const { docs, seen, mean } = this.index;
    const wanted = [...new Set(terms(query))];
    return docs.map((d) => {
      let score = 0, hit = 0;
      for (const t of wanted) {
        const n = d.count.get(t);
        if (!n) continue;
        hit += 1;
        score += Math.log(1 + (docs.length - seen.get(t) + 0.5) / (seen.get(t) + 0.5)) * (n * 2.2) / (n + 1.2 * (0.25 + 0.75 * d.size / mean));
      }
      return { id: d.id, score: score * (hit / wanted.length) };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(({ id }) => {
      const p = this.pages.get(id);
      return { id, title: p.title, tags: p.tags, checked: p.checked, excerpt: this.around(p.text, wanted) };
    });
  }
  /** The part of a page where the words appear first. */
  around(words, wanted, size = 260) {
    const flat = words.replace(/\s+/g, ' ');
    const low = flat.toLowerCase();
    const at = Math.max(0, Math.min(...wanted.map((t) => low.indexOf(t)).filter((i) => i >= 0), low.length) - 60);
    const from = at >= low.length - 60 ? 0 : at;
    return `${from ? '…' : ''}${flat.slice(from, from + size)}${flat.length > from + size ? '…' : ''}`;
  }

  // ---- skills --------------------------------------------------------------

  /** Files were sent before; here they become a skill. Saving under an existing name makes a new version of it. */
  saveSkill(by, { title, name, description, files, source, id }) {
    const label = text(title, 'title', { max: 80 });
    const rows = list(files, 'files', 300).map((f) => {
      const parts = String(f?.path ?? '').split('/');
      if (!HASH.test(f?.hash ?? '') || !f.path || parts.some((p) => !p || p === '..' || p === '.') || f.path.length > 240) throw new RuleError('This skill contains a file that cannot be used.');
      return { path: f.path, hash: f.hash, size: Number(f.size) || 0 };
    });
    if (!rows.some((f) => f.path === 'SKILL.md')) throw new RuleError('A skill needs a SKILL.md file.');
    if (name !== undefined && !(NAME.test(name) && name.length <= 64)) throw new RuleError('The short name can have small letters, digits and single hyphens.');
    const next = this.nextId('u');
    const short = name ?? shortName(label, next);
    const old = id ? this.find(this.skills, id, 'skill') : [...this.skills.values()].find((s) => s.name === short);
    if (old && !this.isHuman(by)) throw new RuleError(`The team already has a skill called "${old.name}". A person can change it.`, 409);
    this.commit('skill.saved', by, { id: old?.id ?? next, title: label, name: short, description: text(description, 'description', { max: 1024 }), files: rows, version: skillVersion(rows), source: text(source, 'source', { max: 500, required: false }), status: this.isHuman(by) ? 'ready' : 'proposed' });
    return { id: old?.id ?? next, name: short };
  }
  acceptSkill(member, { id }) { this.find(this.skills, id, 'skill'); this.commit('skill.accepted', member, { id }); }
  removeSkill(member, { id }) { this.find(this.skills, id, 'skill'); this.commit('skill.removed', member, { id }); }

  // ---- plugins -------------------------------------------------------------

  /** Keys and passwords never belong here: a plugin says which it needs, and everybody enters their own on their computer. */
  savePlugin(member, { id, title, about, url, command, args, headers, env, needs }) {
    if (id) this.find(this.plugins, id, 'plugin');
    const label = text(title, 'title', { max: 60 });
    const pairs = (o, what) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).slice(0, 12).map(([k, v]) => [text(k, what, { max: 80 }), text(v, what, { max: 400, required: false })]));
    const wants = list(needs, 'needs', 6).map((n) => ({ name: text(n?.name, 'needs', { max: 40 }).replace(/\W/g, '_'), label: text(n?.label ?? n?.name, 'needs', { max: 80 }), page: /^https:\/\//.test(n?.page ?? '') ? n.page.slice(0, 300) : undefined }));
    const web = url ? text(url, 'url', { max: 500 }) : null;
    if (web && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(web)) throw new RuleError('The address has to start with https://');
    if (!web && !command) throw new RuleError('A plugin needs an address or a command.');
    const at = id ?? this.nextId('x');
    const body = { url: web, command: web ? null : text(command, 'command', { max: 200 }), args: web ? [] : list(args, 'args', 30).map((a) => text(String(a), 'args', { max: 400 })), headers: pairs(headers, 'headers'), env: pairs(env, 'env'), needs: wants };
    this.commit('plugin.saved', member, { id: at, title: label, name: shortName(label, at).replace(/-/g, '_').slice(0, 40), about: text(about, 'about', { max: 300, required: false }), ...body, version: pluginVersion(body) });
    return { id: at };
  }
  removePlugin(member, { id }) { this.find(this.plugins, id, 'plugin'); this.commit('plugin.removed', member, { id }); }

  /** Whether a stored file may be handed out by its content hash. */
  isShared(hash) { return [...this.pages.values()].some((p) => p.file?.hash === hash) || [...this.skills.values()].some((s) => s.files.some((f) => f.hash === hash)); }

  libraryView() {
    const all = (map) => [...map.values()];
    return { pages: all(this.pages).map((p) => ({ id: p.id, title: p.title, tags: p.tags, by: p.by, at: p.at, first: p.first, brief: p.brief, source: p.source, file: p.file, checked: p.checked, excerpt: p.text.replace(/\s+/g, ' ').slice(0, 180), links: this.linksOf(p) })), skills: all(this.skills), plugins: all(this.plugins) };
  }
};
