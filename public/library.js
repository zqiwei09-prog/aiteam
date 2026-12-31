// What the whole team shares: a knowledge base whose pages link to each other, skills, and plugins.
import { html, t, plural, useState, useEffect, useMemo, native, app, act, api, go, toast, openDialog, closeDialog, isAgent, nameOf, You, task,
  ago, Icon, Avatar, Button, IconButton, Field, Menu, MenuItem, Empty } from './ui.js';
import { tError } from './i18n.js';
import { Markdown } from './markdown.js';

const mayUse = () => native && !app.state.info.demo;
const attempt = async (work, words) => { try { const out = await work(); if (words) toast(words); return out ?? true; } catch (err) { toast(err.message); return null; } };
/** Asks the Mac app again which skills and plugins are switched on here. */
export async function refreshLocal() { if (!mayUse()) return; try { app.local = await native.library(); app.redraw(); } catch { /* no team yet */ } }

const TABS = [['knowledge', 'Knowledge', 'book-open'], ['skills', 'Skills', 'graduation-cap'], ['plugins', 'Plugins', 'blocks']];

export function LibraryView({ id, sub }) {
  const tab = TABS.some(([k]) => k === id) ? id : id === 'graph' ? 'graph' : 'knowledge';
  const s = app.state;
  const version = `${s.skills.map((x) => x.id + x.at + x.status).join()}${s.plugins.map((x) => x.id + x.at).join()}`;
  useEffect(() => { refreshLocal(); }, [version]);
  const counts = { knowledge: s.pages.length, skills: s.skills.length, plugins: s.plugins.length };
  return html`<header class="bar"><h1>Library</h1><div class="bar-end">${tab === 'skills' ? html`<${AddSkill} />` : tab === 'plugins' ? html`<${Button} kind="primary" icon="plus" onClick=${() => openDialog('plugin')}>Add a plugin<//>` : html`<${AddPage} />`}</div></header>
    <nav class="task-tabs" role="tablist" aria-label="Parts of the library">${TABS.map(([k, name, icon]) => html`<a role="tab" key=${k} href="#library/${k}" aria-selected=${tab === k || (tab === 'graph' && k === 'knowledge')}><${Icon} name=${icon} size=${15} />${t(name)}${counts[k] > 0 && html`<small>${counts[k]}</small>`}</a>`)}</nav>
    ${tab === 'skills' ? html`<${Skills} at=${sub} />` : tab === 'plugins' ? html`<${Plugins} />` : tab === 'graph' ? html`<${GraphView} />` : html`<${Knowledge} id=${sub} />`}`;
}

// ---- knowledge -------------------------------------------------------------

async function addDocuments(ids) {
  if (ids) toast(t('Reading the documents. Scanned pages take a little longer.'));
  const added = await attempt(() => native.addDocuments(ids));
  if (added?.length) { toast(plural(added.length, 'Added {0} document', 'Added {0} documents')); go(`library/knowledge/${added[0].id}`); }
}
const AddPage = () => (mayUse() ? html`<${Menu} align="right" label="Add to the library" trigger=${html`<span class="button primary as-trigger"><${Icon} name="plus" /><span>Add</span></span>`}>
    <${MenuItem} icon="square-pen" onClick=${() => openDialog('page')}>Write a page<//><${MenuItem} icon="file-plus" onClick=${() => addDocuments()}>Add documents…<//><//>` : html`<${Button} kind="primary" icon="plus" onClick=${() => openDialog('page')}>Write a page<//>`);

const PageRow = ({ p, at, excerpt }) => html`<li><a href="#library/knowledge/${p.id}" aria-current=${at === p.id}><${Icon} name=${p.file ? 'file-text' : 'book-open'} size=${16} /><span><strong>${p.title}</strong><small>${excerpt ?? p.excerpt}</small></span>${!p.checked && html`<span class="tag wait">To confirm</span>`}</a></li>`;

function Knowledge({ id }) {
  const s = app.state;
  const [find, setFind] = useState('');
  const [tag, setTag] = useState(null);
  const [hits, setHits] = useState(null);
  const [over, setOver] = useState(false);
  useEffect(() => { if (!find.trim()) { setHits(null); return undefined; } const timer = setTimeout(() => act('search', { query: find }).then((r) => r && setHits(r.pages)), 180); return () => clearTimeout(timer); }, [find, s.pages.length]);
  const tags = Object.entries(Object.groupBy(s.pages.flatMap((p) => p.tags), (x) => x)).map(([name, list]) => [name, list.length]).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const rows = (hits ? hits.map((h) => ({ p: s.pages.find((p) => p.id === h.id), excerpt: h.excerpt })).filter((x) => x.p) : [...s.pages].sort((a, b) => a.checked - b.checked || b.at - a.at).map((p) => ({ p }))).filter(({ p }) => !tag || p.tags.includes(tag));
  const drop = async (e) => { e.preventDefault(); setOver(false); if (mayUse() && e.dataTransfer.files.length) addDocuments((await native.receive([...e.dataTransfer.files])).map((f) => f.id)); };
  if (!s.pages.length) {
    return html`<div class="scroll drop-zone ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}><${Empty} icon="book-open" title="What should every agent of your team know?" action=${html`<div class="row center">${mayUse() && html`<${Button} kind="primary" icon="file-plus" onClick=${() => addDocuments()}>Add documents<//>`}<${Button} icon="square-pen" onClick=${() => openDialog('page')}>Write a page<//></div>`}>Product facts, prices, wording rules, past answers. Agents look here before they start and add what they learn. You can also drop files here.<//></div>`;
  }
  const open = id && s.pages.some((p) => p.id === id) ? id : rows[0]?.p.id;
  return html`<div class="split inbox library ${id ? 'reading' : ''} ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}><div class="scroll request-list">
      <div class="list-tools"><label class="find"><${Icon} name="search" size=${15} /><input type="search" aria-label="Search the knowledge base" placeholder="Search…" value=${find} onInput=${(e) => setFind(e.target.value)} /></label>
        <a class="icon-button" href="#library/graph" aria-label=${t('Show how pages belong together')} title=${t('Show how pages belong together')}><${Icon} name="waypoints" /></a></div>
      ${tags.length > 0 && html`<div class="tag-row">${tags.map(([name, n]) => html`<button type="button" class="pick" key=${name} aria-pressed=${tag === name} onClick=${() => setTag(tag === name ? null : name)}>${name}<small>${n}</small></button>`)}</div>`}
      <ul>${rows.map(({ p, excerpt }) => html`<${PageRow} key=${p.id} p=${p} excerpt=${excerpt} at=${open} />`)}</ul>${!rows.length && html`<p class="soft pad">Nothing found.</p>`}</div>
    <div class="scroll reading-pane"><a class="back" href="#library/knowledge"><${Icon} name="arrow-left" /> Library</a>${open && html`<${Page} key=${open} id=${open} />`}</div></div>`;
}

const pageLink = (title) => { const p = app.state.pages.find((x) => x.title.toLowerCase() === title.toLowerCase()); return p ? `#library/knowledge/${p.id}` : null; };

/** Documents added by an older version may be readable now, above all scanned ones. */
function ReadAgain({ id }) {
  const [busy, setBusy] = useState(false);
  const read = async () => { setBusy(true); const found = await attempt(() => native.readAgain(id)); setBusy(false); if (found !== null) toast(found ? t('The text was read. Agents can use it now.') : t('No text was found in it.')); };
  return html`<p><${Button} icon="refresh-cw" onClick=${read} disabled=${busy}>${busy ? t('Reading…') : t('Try to read it again')}<//></p>`;
}
function Page({ id }) {
  const row = app.state.pages.find((p) => p.id === id);
  const [p, setP] = useState(null);
  useEffect(() => { api('human/page', { id }).then(setP, () => {}); }, [id, row?.at, row?.checked]);
  if (!row) return null;
  const from = row.brief && task(row.brief);
  const linked = (list) => list.map((x) => app.state.pages.find((y) => y.id === x)).filter(Boolean);
  const Links = ({ title, list }) => list.length > 0 && html`<section class="page-links"><h3>${title}</h3><ul>${list.map((x) => html`<li key=${x.id}><a class="task-link" href="#library/knowledge/${x.id}">${x.title}</a></li>`)}</ul></section>`;
  return html`<article class="page"><header><h2>${row.title}</h2><span class="push">
      ${!row.checked && html`<${Button} kind="primary small" icon="check" onClick=${() => act('page-check', { id })}>Confirm<//>`}
      <${IconButton} icon="pencil" label="Edit" onClick=${() => openDialog('page', { id })} />
      <${Menu} align="right" label="More" trigger=${html`<${Icon} name="ellipsis" />`}>${row.file && mayUse() && html`<${MenuItem} icon="file-text" onClick=${() => attempt(() => native.lookAt(row.file))}>Look at the document<//>`}<${MenuItem} icon="message-square" onClick=${() => { app.route = { view: 'new' }; go('new'); setTimeout(() => app.write?.(t`Use the page “${row.title}” from our library: `), 60); }}>Use it in a task<//><${MenuItem} icon="trash-2" danger onClick=${() => openDialog('confirm', { title: t`Delete “${row.title}”?`, text: t('It disappears for the whole team, and agents can no longer look it up.'), action: t('Delete'), run: () => act('page-remove', { id }) })}>Delete…<//><//></span></header>
    <p class="page-facts"><${Avatar} id=${row.by} size=${18} presence=${false} />${You(row.by)}, ${ago(row.at)}${from && html` · ${t('from')} <a class="task-link" href="#task/${from.id}">${from.title}</a>`}${row.tags.map((x) => html`<span class="label" key=${x}>${x}</span>`)}</p>
    ${!row.checked && html`<p class="hint-box"><${Icon} name="sparkles" size=${15} /><span>${isAgent(row.by) ? t`${nameOf(row.by)} wrote this. Agents already use it, marked as not confirmed. Is it right?` : t('Not confirmed yet.')}</span></p>`}
    ${row.file && html`<button type="button" class="file-chip" onClick=${() => mayUse() && attempt(() => native.lookAt(row.file))}><${Icon} name="file-text" size=${16} /><span>${row.file.name}</span></button>`}
    ${p === null ? html`<div class="skeleton tall" />` : p.text ? html`<${Markdown} text=${p.text} level=${3} pages=${pageLink} />` : html`<p class="soft">The text of this document could not be read, so agents only see its name. Add a few sentences about it with Edit.</p>${row.file && mayUse() && html`<${ReadAgain} key=${id} id=${id} />`}`}
    ${row.source && html`<p class="soft small">${t`Source: ${row.source}`}</p>`}
    ${p && html`<${Links} title=${t('Links to')} list=${linked(p.links)} /><${Links} title=${t('Mentioned in')} list=${linked(p.linked_from)} />`}</article>`;
}

/** What was typed into a long form comes back when it is opened again, in case it was closed by mistake. */
const kept = new Map();

export function PageDialog({ id, brief }) {
  const old = app.state.pages.find((p) => p.id === id);
  const b = brief && task(brief);
  const last = b && (app.state.stages.findLast((x) => x.brief === brief)?.note || app.state.comments.findLast((n) => n.brief === brief && isAgent(n.by))?.text);
  const spot = `page ${id ?? brief ?? ''}`;
  const [text, setText] = useState(kept.get(spot)?.text ?? (old ? null : last ?? ''));
  const keep = (e) => { const f = e.currentTarget.elements; kept.set(spot, { title: f.title.value, tags: f.tags.value, text: f.text?.value }); };
  useEffect(() => { if (old && text === null) api('human/page', { id }).then((p) => setText(p.text), (err) => { toast(err.message); closeDialog(); }); }, []);
  const save = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    const out = await act('page-save', { id, title: v.title, text: v.text, tags: v.tags.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean), ...(brief && { brief }) });
    if (out) { kept.delete(spot); closeDialog(); go(`library/knowledge/${out.id}`); }
  };
  const others = app.state.pages.filter((p) => p.id !== id).sort((x, y) => x.title.localeCompare(y.title));
  const link = (e) => { const box = e.target.form.elements.text; if (e.target.value) { box.setRangeText(`[[${e.target.value}]]`, box.selectionStart, box.selectionEnd, 'end'); setText(box.value); box.focus(); } e.target.value = ''; };
  return html`<h2>${t(old ? 'Edit page' : b ? 'Save to the library' : 'New page')}</h2>${!old && html`<p>Everyone on the team and all their agents can find it.</p>`}<form onSubmit=${save} onInput=${keep}>
    <${Field} label="Title"><input name="title" required maxlength="160" autocomplete="off" autofocus defaultValue=${kept.get(spot)?.title ?? old?.title ?? b?.title ?? ''} /><//>
    ${text === null ? html`<div class="skeleton tall" />` : html`<${Field} label="Text"><textarea name="text" rows="12" maxlength="60000" required=${!old?.file} placeholder="Write it as you would tell a new colleague." value=${text} onInput=${(e) => setText(e.target.value)} /><//>`}
    <div class="two"><${Field} label="Tags (optional)"><input name="tags" autocomplete="off" placeholder="prices, products" defaultValue=${kept.get(spot)?.tags ?? old?.tags.join(', ') ?? b?.labels?.join(', ') ?? ''} /><//>
      ${others.length > 0 && html`<${Field} label="Link another page"><select onChange=${link}><option value="">Choose a page…</option>${others.map((p) => html`<option key=${p.id} value=${p.title}>${p.title}</option>`)}</select><//>`}</div>
    <footer><button class="button primary" type="submit" disabled=${text === null}><span>Save</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

// ---- the graph ---------------------------------------------------------------

/** Pushes everything apart and pulls what is linked together, until it rests. The same pages always give the same picture. */
export function settle(nodes, edges, rounds = 260) {
  const at = new Map(nodes.map((n, i) => { const a = i * 2.39996, r = 26 * Math.sqrt(i + 1); return [n.id, { ...n, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 }]; }));
  const all = [...at.values()];
  const steps = Math.min(rounds, Math.ceil(9_000_000 / (all.length ** 2 + 1)));
  for (let k = 0; k < steps; k += 1) {
    const heat = 1 - k / steps;
    for (let i = 0; i < all.length; i += 1) {
      const a = all[i];
      a.vx -= a.x * 0.012; a.vy -= a.y * 0.016;
      for (let j = i + 1; j < all.length; j += 1) {
        const b = all[j];
        // Names stand below the dots and are wide, so neighbours need more room sideways than up and down.
        const dx = a.x - b.x || 0.1, dy = a.y - b.y || 0.1, d2 = (dx * 0.62) ** 2 + dy * dy, f = Math.min(7, 5200 / d2);
        const d = Math.sqrt(d2);
        a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
    }
    for (const e of edges) { const a = at.get(e.from), b = at.get(e.to), dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - 120) * 0.035; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f; }
    for (const a of all) { a.x += a.vx * heat; a.y += a.vy * heat; a.vx *= 0.6; a.vy *= 0.6; }
  }
  return at;
}

function GraphView() {
  const s = app.state;
  const [show, setShow] = useState({ tags: true, tasks: true });
  const [hot, setHot] = useState(null);
  const shape = JSON.stringify([s.pages.map((p) => [p.id, p.title, p.links, p.tags, p.brief]), show]);
  const { at, edges, near } = useMemo(() => {
    const pages = s.pages.slice(-300), known = new Set(pages.map((p) => p.id));
    const nodes = pages.map((p) => ({ id: p.id, kind: 'page', name: p.title, href: `#library/knowledge/${p.id}`, checked: p.checked }));
    const edges = pages.flatMap((p) => p.links.filter((x) => known.has(x)).map((x) => ({ from: p.id, to: x })));
    if (show.tags) for (const [name, list] of Object.entries(Object.groupBy(pages.flatMap((p) => p.tags.map((x) => ({ x, p }))), ({ x }) => x))) { if (list.length < 2) continue; nodes.push({ id: `#${name}`, kind: 'tag', name: `#${name}` }); edges.push(...list.map(({ p }) => ({ from: p.id, to: `#${name}`, soft: true }))); }
    if (show.tasks) for (const b of s.briefs) { const mine = pages.filter((p) => p.brief === b.id); if (!mine.length) continue; nodes.push({ id: b.id, kind: 'task', name: b.title, href: `#task/${b.id}` }); edges.push(...mine.map((p) => ({ from: p.id, to: b.id, soft: true }))); }
    const near = new Map(nodes.map((n) => [n.id, new Set([n.id])]));
    for (const e of edges) { near.get(e.from).add(e.to); near.get(e.to).add(e.from); }
    return { at: settle(nodes, edges), edges, near };
  }, [shape]);
  const all = [...at.values()];
  const box = all.reduce((b, n) => [Math.min(b[0], n.x), Math.min(b[1], n.y), Math.max(b[2], n.x), Math.max(b[3], n.y)], [-160, -110, 160, 110]);
  // A few pages should not fill the window with giant letters.
  const pad = 90, wide = Math.max(860, box[2] - box[0] + pad * 2), high = Math.max(520, box[3] - box[1] + pad * 2);
  const view = [(box[0] + box[2] - wide) / 2, (box[1] + box[3] - high) / 2, wide, high];
  const dim = (id) => hot && !near.get(hot)?.has(id);
  const short = (x) => ([...x].length > 22 ? `${[...x].slice(0, 21).join('')}…` : x);
  const Toggle = ([key, name]) => html`<label class="check"><input type="checkbox" checked=${show[key]} onChange=${(e) => setShow({ ...show, [key]: e.target.checked })} /><span>${t(name)}</span></label>`;
  return html`<div class="graph-page"><div class="graph-tools"><a class="button small" href="#library/knowledge"><${Icon} name="arrow-left" /><span>Back to the list</span></a><span class="soft">${plural(s.pages.length, '{0} page', '{0} pages')}, ${plural(edges.filter((e) => !e.soft).length, '{0} link', '{0} links')}</span><span class="push row">${Toggle(['tags', 'Tags'])}${Toggle(['tasks', 'Tasks'])}</span></div>
    ${s.pages.length ? html`<svg class="kg" viewBox=${view.join(' ')} role="group" aria-label="How pages belong together">
      ${edges.map((e, n) => { const a = at.get(e.from), b = at.get(e.to); return html`<line key=${n} x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} class=${`${e.soft ? 'soft-line' : ''} ${hot && e.from !== hot && e.to !== hot ? 'dim' : ''}`} />`; })}
      ${all.map((n) => { const size = n.kind === 'page' ? 7 + Math.min(9, near.get(n.id).size) : 6; const body = html`${n.kind === 'task' ? html`<rect x=${n.x - 7} y=${n.y - 7} width="14" height="14" rx="3" />` : html`<circle cx=${n.x} cy=${n.y} r=${size} />`}<text x=${n.x} y=${n.y + size + 14} text-anchor="middle">${short(n.name)}</text>`; const on = { onMouseEnter: () => setHot(n.id), onMouseLeave: () => setHot(null), onFocus: () => setHot(n.id), onBlur: () => setHot(null) }; const kind = `node ${n.kind} ${n.checked === false ? 'unsure' : ''} ${dim(n.id) ? 'dim' : ''}`; return n.href ? html`<a key=${n.id} href=${n.href} class=${kind} aria-label=${n.name} ...${on}>${body}</a>` : html`<g key=${n.id} class=${kind} ...${on}>${body}</g>`; })}</svg>
      <ul class="legend"><li><i class="page" />Page</li><li><i class="page unsure" />Not confirmed</li>${show.tasks && html`<li><i class="task" />Task it came from</li>`}${show.tags && html`<li><i class="tag" />Shared tag</li>`}<li class="soft">Link pages by writing [[Title]] in the text.</li></ul>`
      : html`<${Empty} icon="waypoints" title="No pages yet">The graph grows with every page.<//>`}</div>`;
}

// ---- skills ------------------------------------------------------------------

const AddSkill = () => (mayUse() ? html`<${Menu} align="right" label="Add a skill" trigger=${html`<span class="button primary as-trigger"><${Icon} name="plus" /><span>Add a skill</span></span>`}>
    <${MenuItem} icon="square-pen" onClick=${() => openDialog('skill')}>Write one<//><${MenuItem} icon="globe" onClick=${() => openDialog('skill-find', { from: 'github' })}>From GitHub…<//><${MenuItem} icon="folder-open" onClick=${async () => { const found = await attempt(() => native.findSkills({ from: 'disk' })); if (found?.length) openDialog('skill-find', { from: 'disk', found }); }}>From this Mac…<//><//>` : null);

const Switch = ({ on, label, onChange, disabled }) => html`<input type="checkbox" class="switch" role="switch" aria-label=${label} checked=${on} disabled=${disabled} onChange=${onChange} />`;

function Skills({ at }) {
  const s = app.state;
  useEffect(() => { if (at && s.skills.some((x) => x.id === at) && !app.dialog) openDialog('skill-look', { id: at }); }, [at]);
  if (!s.skills.length) return html`<div class="scroll"><${Empty} icon="graduation-cap" title="Teach every agent how your team works" action=${mayUse() && html`<div class="row center"><${Button} kind="primary" icon="square-pen" onClick=${() => openDialog('skill')}>Write a skill<//><${Button} icon="globe" onClick=${() => openDialog('skill-find', { from: 'github' })}>Get one from GitHub<//></div>`}>A skill is a written instruction for one kind of work, such as how your sales decks look or how a report is checked. Write it once, and Claude, Codex, DeepSeek and the others all follow it.<//></div>`;
  const set = async (x, on) => { await attempt(() => native.setSkill({ id: x.id, on })); refreshLocal(); };
  return html`<div class="scroll"><ul class="shelf">${[...s.skills].sort((a, b) => (a.status === 'ready') - (b.status === 'ready') || a.title.localeCompare(b.title)).map((x) => {
    const state = app.local.skills[x.id];
    return html`<li key=${x.id} class="shelf-item"><span class="shelf-icon"><${Icon} name="graduation-cap" size=${18} /></span><div><h2><button type="button" class="link-title" onClick=${() => openDialog('skill-look', { id: x.id })}>${x.title}</button></h2><p>${x.description}</p>
        <small>${x.source ? x.source.replace(/^https:\/\/github\.com\//, 'GitHub: ').replace(/\/tree\/.*/, '') : You(x.by)}, ${ago(x.at)}${x.files.length > 1 ? `, ${plural(x.files.length, '{0} file', '{0} files')}` : ''}</small></div>
      ${x.status === 'proposed' ? html`<div class="shelf-end"><span class="tag wait">${t`Proposed by ${nameOf(x.by)}`}</span><${Button} kind="small primary" onClick=${() => openDialog('skill-look', { id: x.id })}>Look at it<//></div>`
        : mayUse() ? html`<div class="shelf-end">${state === 'new' ? html`<${Button} kind="small primary" onClick=${() => openDialog('skill-look', { id: x.id })}>Look, then switch on<//>` : html`<${Switch} label=${t`Use “${x.title}” on this Mac`} on=${state === 'on'} onChange=${(e) => set(x, e.target.checked)} />`}</div>` : html`<span />`}</li>`; })}</ul>
    <p class="soft pad">Type / in a message to use a certain skill. Agents also pick a fitting one by themselves.</p></div>`;
}

export function SkillLookDialog({ id }) {
  const x = app.state.skills.find((y) => y.id === id);
  const [text, setText] = useState(null);
  useEffect(() => { if (mayUse()) native.readSkill(id).then(setText, (err) => setText(err.message)); else setText(''); }, []);
  if (!x) return html`<p>This skill was removed.</p><footer><${Button} onClick=${closeDialog}>Close<//></footer>`;
  const state = app.local.skills[id];
  const done = async (work, words) => { if (await attempt(work, words)) { await refreshLocal(); closeDialog(); } };
  const scripts = x.files.filter((f) => /\.(sh|py|js|mjs|ts|rb|pl|command|exe|bin)$/i.test(f.path));
  return html`<h2>${x.title}</h2><p>${x.description}</p>${x.source && html`<p class="soft small"><a class="task-link" href=${x.source} target="_blank" rel="noreferrer">${x.source}</a></p>`}
    ${scripts.length > 0 && html`<p class="hint-box"><${Icon} name="circle-alert" size=${15} /><span>${plural(scripts.length, 'Contains {0} program an agent may run here. Switch it on only if you trust where it comes from.', 'Contains {0} programs an agent may run here. Switch it on only if you trust where it comes from.')}</span></p>`}
    ${text === null ? html`<div class="skeleton tall" />` : text && html`<div class="preview" tabindex="0"><${Markdown} text=${text.replace(/^---[\s\S]*?\n---\s*/, '')} level=${3} /></div>`}
    ${x.files.length > 1 && html`<details class="context"><summary>${plural(x.files.length, '{0} file', '{0} files')}</summary><ul class="file-list">${x.files.map((f) => html`<li key=${f.path}>${f.path}</li>`)}</ul></details>`}
    <footer>${x.status === 'proposed' ? html`<${Button} kind="primary" onClick=${() => done(async () => { if (!await act('skill-accept', { id })) throw new Error('This did not work.'); if (mayUse()) await native.setSkill({ id, on: true }).catch(() => {}); }, t('Added to the library'))}>Add to the library<//>` : mayUse() && state !== 'on' ? html`<${Button} kind="primary" onClick=${() => done(() => native.setSkill({ id, on: true }), t`“${x.title}” is on`)}>Use on this Mac<//>` : html`<${Button} kind="primary" onClick=${closeDialog}>Close<//>`}
      ${mayUse() && !x.source && x.files.length === 1 && text !== null && html`<${Button} icon="pencil" onClick=${() => openDialog('skill', { id, text })}>Change<//>`}
      <span class="push"><${Button} onClick=${() => openDialog('confirm', { title: t`Remove “${x.title}”?`, text: t('No agent of the team can use it any more.'), action: t('Remove'), run: () => act('skill-remove', { id }) })}>${t(x.status === 'proposed' ? 'Decline' : 'Remove')}<//></span></footer>`;
}

const EXAMPLES = [
  ['Sales deck', 'Use for sales presentations, product slides and proposals.', 'Before you start, look in the library for product facts and prices.\n\n1. Ask for the audience if it is not clear.\n2. Start with the customer’s problem, not with our product.\n3. One message per slide, in the title. At most 30 words per slide.\n4. Every number needs its source in the notes.\n5. End with one clear next step.'],
  ['Check a text', 'Use when a text has to be checked before it goes out.', '1. Check every number, name and date against the library or the material.\n2. List what is wrong, what cannot be proven, and what is unclear.\n3. Suggest a better wording for each point.\n4. Do not change the text itself unless asked.'],
  ['Meeting notes', 'Use to turn notes or a transcript of a meeting into a summary.', 'Write, in this order:\n\n1. What was decided\n2. Who does what until when, as a table\n3. What is still open\n\nLeave out small talk. If a name or date is missing, say so instead of guessing.'],
];
export function SkillDialog({ id, text }) {
  const old = app.state.skills.find((x) => x.id === id);
  const spot = `skill ${id ?? ''}`;
  const [v, setV] = useState(kept.get(spot) ?? { title: old?.title ?? '', description: old?.description ?? '', body: text?.replace(/^---[\s\S]*?\n---\s*/, '') ?? '' });
  const set = (part) => { const next = { ...v, ...part }; kept.set(spot, next); setV(next); };
  const save = async (e) => { e.preventDefault(); if (await attempt(() => native.writeSkill({ id, name: old?.name, ...v }), t('Saved. Everyone on the team can switch it on.'))) { kept.delete(spot); await refreshLocal(); closeDialog(); go('library/skills'); } };
  return html`<h2>${t(old ? 'Change skill' : 'Write a skill')}</h2><p>Explain it the way you would to a new colleague. No programming.</p>
    ${!old && !v.body && html`<div class="chips"><span class="soft small">Start from an example:</span>${EXAMPLES.map(([title, description, body]) => html`<button type="button" class="chip" key=${title} onClick=${() => setV({ title: t(title), description: t(description), body: t(body) })}>${t(title)}</button>`)}</div>`}
    <form onSubmit=${save}><${Field} label="Name"><input required maxlength="80" autocomplete="off" autofocus value=${v.title} onInput=${(e) => set({ title: e.target.value })} /><//>
      <${Field} label="When should agents use it?"><input required maxlength="1024" autocomplete="off" placeholder="Use for sales presentations and proposals." value=${v.description} onInput=${(e) => set({ description: e.target.value })} /><//>
      <${Field} label="What should they do?"><textarea required rows="10" maxlength="40000" value=${v.body} onInput=${(e) => set({ body: e.target.value })} /><//>
      <footer><button class="button primary" type="submit"><span>Save</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}

export function SkillFindDialog({ from, found: given }) {
  const [found, setFound] = useState(given ?? null);
  const [open, setOpen] = useState(given?.length === 1 ? given[0].id : null);
  const [added, setAdded] = useState([]);
  const [error, setError] = useState('');
  const look = async (e) => { e.preventDefault(); setError(''); setFound(null); const value = new FormData(e.target).get('value'); setBusy(true); try { setFound(await native.findSkills({ from: 'github', value })); } catch (err) { setError(tError(err.message)); } setBusy(false); };
  const [busy, setBusy] = useState(false);
  const add = async (x) => { if (await attempt(() => native.addSkill(x.id), t`Added “${x.name}”`)) { setAdded([...added, x.id]); refreshLocal(); } };
  return html`<h2>${t(from === 'github' ? 'Skills from GitHub' : 'Skills on this Mac')}</h2>${from === 'github' && html`<p>Paste the address of a public repository, or the whole “npx skills add …” line from its page. Nothing is run; you look first.</p>
    <form class="paste" onSubmit=${look}><input name="value" required autofocus autocomplete="off" spellcheck="false" aria-label="GitHub address" placeholder="github.com/anthropics/skills" /><button class="button primary" type="submit" aria-busy=${busy} disabled=${busy}><span>${t(busy ? 'Looking…' : 'Look')}</span></button></form>`}
    ${error && html`<p class="notice" role="alert">${error}</p>`}
    ${found && html`<ul class="found">${found.map((x) => html`<li key=${x.id}><div class="found-row"><button type="button" class="link-title" aria-expanded=${open === x.id} onClick=${() => setOpen(open === x.id ? null : x.id)}><b>${x.name}</b><small>${x.description}</small></button>${added.includes(x.id) ? html`<span class="on-mac"><${Icon} name="check" size=${14} /> Added</span>` : x.large ? html`<small class="soft">Too large to share</small>` : html`<${Button} kind="small" onClick=${() => add(x)}>Add<//>`}</div>
      ${open === x.id && html`<div class="preview" tabindex="0"><${Markdown} text=${x.text.replace(/^---[\s\S]*?\n---\s*/, '')} level=${3} /></div>${x.count > 1 && html`<p class="soft small">${plural(x.count, '{0} file', '{0} files')}: ${x.files.slice(0, 8).join(', ')}${x.count > 8 ? '…' : ''}</p>`}`}</li>`)}</ul>`}
    <footer><${Button} kind=${added.length ? 'primary' : ''} onClick=${() => { closeDialog(); if (added.length) go('library/skills'); }}>${t(added.length ? 'Done' : 'Close')}<//></footer>`;
}

// ---- plugins -----------------------------------------------------------------

/** Public services checked with this version. Keys are always the person's own. */
const GALLERY = [
  { title: 'Exa', about: 'Searches the web for facts, companies and papers.', url: 'https://mcp.exa.ai/mcp', icon: 'globe' },
  { title: 'Context7', about: 'Current documentation of programming tools.', url: 'https://mcp.context7.com/mcp', icon: 'book-open' },
  { title: 'DeepWiki', about: 'Explains public GitHub projects.', url: 'https://mcp.deepwiki.com/mcp', icon: 'file-text' },
  { title: 'Hugging Face', about: 'Finds AI models, datasets and papers.', url: 'https://huggingface.co/mcp', icon: 'layers' },
  { title: 'Amap', about: 'Places, routes and weather in China.', url: 'https://mcp.amap.com/mcp?key={{AMAP_KEY}}', icon: 'waypoints', needs: [{ name: 'AMAP_KEY', label: 'Amap key', page: 'https://lbs.amap.com/api/mcp-server/create-project-and-key' }] },
  { title: 'GitHub', about: 'Reads and changes your repositories, issues and pull requests.', url: 'https://api.githubcopilot.com/mcp/', icon: 'git-merge', headers: { Authorization: 'Bearer {{GITHUB_TOKEN}}' }, needs: [{ name: 'GITHUB_TOKEN', label: 'Personal access token', page: 'https://github.com/settings/personal-access-tokens' }] },
];

function Plugins() {
  const s = app.state;
  const off = async (x) => { await attempt(() => native.setPlugin({ id: x.id, on: false })); refreshLocal(); };
  const rest = GALLERY.filter((g) => !s.plugins.some((p) => p.url === g.url));
  return html`<div class="scroll">${s.plugins.length > 0 && html`<ul class="shelf">${s.plugins.map((x) => { const state = app.local.plugins[x.id]?.state ?? 'off'; return html`<li key=${x.id} class="shelf-item"><span class="shelf-icon"><${Icon} name="blocks" size=${18} /></span><div><h2>${x.title}</h2><p>${tError(x.about)}</p><small>${x.url ? new URL(x.url).host : x.command}, ${You(x.by)}</small>${state === 'changed' && html`<p class="hint-box"><${Icon} name="circle-alert" size=${15} /><span>Somebody changed this plugin, so it is off until you look at it again.</span></p>`}</div>
      <div class="shelf-end">${mayUse() && html`<${Switch} label=${t`Use “${x.title}” on this Mac`} on=${state === 'on'} onChange=${(e) => { if (e.target.checked) { e.target.checked = false; openDialog('plugin-on', { id: x.id }); } else off(x); }} />`}
        <${Menu} align="right" label=${t`Options for ${x.title}`} trigger=${html`<${Icon} name="ellipsis" />`}><${MenuItem} icon="pencil" onClick=${() => openDialog('plugin', { id: x.id })}>Change…<//><${MenuItem} icon="trash-2" danger onClick=${() => openDialog('confirm', { title: t`Remove “${x.title}”?`, text: t('No agent of the team can use it any more.'), action: t('Remove'), run: () => act('plugin-remove', { id: x.id }) })}>Remove…<//><//></div></li>`; })}</ul>`}
    ${!s.plugins.length && html`<div class="plugin-intro"><h2>Give your agents more tools</h2><p class="soft">A plugin connects agents to another service, such as web search or GitHub. You add it once for the team, and everyone switches it on for themselves. AIteam uses the open MCP standard, so any MCP server works.</p></div>`}
    ${rest.length > 0 && html`<section class="gallery"><h2>Ready to add</h2><ul>${rest.map((g) => html`<li key=${g.title}><span class="shelf-icon"><${Icon} name=${g.icon} size=${18} /></span><div><h3>${g.title}</h3><p>${t(g.about)}</p></div><${Button} kind="small" onClick=${async () => { const out = await act('plugin-save', { title: g.title, about: g.about, url: g.url, headers: g.headers, needs: g.needs }); if (out && mayUse()) openDialog('plugin-on', { id: out.id }); }}>Add<//></li>`)}</ul></section>`}</div>`;
}

/** Says exactly what will be connected before anything is, and asks for this person's own keys. */
export function PluginOnDialog({ id }) {
  const x = app.state.plugins.find((p) => p.id === id);
  if (!x) return html`<div class="skeleton tall" role="status" aria-label="Loading" />`;
  const has = app.local.plugins[id]?.has ?? [];
  const on = async (e) => { e.preventDefault(); if (await attempt(() => native.setPlugin({ id, on: true, values: Object.fromEntries(new FormData(e.target)) }), t`“${x.title}” is on. Agents use it from their next start.`)) { await refreshLocal(); closeDialog(); } };
  return html`<h2>${t`Use ${x.title} on this Mac?`}</h2><form onSubmit=${on}><p>${x.url ? t`Your agents here can send requests to ${new URL(x.url).host}. What they send leaves this Mac.` : t('Your agents here can start this program on your Mac:')}</p>${x.command && html`<pre class="command">${[x.command, ...x.args].join(' ')}</pre>`}
    ${x.needs.map((n) => html`<${Field} key=${n.name} label=${n.label} hint=${t('Stays on this Mac. Your team does not see it.')}><input type="password" name=${n.name} autocomplete="off" required=${!has.includes(n.name)} placeholder=${has.includes(n.name) ? t('Saved') : ''} /><//>${n.page && html`<p class="small"><button type="button" class="text-button" onClick=${() => native.openLink(n.page)}>Where do I get this?</button></p>`}`)}
    <footer><button class="button primary" type="submit"><span>Switch on</span></button><${Button} onClick=${closeDialog}>Not now<//></footer></form>`;
}

export function PluginDialog({ id }) {
  const old = app.state.plugins.find((p) => p.id === id);
  const [kind, setKind] = useState(old?.command ? 'command' : 'url');
  const save = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    const needs = v.key ? [{ name: v.key.trim().replace(/\W/g, '_').toUpperCase(), label: v.key.trim() }] : [];
    const words = v.command?.match(/"[^"]*"|\S+/g)?.map((w) => w.replace(/^"|"$/g, '')) ?? [];
    const body = kind === 'url' ? { url: v.url, headers: needs.length ? { Authorization: `Bearer {{${needs[0].name}}}` } : old?.headers } : { command: words[0], args: words.slice(1), env: needs.length ? { [needs[0].name]: `{{${needs[0].name}}}` } : old?.env };
    const out = await act('plugin-save', { id, title: v.title, about: v.about, ...body, needs: needs.length ? needs : old?.needs });
    if (out) { if (mayUse()) openDialog('plugin-on', { id: out.id }); else closeDialog(); }
  };
  return html`<h2>${t(old ? 'Change plugin' : 'Add a plugin')}</h2><p>Any MCP server works. Its documentation gives you an address or a command.</p><form onSubmit=${save}>
    <div class="two"><${Field} label="Name"><input name="title" required maxlength="60" autocomplete="off" autofocus defaultValue=${old?.title ?? ''} /><//><${Field} label="What is it for? (optional)"><input name="about" maxlength="300" autocomplete="off" defaultValue=${old?.about ?? ''} /><//></div>
    <div class="tabs" role="group" aria-label="How it is reached"><button type="button" aria-pressed=${kind === 'url'} onClick=${() => setKind('url')}>On the internet</button><button type="button" aria-pressed=${kind === 'command'} onClick=${() => setKind('command')}>A program on each Mac</button></div>
    ${kind === 'url' ? html`<${Field} label="Address"><input name="url" type="url" required spellcheck="false" autocomplete="off" placeholder="https://example.com/mcp" defaultValue=${old?.url ?? ''} /><//>` : html`<${Field} label="Command" hint="It must be installed on every Mac that uses it."><input name="command" required spellcheck="false" autocomplete="off" placeholder="npx @playwright/mcp@latest" defaultValue=${old?.command ? [old.command, ...old.args].join(' ') : ''} /><//>`}
    <${Field} label="Name of the key it needs (optional)" hint="Everyone enters their own key later. Never write a key into this window."><input name="key" maxlength="40" autocomplete="off" placeholder="API_KEY" defaultValue=${old?.needs[0]?.name ?? ''} /><//>
    <footer><button class="button primary" type="submit"><span>Continue</span></button><${Button} onClick=${closeDialog}>Cancel<//></footer></form>`;
}
