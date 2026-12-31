// Turns speech into text on this computer. The app starts this program while the person speaks, sends the sound to its
// standard input, and reads one JSON object from each line, as from native/voice.swift.
// Usage: voice-worker.js <folder with the model> <file that finds pauses> <language>
// Input: frames of a length in bytes (uint32) and that many bytes of 16-bit sound at 16,000 Hz. A length of 0 ends it.
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const RATE = 16_000;
const EVERY = RATE * 0.35; // how much more must have been said before the words on screen are worth a new look
const BEFORE = 512 * 16; // the beginning of a word is quiet, so a little of what came before belongs to it
const [folder, pauses, language] = process.argv.slice(2);
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

let recognizer, vad;
try {
  const { OfflineRecognizer, Vad } = createRequire(import.meta.url)('sherpa-onnx-node');
  const threads = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
  recognizer = new OfflineRecognizer({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { senseVoice: { model: path.join(folder, 'model.int8.onnx'), language, useInverseTextNormalization: 1 }, tokens: path.join(folder, 'tokens.txt'), numThreads: threads, provider: 'cpu', debug: 0 } });
  vad = new Vad({ sileroVad: { model: pauses, threshold: 0.4, minSpeechDuration: 0.2, minSilenceDuration: 0.7, maxSpeechDuration: 18, windowSize: 512 }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 60);
} catch (err) { say({ error: 'unavailable', why: err.message }); process.exit(1); }

const wide = (c) => /[\u2E80-\uFFEF]/.test(c ?? '');
const join = (a, b) => (!a || !b ? a + b : wide(a.at(-1)) || wide(b[0]) ? a + b : `${a} ${b}`);
const words = (samples) => { const s = recognizer.createStream(); s.acceptWaveform({ sampleRate: RATE, samples }); recognizer.decode(s); return recognizer.getResult(s).text.trim(); };

let done = '', looked = 0, loud = 0, size = 0;
const heard = new Float32Array(RATE * 30); // the sentence that is being said, with a little of what came before
const keep = (n) => { const from = Math.max(0, size - n); heard.copyWithin(0, from, size); size -= from; looked = 0; };
/** A sentence is over: it is read once more as a whole. Until then, what is there is read again and again. */
function finish() {
  if (vad.isEmpty()) return;
  while (!vad.isEmpty()) vad.pop();
  done = join(done, words(heard.slice(0, size)));
  keep(0);
  say({ text: done, final: false });
}
function hear(samples) {
  for (let i = 0; i < samples.length; i += 512) {
    const piece = samples.subarray(i, i + 512);
    if (size + 512 > heard.length) keep(BEFORE);
    heard.set(piece, size);
    size += 512;
    vad.acceptWaveform(piece);
    finish();
    if (!vad.isDetected() && size > BEFORE + 512) keep(BEFORE);
  }
  if (vad.isDetected() && size - looked >= EVERY) { looked = size; say({ text: join(done, words(heard.slice(0, size))), final: false }); }
  let sum = 0;
  for (const x of samples) sum += x * x;
  const level = Math.min(1, Math.sqrt(sum / Math.max(1, samples.length)) * 9);
  if (Math.abs(level - loud) > 0.02) { loud = level; say({ level }); }
}

say({ state: 'listening', local: true });
let left = Buffer.alloc(0), rest = new Float32Array(0);
for await (const part of process.stdin) {
  left = Buffer.concat([left, part]);
  while (left.length >= 4 && left.length >= 4 + left.readUInt32LE(0)) {
    const bytes = left.readUInt32LE(0);
    if (bytes === 0) { vad.flush(); finish(); say({ text: done, final: true }); await new Promise((r) => process.stdout.write('', r)); process.exit(0); }
    const samples = new Float32Array(rest.length + bytes / 2);
    samples.set(rest);
    for (let i = 0; i < bytes / 2; i += 1) samples[rest.length + i] = left.readInt16LE(4 + i * 2) / 32768;
    left = left.subarray(4 + bytes);
    const whole = samples.length - (samples.length % 512); // the search for pauses wants pieces of this size
    rest = samples.slice(whole);
    if (whole) hear(samples.subarray(0, whole));
  }
}
process.exit(0);
