// Finds, checks and installs new versions from GitHub Releases. Works with and without an Apple certificate.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const WINDOWS = process.platform === 'win32';
/** The file for a kind of computer. Installed Windows versions run the new installer; on a Mac, the app is swapped. */
const fileFor = (version, kind) => `AIteam-${version}-${kind}.${kind.startsWith('win') ? 'exe' : 'zip'}`;
export const RELEASES = 'https://github.com/zqiwei09-prog/aiteam/releases';
const MAX_BYTES = 600 * 1024 * 1024;

export function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Reads latest.json, refusing anything that is not exactly what our release script writes. */
export function readFeed(feed, arch) {
  const file = feed?.files?.[arch];
  const ok = /^\d+\.\d+\.\d+$/.test(feed?.version ?? '') && file && file.name === fileFor(feed.version, arch)
    && /^[0-9a-f]{64}$/.test(file.sha256 ?? '') && Number.isInteger(file.size) && file.size > 0 && file.size <= MAX_BYTES;
  if (!ok) throw new Error('The update information on GitHub is not valid.');
  return { version: feed.version, ...file };
}

async function teamIdentifier(bundle) {
  const { stderr } = await run('/usr/bin/codesign', ['-dv', bundle]);
  const id = /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1];
  return id && id !== 'not set' ? id : null;
}
const plist = async (bundle, key) => (await run('/usr/bin/plutil', ['-extract', key, 'raw', path.join(bundle, 'Contents/Info.plist')])).stdout.trim();

/** Why this copy cannot replace itself, or null if it can. */
export function blocked(bundle, windows = WINDOWS) {
  if (windows) return bundle ? null : 'This copy runs from source, so it does not update itself.';
  if (!bundle?.endsWith('.app')) return 'This copy runs from source, so it does not update itself.';
  if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) return 'Move AIteam to your Applications folder and open it from there, so it can update itself.';
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); fs.accessSync(bundle, fs.constants.W_OK); } catch { return 'This Mac account may not change the Applications folder. Download the new version from GitHub.'; }
  return null;
}

export class Updater {
  constructor({ version, arch, bundle, dir, script, feed = RELEASES, fetch: get = fetch, onChange }) {
    Object.assign(this, { version, arch, bundle, dir, script, feed, get, onChange });
    this.status = { state: 'none' };
    fs.rmSync(dir, { recursive: true, force: true }); // leftovers of an earlier update; only this class writes here
  }

  set(status) { this.status = status; this.onChange(status); }

  /** Looks for a new version, then downloads and checks it. Safe to call at any time. */
  async check({ quiet = false } = {}) {
    if (['checking', 'downloading', 'ready'].includes(this.status.state)) return;
    this.set({ state: 'checking' });
    try {
      const res = await this.get(`${this.feed}/latest/download/latest.json`, { signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return this.set({ state: 'current' }); // the newest release predates automatic updates
      if (!res.ok) throw new Error(`GitHub answered with ${res.status}.`);
      const next = readFeed(await res.json(), this.arch);
      if (!newer(next.version, this.version)) return this.set({ state: 'current' });
      const reason = blocked(this.bundle);
      if (reason) return this.set({ state: 'manual', version: next.version, message: `Version ${next.version} is out. ${reason}` });
      this.set({ state: 'downloading', version: next.version });
      this.staged = await this.download(next);
      return this.set({ state: 'ready', version: next.version });
    } catch (err) {
      console.error('Update check failed:', err);
      return this.set(quiet ? { state: 'none' } : { state: 'error', message: `Could not get the update: ${err.message}` });
    }
  }

  async download({ version, name, sha256, size }) {
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const zip = path.join(this.dir, name);
    const res = await this.get(`${this.feed}/download/v${version}/${name}`, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!res.ok) throw new Error(`GitHub answered with ${res.status}.`);
    const hash = createHash('sha256');
    let bytes = 0;
    const check = new Transform({ transform(chunk, _, done) { bytes += chunk.length; hash.update(chunk); done(bytes > size ? new Error('The download is larger than announced.') : null, chunk); } });
    await pipeline(Readable.fromWeb(res.body), check, fs.createWriteStream(zip, { mode: 0o600 }));
    if (bytes !== size || hash.digest('hex') !== sha256) throw new Error('The download was damaged.');

    if (WINDOWS) return zip; // its installer replaces this version
    const folder = path.join(this.dir, 'new');
    await run('/usr/bin/ditto', ['-xk', zip, folder]);
    fs.rmSync(zip);
    const app = path.join(folder, 'AIteam.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).catch(() => { throw new Error('The new version is damaged.'); });
    if (await plist(app, 'CFBundleIdentifier') !== await plist(this.bundle, 'CFBundleIdentifier') || await plist(app, 'CFBundleShortVersionString') !== version) throw new Error('The download is not the expected app.');
    // Once a signed version is installed, only versions signed by the same developer may replace it.
    const mine = await teamIdentifier(this.bundle);
    if (mine) {
      if (await teamIdentifier(app) !== mine) throw new Error('The new version is not signed by the same developer.');
      await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
    }
    return app;
  }

  /** Hands over to a small script that swaps the app once this process has ended. */
  install({ reopen }) {
    if (this.status.state !== 'ready') return false;
    if (WINDOWS) {
      spawn(this.staged, ['--updated', '/S', ...(reopen ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
      this.status = { state: 'installing' };
      return true;
    }
    const script = path.join(this.dir, 'install.sh'); // a copy, because the original is inside the app being replaced
    fs.copyFileSync(this.script, script);
    const log = fs.openSync(path.join(path.dirname(this.dir), 'update.log'), 'w', 0o600);
    spawn('/bin/sh', [script, String(process.pid), this.bundle, this.staged, path.join(this.dir, 'old.app'), reopen ? 'open' : 'stay'], { detached: true, stdio: ['ignore', log, log] }).unref();
    this.status = { state: 'installing' };
    return true;
  }
}
