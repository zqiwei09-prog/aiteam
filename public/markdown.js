// Shows an agent's message with headings, lists, tables and emphasis. Builds elements, never HTML text,
// so nothing an agent writes can run or change the page.
import { html } from './vendor.js';

const INLINE = /\[\[([^\]\n]{1,160})\]\]|(`[^`\n]+`)|(\*\*[^*\n]+?\*\*|__[^_\n]+?__)|(\*[^*\s][^*\n]*?\*)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>)\]，。；、）】]+)/g;

/** `pages` finds the address of a page of the library by its title, for [[links]]. */
let pages = null;

function inline(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(from, m.index));
    if (m[1]) { const at = pages?.(m[1].trim()); out.push(at ? html`<a class="page-link" href=${at}>${m[1]}</a>` : pages ? html`<span class="page-link missing">${m[1]}</span>` : m[0]); }
    else if (m[2]) out.push(html`<code>${m[2].slice(1, -1)}</code>`);
    else if (m[3]) out.push(html`<strong>${inline(m[3].slice(2, -2))}</strong>`);
    else if (m[4]) out.push(html`<em>${inline(m[4].slice(1, -1))}</em>`);
    else out.push(html`<a href=${m[6] ?? m[7]} target="_blank" rel="noreferrer">${m[5] ?? m[7]}</a>`);
    from = m.index + m[0].length;
  }
  out.push(text.slice(from));
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** `level` is the heading level on the page that the first heading of the text should have. */
export function Markdown({ text, level = 2, scrolls = false, pages: find = null }) {
  pages = find;
  const lines = text.replace(/\r/g, '').split('\n');
  const out = [];
  const top = Math.min(6, ...lines.map((l) => /^(#{1,6})\s/.exec(l)?.[1].length).filter(Boolean));
  let i = 0;
  const take = (test) => { const got = []; while (i < lines.length && test(lines[i])) { got.push(lines[i]); i += 1; } return got; };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (/^\s*```/.test(line)) {
      i += 1;
      const code = take((l) => !/^\s*```/.test(l));
      i += 1;
      out.push(html`<pre>${code.join('\n')}</pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)/.exec(line);
    if (heading) { out.push(html`<h4 class=${`h${heading[1].length}`} aria-level=${level + heading[1].length - top}>${inline(heading[2])}</h4>`); i += 1; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(html`<hr />`); i += 1; continue; }
    if (line.includes('|') && /^[\s|:-]+$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('-')) {
      const head = cells(line);
      i += 2;
      const rows = take((l) => l.includes('|') && l.trim());
      out.push(html`<div class="table"><table><thead><tr>${head.map((c) => html`<th>${inline(c)}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${cells(r).map((c) => html`<td>${inline(c)}</td>`)}</tr>`)}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(line)) { out.push(html`<blockquote>${inline(take((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, '')).join(' '))}</blockquote>`); continue; }
    const item = /^(\s*)([-*•]|\d+[.)])\s+/;
    if (item.test(line)) {
      const rows = take((l) => item.test(l) || (/^\s{2,}\S/.test(l) && l.trim()));
      const points = [];
      for (const r of rows) { const m = item.exec(r); if (m) points.push({ deep: m[1].length > 1, text: r.slice(m[0].length) }); else points.at(-1).text += ` ${r.trim()}`; }
      const list = points.map((p) => html`<li class=${p.deep ? 'deep' : ''}>${/^\[[ x]\]/i.test(p.text) ? `${/^\[x\]/i.test(p.text) ? '✓' : '○'} ` : ''}${inline(p.text.replace(/^\[[ x]\]\s*/i, ''))}</li>`);
      out.push(/^\s*\d/.test(line) ? html`<ol start=${parseInt(line, 10)}>${list}</ol>` : html`<ul>${list}</ul>`);
      continue;
    }
    const words = take((l) => l.trim() && !/^\s*(```|#{1,6}\s|>|[-*•]\s|\d+[.)]\s)/.test(l));
    if (words.length) out.push(html`<p>${words.flatMap((w, n) => (n ? [html`<br />`, ...inline(w)] : inline(w)))}</p>`); else { out.push(html`<p>${inline(line)}</p>`); i += 1; }
  }
  return html`<div class="prose" tabindex=${scrolls ? 0 : undefined}>${out}</div>`;
}
