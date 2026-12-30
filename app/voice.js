// Runs the small speech program (native/voice.swift) while the person speaks.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import readline from 'node:readline';

export class Voice extends EventEmitter {
  constructor(bin) { super(); this.bin = bin; }
  get available() { return fs.existsSync(this.bin); }

  /** Languages as [{ id, local }]. `local` ones work without the internet. */
  languages() {
    this.known ??= new Promise((resolve) => { execFile(this.bin, ['locales'], (_, out) => { try { resolve(JSON.parse(out.trim().split('\n').at(-1)).locales); } catch { resolve([]); } }); });
    return this.known;
  }
  start(language) {
    this.stop(true);
    if (!/^[a-zA-Z0-9-]{2,20}$/.test(language)) throw new Error('Unknown language.');
    const child = spawn(this.bin, ['listen', language], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    const tell = (m) => { if (this.child === child) this.emit('voice', m); };
    child.on('error', () => tell({ error: 'unavailable' }));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (l) => { try { tell(JSON.parse(l)); } catch { /* a system notice */ } });
    child.on('close', () => { tell({ state: 'off' }); if (this.child === child) this.child = null; });
  }
  /** Lets the last words arrive, unless `now`. */
  stop(now = false) {
    const { child } = this;
    if (!child) return;
    if (now) { this.child = null; child.kill(); return; }
    child.stdin.write('stop\n');
    setTimeout(() => child.kill(), 4000).unref();
  }
}
