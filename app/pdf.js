// The text of PDF files, on every system. Pages that are only pictures, such as scans, go to the text recognition that
// macOS and Windows bring along. Nothing leaves this computer.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WINDOWS } from './platform.js';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const SCANS = 40; // recognising takes a second or two for each page
const FEW = 12; // a page number or a stamp is not the text of a page
const CJK = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}，。、；：？！（）“”]';
/** Windows puts a space between Chinese characters, and takes numbers such as 12,500.00 apart. */
export const tight = (s) => s.replace(new RegExp(`(?<=${CJK}) (?=${CJK})`, 'gu'), '')
  .replace(/(?<![\d.,，])\d{1,3}(?: ?[,，] ?\d{3})+(?!\d)(?: ?[.．] ?\d{1,2}(?!\d))?/g, (n) => (/\s/.test(n) ? n.replace(/，/g, ',').replace(/．/g, '.').replace(/ /g, '') : n));

async function scan(at, pages, reader) {
  if (WINDOWS) {
    const script = Buffer.from(fs.readFileSync(path.join(here, 'read-scan.ps1'), 'utf8'), 'utf16le').toString('base64');
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script], { env: { ...process.env, AITEAM_PDF: at, AITEAM_PAGES: pages.join() }, windowsHide: true, maxBuffer: 20_000_000, timeout: 300_000 });
    return JSON.parse(stdout);
  }
  if (!reader || !fs.existsSync(reader)) return {};
  return JSON.parse((await run(reader, [at, pages.join()], { maxBuffer: 20_000_000, timeout: 300_000 })).stdout);
}

/** `reader` is AIteam's small program for macOS, native/read.swift. */
export async function pdfText(at, { reader } = {}) {
  const { pages } = JSON.parse((await run(process.execPath, [path.join(here, 'pdf-worker.js'), at], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, maxBuffer: 20_000_000, timeout: 120_000 })).stdout);
  const empty = pages.flatMap((text, n) => (text.replace(/\s/g, '').length < FEW ? [n + 1] : [])).slice(0, SCANS);
  if (empty.length) {
    try { for (const [n, text] of Object.entries(await scan(at, empty, reader))) if (text.trim().length > pages[n - 1].length) pages[n - 1] = tight(text.trim()); } catch (err) { console.error(`Could not recognise the pages of ${path.basename(at)}:`, String(err.stderr || err.message).slice(0, 600)); }
  }
  return pages.filter(Boolean).join('\n\n');
}
