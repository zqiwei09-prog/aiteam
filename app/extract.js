// Reads the text of documents with what the system already has, so the app stays small. Windows has nothing for PDF.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAC = process.platform === 'darwin';
const LIMIT = 59_000; // what a page of the knowledge base can hold
const PLAIN = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|log|srt|tex)$/i;
const PDF = `ObjC.import('PDFKit'); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); return d.isNil() ? '' : ObjC.unwrap(d.string) || ''; }`;
const options = { maxBuffer: 60_000_000, timeout: 60_000 };
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
/** Contents of files inside an Office document, which is a zip archive. */
function inside(at, match) {
  const zip = fs.readFileSync(at);
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('This is not an Office document.');
  const found = [];
  let pos = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n -= 1) {
    const [size, name, extra, note] = [zip.readUInt32LE(pos + 20), zip.readUInt16LE(pos + 28), zip.readUInt16LE(pos + 30), zip.readUInt16LE(pos + 32)];
    found.push({ name: zip.toString('utf8', pos + 46, pos + 46 + name), packed: zip.readUInt16LE(pos + 10) === 8, size, from: zip.readUInt32LE(pos + 42) });
    pos += 46 + name + extra + note;
  }
  return found.filter((f) => match.test(f.name)).sort((x, y) => x.name.localeCompare(y.name, 'en', { numeric: true })).slice(0, 200).map(({ packed, size, from }) => {
    const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28);
    const part = zip.subarray(start, start + size);
    return (packed ? zlib.inflateRawSync(part, { maxOutputLength: 60_000_000 }) : part).toString('utf8');
  });
}
/** Text of a web page or of the XML inside a document: every block on its own line. */
const words = (xml, block) => decode(xml.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<(?:w:tab|text:tab)[^>]*\/>/g, '\t').replace(block, '\n').replace(/<[^>]+>/g, '')).replace(/&nbsp;/g, ' ');
/** For systems without macOS's own converter. Old .doc files and .rtf stay without text there. */
function convert(name, at) {
  if (name.endsWith('.docx')) return inside(at, /^word\/document\.xml$/).map((x) => words(x, /<\/w:p>|<w:br[^>]*\/>/g)).join('');
  if (name.endsWith('.odt')) return inside(at, /^content\.xml$/).map((x) => words(x, /<\/text:(?:p|h)>/g)).join('');
  if (/\.html?$/.test(name)) return words(fs.readFileSync(at, 'utf8'), /<\/(?:p|div|h\d|li|tr|section|article)>|<br\b[^>]*>/gi);
  return '';
}

/** The text of a document, or an empty string when it has none that can be read. */
export async function textOf(at) {
  const name = at.toLowerCase();
  let out = '';
  try {
    if (PLAIN.test(name)) out = fs.readFileSync(at, 'utf8');
    else if (name.endsWith('.pdf')) out = !MAC ? '' : (await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDF, at], options)).stdout;
    else if (/\.(docx?|rtf|rtfd|odt|html?|webarchive)$/.test(name)) out = !MAC ? convert(name, at) : (await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', at], options)).stdout;
    else if (name.endsWith('.pptx')) out = (inside(at, /^ppt\/slides\/slide\d+\.xml$/)).map((x, n) => `## Slide ${n + 1}\n${[...x.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map(([p]) => decode([...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''))).filter(Boolean).join('\n')}`).join('\n\n');
    else if (name.endsWith('.xlsx')) {
      const shared = (inside(at, /^xl\/sharedStrings\.xml$/))[0] ?? '';
      const words = [...shared.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decode([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join('')));
      out = (inside(at, /^xl\/worksheets\/sheet\d+\.xml$/)).map((x, n) => `## Sheet ${n + 1}\n${[...x.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) => `| ${[...row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)].map(([, a, c]) => { const v = /<v>([^<]*)<\/v>/.exec(c)?.[1] ?? /<t[^>]*>([^<]*)<\/t>/.exec(c)?.[1] ?? ''; return / t="s"/.test(a) ? words[Number(v)] ?? '' : decode(v); }).join(' | ')} |`).join('\n')}`).join('\n\n');
    }
  } catch (err) { console.error(`Could not read ${path.basename(at)}:`, err.message); }
  out = out.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  return out.length > LIMIT ? `${out.slice(0, LIMIT)}\n\n…` : out;
}
