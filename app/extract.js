// Reads the text of documents with what macOS already has, so the app stays small.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LIMIT = 59_000; // what a page of the knowledge base can hold
const PLAIN = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|log|srt|tex)$/i;
const PDF = `ObjC.import('PDFKit'); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); return d.isNil() ? '' : ObjC.unwrap(d.string) || ''; }`;
const options = { maxBuffer: 60_000_000, timeout: 60_000 };
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
/** Names and contents of files inside an Office document, which is a zip archive. */
async function inside(at, match) {
  const names = (await run('/usr/bin/unzip', ['-Z1', at], options)).stdout.split('\n').filter((n) => match.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const out = [];
  for (const n of names.slice(0, 200)) out.push((await run('/usr/bin/unzip', ['-p', at, n.replace(/[[\]*?]/g, '\\$&')], options)).stdout);
  return out;
}

/** The text of a document, or an empty string when it has none that can be read. */
export async function textOf(at) {
  const name = at.toLowerCase();
  let out = '';
  try {
    if (PLAIN.test(name)) out = fs.readFileSync(at, 'utf8');
    else if (name.endsWith('.pdf')) out = (await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDF, at], options)).stdout;
    else if (/\.(docx?|rtf|rtfd|odt|html?|webarchive)$/.test(name)) out = (await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', at], options)).stdout;
    else if (name.endsWith('.pptx')) out = (await inside(at, /^ppt\/slides\/slide\d+\.xml$/)).map((x, n) => `## Slide ${n + 1}\n${[...x.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map(([p]) => decode([...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''))).filter(Boolean).join('\n')}`).join('\n\n');
    else if (name.endsWith('.xlsx')) {
      const shared = (await inside(at, /^xl\/sharedStrings\.xml$/))[0] ?? '';
      const words = [...shared.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decode([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join('')));
      out = (await inside(at, /^xl\/worksheets\/sheet\d+\.xml$/)).map((x, n) => `## Sheet ${n + 1}\n${[...x.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) => `| ${[...row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)].map(([, a, c]) => { const v = /<v>([^<]*)<\/v>/.exec(c)?.[1] ?? /<t[^>]*>([^<]*)<\/t>/.exec(c)?.[1] ?? ''; return / t="s"/.test(a) ? words[Number(v)] ?? '' : decode(v); }).join(' | ')} |`).join('\n')}`).join('\n\n');
    }
  } catch (err) { console.error(`Could not read ${path.basename(at)}:`, err.message); }
  out = out.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  return out.length > LIMIT ? `${out.slice(0, LIMIT)}\n\n…` : out;
}
