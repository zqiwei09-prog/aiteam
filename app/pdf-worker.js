// Reads the text of one PDF and writes it to standard output. It runs as a program of its own, so a damaged or hostile
// file cannot disturb the app, and one that takes forever can be ended.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const LIMIT = 70_000; // a little more than a page of the knowledge base can hold

/** Puts the pieces of a page together the way a person reads them: words, lines, paragraphs. */
export function lines(items) {
  let out = '', last = null;
  for (const i of items) {
    if (i.str === undefined) continue;
    const height = Math.abs(i.transform[3]) || i.height || 10, x = i.transform[4], y = i.transform[5];
    if (last && i.str) {
      const down = last.y - y;
      if (Math.abs(down) > height * 0.5) out = `${out.trimEnd()}${down > height * 2.2 || down < -height ? '\n\n' : '\n'}`;
      else if (x - last.end > height * 0.18 && !/\s$/.test(out) && !/^\s/.test(i.str)) out += x - last.end > height * 2 ? '  ' : ' ';
    }
    out += i.str;
    if (i.str) last = { y, end: x + i.width };
    if (i.hasEOL && !out.endsWith('\n')) { out += '\n'; last = i.str ? { ...last } : last; }
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

if (process.argv[2] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  for (const x of ['log', 'warn', 'info']) console[x] = () => {}; // the answer is all that may appear there
  const { getDocument, GlobalWorkerOptions, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc = import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'); // the installer leaves the long version out
  const home = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const folder = (name) => `${path.join(home, name).replaceAll('\\', '/')}/`;
  const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(process.argv[2])), cMapUrl: folder('cmaps'), cMapPacked: true, standardFontDataUrl: folder('standard_fonts'), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: VerbosityLevel.ERRORS }).promise;
  let size = 0;
  const pages = [];
  for (let n = 1; n <= doc.numPages && size < LIMIT; n += 1) {
    const page = await doc.getPage(n);
    const text = lines((await page.getTextContent()).items);
    pages.push(text);
    size += text.length;
    page.cleanup();
  }
  process.stdout.write(JSON.stringify({ pages, count: doc.numPages }), () => process.exit(0));
}
