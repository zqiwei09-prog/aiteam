// The team's skills and plugins on this Mac. Both can make an agent do things here, so nothing that comes from
// somebody else is used before the person at this Mac has looked at it, and again after it changed.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pluginVersion, skillVersion } from '../src/library.js';
import { call, download, uploadLoose } from './team.js';

const MAX_FILES = 200, MAX_BYTES = 20_000_000;
const SKIP = /(^|\/)(\.git|node_modules|__pycache__|\.DS_Store)(\/|$)/;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Name and description from the top of a SKILL.md. Only the small part of YAML that skills use. */
export function readSkill(source) {
  const [, head = '', body = ''] = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source) ?? [null, '', source];
  const fields = {};
  const lines = head.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    let value = m[2].trim();
    if (/^[>|][+-]?$/.test(value) || value === '') { const more = []; while (/^\s+\S/.test(lines[i + 1] ?? '')) { i += 1; more.push(lines[i].trim()); } value = more.join(' '); }
    fields[m[1]] = value.replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\\"/g, '"');
  }
  return { name: fields.name ?? '', description: (fields.description ?? '').slice(0, 1024), body };
}
export const writeSkill = ({ name, description, body }) => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;

/** Understands links to GitHub, "owner/repo", and the usual "npx skills add …" line. */
export function parseGitHub(input) {
  const words = String(input).trim();
  const wanted = /--skill[= ]+["']?([\w-]+)/.exec(words)?.[1];
  const link = /github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/\s?#]+)(?:\/([^\s?#]*))?)?(?=[\s?#]|$)/.exec(words);
  const plain = !link && /(?:^|\s)([\w.-]+)\/([\w.-]+)((?:\/[\w.-]+)*)(?=\s|$)/.exec(words);
  if (!link && !plain) return null;
  const [owner, repo, ref, at] = link ? [link[1], link[2], link[3], link[4]] : [plain[1], plain[2], undefined, plain[3].slice(1)];
  return { owner, repo, ref, path: (at ?? '').replace(/\/?SKILL\.md$/, '').replace(/\/$/, ''), skill: wanted };
}

export class LocalLibrary {
  /** `state(teamKey)` is what the team's server said last. `memory` holds { trusted, skillOff, plugins }. `keys` holds secrets. */
  constructor({ dir, state, memory, keys, fetch = globalThis.fetch }) { Object.assign(this, { dir, state, memory, keys, fetch }); this.found = new Map(); }

  // ---- finding skills ------------------------------------------------------

  folderFiles(root) {
    const out = [];
    let bytes = 0;
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, e.name), rel = path.relative(root, at);
        if (SKIP.test(rel) || e.isSymbolicLink()) continue;
        if (e.isDirectory()) { walk(at); continue; }
        if (!e.isFile()) continue;
        bytes += fs.statSync(at).size;
        if (out.length >= MAX_FILES || bytes > MAX_BYTES) throw new Error('This folder is too large for a skill.');
        out.push({ path: rel.split(path.sep).join('/'), read: async () => fs.readFileSync(at) });
      }
    };
    walk(root);
    return out;
  }

  /** Skills in a file or folder the person picked. */
  async fromDisk(at) {
    if (fs.statSync(at).isFile()) return this.offer([{ source: path.basename(at), files: [{ path: 'SKILL.md', read: async () => fs.readFileSync(at) }] }]);
    const all = this.folderFiles(at);
    const roots = all.filter((f) => /(^|\/)SKILL\.md$/.test(f.path)).map((f) => f.path.replace(/\/?SKILL\.md$/, ''));
    return this.offer(roots.map((r) => ({ source: path.basename(at), files: all.filter((f) => !r || f.path.startsWith(`${r}/`)).map((f) => ({ ...f, path: r ? f.path.slice(r.length + 1) : f.path })) })));
  }

  /** Skills in a public GitHub repository. Nothing is run; only text and files are read. */
  async fromGitHub(input) {
    const at = parseGitHub(input);
    if (!at) throw new Error('This is not a GitHub address. It looks like github.com/owner/repository.');
    const get = async (url) => { const r = await this.fetch(url, { headers: { 'User-Agent': 'AIteam', Accept: 'application/vnd.github+json' } }); if (!r.ok) throw new Error(r.status === 404 ? 'There is no public repository at this address.' : r.status === 403 ? 'GitHub allows no more requests for now. Try again in an hour.' : 'GitHub did not answer. Try again later.'); return r; };
    const ref = at.ref ?? (await (await get(`https://api.github.com/repos/${at.owner}/${at.repo}`)).json()).default_branch;
    const { tree } = await (await get(`https://api.github.com/repos/${at.owner}/${at.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`)).json();
    const blobs = tree.filter((f) => f.type === 'blob' && !SKIP.test(f.path) && (!at.path || f.path === `${at.path}/SKILL.md` || f.path.startsWith(`${at.path}/`)));
    // Repositories often hold copies of the same skill for different programs. The plainest place wins.
    const rank = (p) => (/^skills\//.test(p) ? 0 : p.startsWith('.claude/') ? 1 : p.startsWith('.agents/') ? 2 : p.startsWith('.') ? 4 : 3);
    const roots = new Map();
    for (const f of blobs.filter((x) => /(^|\/)SKILL\.md$/.test(x.path)).sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length)) {
      const root = f.path.replace(/\/?SKILL\.md$/, '');
      const name = root.split('/').at(-1) || at.repo;
      if ((!at.skill || name === at.skill) && !roots.has(name)) roots.set(name, root);
    }
    const raw = (p) => `https://raw.githubusercontent.com/${at.owner}/${at.repo}/${encodeURIComponent(ref)}/${p.split('/').map(encodeURIComponent).join('/')}`;
    return this.offer([...roots.values()].slice(0, 40).map((r) => {
      const files = blobs.filter((f) => !r || f.path.startsWith(`${r}/`));
      return { source: `https://github.com/${at.owner}/${at.repo}${r ? `/tree/${ref}/${r}` : ''}`, large: files.length > MAX_FILES || files.reduce((n, f) => n + (f.size ?? 0), 0) > MAX_BYTES,
        files: files.map((f) => ({ path: r ? f.path.slice(r.length + 1) : f.path, read: async () => Buffer.from(await (await get(raw(f.path))).arrayBuffer()) })) };
    }));
  }

  /** What was found, for the person to look at before anything is added. */
  async offer(list) {
    if (!list.length) throw new Error('No skill was found there. A skill is a folder with a file called SKILL.md.');
    this.found.clear();
    const out = [];
    for (const [n, s] of list.entries()) {
      const text = (await s.files.find((f) => f.path === 'SKILL.md').read()).toString('utf8');
      const { name, description } = readSkill(text);
      if (!description) continue;
      const id = `f${n}`;
      this.found.set(id, { ...s, name, description });
      out.push({ id, name: name || `skill-${n + 1}`, description, text: text.slice(0, 30_000), files: s.files.map((f) => f.path).slice(0, 60), count: s.files.length, large: Boolean(s.large), source: s.source });
    }
    if (!out.length) throw new Error('The skill has no description, so agents would not know when to use it.');
    return out;
  }

  // ---- adding --------------------------------------------------------------

  async save(team, { title, name, description, files, source, id }) {
    const rows = [];
    for (const f of files) { const bytes = await f.read(); const { hash } = await uploadLoose(team, bytes, f.path); if (hash !== digest(bytes)) throw new Error('A file arrived damaged. Try again.'); rows.push({ path: f.path, hash, size: bytes.length }); }
    const out = await call(team, 'human', 'skill-save', { id, title, name, description, files: rows, source });
    this.trust(skillVersion(rows)); // the person adding it has seen it
    return out;
  }
  async addFound(team, id) {
    const s = this.found.get(id);
    if (!s) throw new Error('Look for the skill again.');
    if (s.large) throw new Error('This skill is too large to share.');
    return this.save(team, { title: s.name.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), name: /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.name) ? s.name : undefined, description: s.description, files: s.files, source: s.source });
  }
  /** A skill somebody wrote in the app. */
  addWritten(team, { title, name, description, body, id }) {
    const text = writeSkill({ name, description, body });
    return this.save(team, { id, title, name, description, source: '', files: [{ path: 'SKILL.md', read: async () => Buffer.from(text) }] });
  }
  async readFile(team, hash) {
    const at = path.join(this.dir, 'files', hash);
    if (!fs.existsSync(at) || digest(fs.readFileSync(at)) !== hash) await download(team, hash, at, { mark: false });
    const bytes = fs.readFileSync(at);
    if (digest(bytes) !== hash) { fs.rmSync(at); throw new Error('A file of the library is damaged.'); }
    return bytes;
  }

  // ---- what may be used here -----------------------------------------------

  trust(version) { this.memory.save({ trusted: { ...this.memory.load().trusted, [version]: true } }); }
  trusts(version) { return Boolean(this.memory.load().trusted?.[version]); }
  key(teamKey, id) { return `${teamKey}/${id}`; }
  setSkill(teamKey, id, on) {
    const s = this.state(teamKey)?.skills.find((x) => x.id === id);
    if (!s) throw new Error('This skill was removed.');
    if (on) this.trust(skillVersion(s.files));
    this.memory.save({ skillOff: { ...this.memory.load().skillOff, [this.key(teamKey, id)]: !on } });
  }
  skillState(teamKey, s) { return s.status !== 'ready' ? 'proposed' : !this.trusts(skillVersion(s.files)) ? 'new' : this.memory.load().skillOff?.[this.key(teamKey, s.id)] ? 'off' : 'on'; }

  setPlugin(teamKey, id, { on, values = {} }) {
    const p = this.state(teamKey)?.plugins.find((x) => x.id === id);
    if (!p) throw new Error('This plugin was removed.');
    const k = this.key(teamKey, id);
    for (const n of p.needs) if (typeof values[n.name] === 'string' && values[n.name].trim()) this.keys.set(`plugin:${k}:${n.name}`, values[n.name].trim());
    if (on && p.needs.some((n) => !this.keys.get(`plugin:${k}:${n.name}`))) throw new Error('Fill in what this plugin needs first.');
    // Bound to exactly this definition: if somebody changes the address or the command, it is off until looked at again.
    this.memory.save({ plugins: { ...this.memory.load().plugins, [k]: on ? pluginVersion(p) : null } });
  }
  pluginState(teamKey, p) { const v = this.memory.load().plugins?.[this.key(teamKey, p.id)]; return !v ? 'off' : v === pluginVersion(p) ? 'on' : 'changed'; }

  /** For the window: how things stand on this Mac. */
  view(teamKey) {
    const s = this.state(teamKey);
    if (!s?.skills) return { skills: {}, plugins: {} };
    return { skills: Object.fromEntries(s.skills.map((x) => [x.id, this.skillState(teamKey, x)])), plugins: Object.fromEntries(s.plugins.map((x) => [x.id, { state: this.pluginState(teamKey, x), has: x.needs.filter((n) => this.keys.get(`plugin:${this.key(teamKey, x.id)}:${n.name}`)).map((n) => n.name) }])) };
  }

  /** What an agent gets when it starts: skills as files it may read, and plugins with this person's own keys. */
  async forAgent(team) {
    const s = this.state(team.key);
    if (!s?.skills) return { skills: [], plugins: [], places: [] };
    const root = path.join(this.dir, 'ready', team.key.replace(/[^\w-]/g, ''));
    const skills = [];
    for (const x of s.skills.filter((y) => this.skillState(team.key, y) === 'on')) {
      try {
        const at = path.join(root, x.name), seal = path.join(at, '.version');
        if (!fs.existsSync(seal) || fs.readFileSync(seal, 'utf8') !== skillVersion(x.files)) {
          fs.rmSync(at, { recursive: true, force: true });
          for (const f of x.files) {
            const to = path.resolve(at, f.path);
            if (!to.startsWith(at + path.sep)) throw new Error('A file of this skill has a wrong name.');
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.writeFileSync(to, await this.readFile(team, f.hash));
          }
          fs.writeFileSync(seal, skillVersion(x.files));
        }
        skills.push({ name: x.name, description: x.description.slice(0, 400), path: path.join(at, 'SKILL.md') });
      } catch (err) { console.error(`Could not prepare the skill ${x.name}:`, err.message); }
    }
    const plugins = s.plugins.filter((p) => this.pluginState(team.key, p) === 'on').map((p) => {
      const fill = (v) => v.replace(/\{\{(\w+)\}\}/g, (_, n) => this.keys.get(`plugin:${this.key(team.key, p.id)}:${n}`) ?? '');
      const all = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fill(v)]));
      return p.url ? { name: p.name, url: fill(p.url), headers: all(p.headers) } : { name: p.name, command: p.command, args: p.args.map(fill), env: all(p.env) };
    });
    return { skills, plugins, places: skills.length ? [{ path: root, write: false }] : [] };
  }
}
