// Speaking instead of typing where the system has no recognition that apps may use, which is the case on Windows. The
// recognition runs on this computer, with a model that is downloaded once. No sound leaves it.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { replaceFile } from './platform.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const LANGUAGES = { 'zh-CN': 'zh', 'en-US': 'en', 'yue-CN': 'yue', 'ja-JP': 'ja', 'ko-KR': 'ko' };
/** SenseVoice by Alibaba's FunAudioLLM, in the form for sherpa-onnx. The hash makes every source as good as the other. */
export const MODEL = [
  { name: 'model.int8.onnx', size: 239_233_841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
  { name: 'tokens.txt', size: 315_894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
];
/** The first one is quick in China, the second one elsewhere. */
export const SOURCES = [
  'https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/',
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/',
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/',
];
const QUIET_MS = 20_000; // a source that sends nothing for so long is given up

export class LocalVoice extends EventEmitter {
  /** `china` says which source to try first. */
  constructor({ dir, fetch: get = globalThis.fetch, china = () => false, model = MODEL, sources = SOURCES }) { super(); Object.assign(this, { dir, get, china, model, sources }); }
  get available() { return true; }
  async languages() { return Object.keys(LANGUAGES).map((id) => ({ id, local: true })); }

  /** Files get their name only once they are complete and checked. */
  get ready() { return this.model.every((f) => { try { return fs.statSync(path.join(this.dir, f.name)).size === f.size; } catch { return false; } }); }
  get size() { return this.model.reduce((n, f) => n + f.size, 0); }

  download() {
    this.loading ??= this.fetchAll().finally(() => { this.loading = null; });
    return this.loading;
  }
  cancel() { this.stopped = true; this.quiet?.abort(); }
  async fetchAll() {
    this.stopped = false;
    fs.mkdirSync(this.dir, { recursive: true });
    const [first, ...others] = this.sources;
    const order = this.china() ? this.sources : [...others, first];
    let before = 0;
    for (const f of this.model) {
      const at = path.join(this.dir, f.name);
      if (!(fs.existsSync(at) && fs.statSync(at).size === f.size)) await this.fetchOne(f, at, order, before);
      before += f.size;
    }
  }
  async fetchOne(f, at, order, before) {
    const part = `${at}.part`;
    let problem;
    for (let n = 0; n < order.length * 2; n += 1) { // a line that breaks is picked up again where it was
      if (this.stopped) throw new Error('Cancelled.');
      const quiet = new AbortController();
      this.quiet = quiet;
      let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), QUIET_MS); };
      try {
        alive();
        let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
        if (have > f.size) { fs.rmSync(part); have = 0; }
        if (have < f.size) {
          const res = await this.get(order[n % order.length] + f.name, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: quiet.signal });
          if (!res.ok) throw new Error(`The server answered with ${res.status}.`);
          if (have && res.status !== 206) { fs.rmSync(part); have = 0; }
          const out = fs.openSync(part, 'a');
          try {
            for await (const piece of res.body) {
              alive();
              have += piece.length;
              if (have > f.size) throw new Error('The download is larger than it should be.');
              fs.writeSync(out, piece);
              this.emit('voice', { download: (before + have) / this.size });
            }
          } finally { fs.closeSync(out); }
        }
        const hash = createHash('sha256');
        for await (const piece of fs.createReadStream(part)) hash.update(piece);
        if (fs.statSync(part).size === f.size) {
          if (hash.digest('hex') === f.sha256) { replaceFile(part, at); return; }
          fs.rmSync(part);
          throw new Error('The download was damaged.');
        }
      } catch (err) { problem = err; if (fs.existsSync(part) && fs.statSync(part).size > f.size) fs.rmSync(part); } finally { clearTimeout(timer); }
    }
    throw this.stopped ? new Error('Cancelled.') : new Error(`Could not download the speech recognition. ${problem?.name === 'AbortError' ? 'The connection is too slow.' : problem?.message ?? ''}`.trim());
  }

  start(language) {
    this.stop(true);
    if (!LANGUAGES[language]) throw new Error('Unknown language.');
    if (!this.ready) throw new Error('The speech recognition has to be downloaded first.');
    // Programs outside of Electron cannot read inside the app's archive.
    const pauses = path.join(this.dir, 'pauses.onnx');
    if (!fs.existsSync(pauses)) fs.writeFileSync(pauses, fs.readFileSync(path.join(here, 'speech-pauses.onnx')));
    const child = spawn(process.execPath, [path.join(here, 'voice-worker.js'), this.dir, pauses, LANGUAGES[language]], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.child = child;
    const tell = (m) => { if (this.child === child) this.emit('voice', m); };
    child.on('error', () => tell({ error: 'unavailable' }));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (l) => { try { tell(JSON.parse(l)); } catch { /* a notice of the library */ } });
    child.on('close', () => { tell({ state: 'off' }); if (this.child === child) this.child = null; });
  }
  /** Sound from the window: 16-bit samples at 16,000 Hz. */
  hear(bytes) {
    if (!this.child || !bytes?.byteLength || bytes.byteLength > 1_000_000) return;
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.byteLength - (bytes.byteLength % 2));
    this.child.stdin.write(Buffer.concat([size, Buffer.from(bytes.slice(0, size.readUInt32LE(0)))]));
  }
  /** Lets the last words arrive, unless `now`. */
  stop(now = false) {
    const { child } = this;
    if (!child) return;
    if (now) { this.child = null; child.kill(); return; }
    child.stdin.end(Buffer.alloc(4));
    setTimeout(() => child.kill(), 15_000).unref();
  }
}
