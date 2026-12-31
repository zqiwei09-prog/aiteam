// What differs between macOS and Windows: finding and starting programs, ending them, and files from elsewhere.
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const WINDOWS = process.platform === 'win32';

// ---- this computer ---------------------------------------------------------

/** What the person calls this computer. */
export function computerName() {
  try { if (process.platform === 'darwin') return execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim(); } catch { /* the network name does as well */ }
  return os.hostname().replace(/\.(local|lan|home)$/i, '');
}

// ---- programs --------------------------------------------------------------

/** Windows calls it "Path" and does not mind the case. A copy of the environment does. */
export function withPath(env, value) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const { [key]: now = '', ...rest } = env;
  return { ...rest, PATH: value ?? now };
}
/** The search path as it is now. Installers change it, but a running program only knows the one it was started with. */
export async function windowsPath(env = process.env) {
  const read = async (key) => { try { return /\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec((await run('reg.exe', ['query', key, '/v', 'Path'], { windowsHide: true })).stdout)?.[1].trim() ?? ''; } catch { return ''; } };
  const all = [await read('HKCU\\Environment'), await read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'), withPath(env).PATH].join(';');
  const vars = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  return [...new Set(all.replace(/%([^%;]+)%/g, (whole, k) => vars[k.toUpperCase()] ?? whole).split(';').map((d) => d.trim()).filter(Boolean))].join(';');
}

/** Where a program is, or null. `also` are places that need not be on the search path. */
export function findProgram(name, env, also = [], windows = WINDOWS) {
  const dirs = (withPath(env).PATH ?? '').split(windows ? ';' : ':').filter(Boolean);
  // npm puts a file without an ending next to the .cmd, which is for other systems.
  const names = windows ? ['.exe', '.cmd', '.bat'].map((end) => name + end) : [name];
  return [...dirs.flatMap((d) => names.map((n) => path.join(d, n))), ...also].find((p) => { try { if (!windows) fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}

/**
 * How to start a program with these arguments, as [file, args]. On Windows, npm installs small .cmd files, which only
 * the command line can run. It would cut a message at its first line break and read characters such as & as commands,
 * so the program behind the .cmd file is started directly.
 */
export function command(bin, args = [], { env = process.env, windows = WINDOWS } = {}) {
  if (!windows || !/\.(cmd|bat)$/i.test(bin)) return [bin, args];
  const here = path.dirname(bin);
  const target = [...fs.readFileSync(bin, 'utf8').matchAll(/"((?:%~?dp0%?|%dp0%)[\\/]?[^"%]+\.(?:c?m?js|exe))"/gi)].map((m) => path.join(here, m[1].replace(/^%~?dp0%?[\\/]?/i, '').replace(/\\/g, path.sep))).filter((p) => fs.existsSync(p) && path.basename(p).toLowerCase() !== 'node.exe').at(-1);
  if (!target) throw new Error('AIteam cannot start this program. Install it again with its own installer.');
  if (/\.exe$/i.test(target)) return [target, args];
  const beside = path.join(here, 'node.exe');
  const node = fs.existsSync(beside) ? beside : findProgram('node', env, [], windows);
  if (!node) throw new Error('This agent needs Node.js. Install it from nodejs.org, then try again.');
  return [node, [target, ...args]];
}

/** Starts a program that is ended together with everything it starts itself. */
export const start = (bin, args, { env, ...options }) => { const [file, all] = command(bin, args, { env }); return spawn(file, all, { env, ...options, ...(WINDOWS ? { windowsHide: true } : { detached: true }) }); };
export function endAll(pid, force = false) {
  if (WINDOWS) { execFile('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); return; }
  try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM'); } catch { /* already gone */ }
}

/** A line of PowerShell, as makers give it for their installers. */
export const powershell = (line) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; ${line}; if ($LASTEXITCODE) { exit $LASTEXITCODE }`]];

// ---- files -----------------------------------------------------------------

/** Tells the system that a file came from another computer, so it asks before running a program in it. */
export async function markForeign(at) {
  try {
    if (process.platform === 'darwin') await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};AIteam;`, at]);
    if (WINDOWS) await fs.promises.writeFile(`${at}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  } catch { /* a disk that cannot keep this */ }
}

/** A file name from another system in a form this one accepts. Folders are separated by "/". */
export function localName(name, windows = WINDOWS) {
  if (!windows) return name;
  return name.split('/').map((p) => { const ok = p.replace(/[<>:"|?*\\\u0000-\u001f]/g, '_').replace(/[. ]+$/, ''); return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(ok) || !ok ? `_${ok}` : ok; }).join('/');
}
/** The same name on every system. */
export const slashes = (name) => name.split(path.sep).join('/');

/** Files Windows may open right away. Anything else could be a program, so its folder is shown instead. */
export const opensSafely = (name) => /\.(pdf|docx|xlsx|pptx|odt|ods|odp|rtf|txt|md|csv|tsv|json|log|png|jpe?g|gif|webp|bmp|tiff?|heic|mp3|m4a|wav|flac|mp4|mov|m4v|webm|srt)$/i.test(name);

/** Puts a new version of a file in place. On Windows, a virus scanner can hold on to one for a moment. */
export function replaceFile(from, to) {
  for (let n = 0; ; n += 1) {
    try { fs.renameSync(from, to); return; } catch (err) {
      if (!WINDOWS || n >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
