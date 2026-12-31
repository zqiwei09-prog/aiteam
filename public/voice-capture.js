// Runs next to the microphone and passes the sound on in pieces of a tenth of a second, as 16-bit samples.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Int16Array(1600); this.at = 0; }
  process([[sound]]) {
    for (const x of sound ?? []) {
      this.piece[this.at] = Math.max(-1, Math.min(1, x)) * 32767;
      this.at += 1;
      if (this.at === this.piece.length) { this.port.postMessage(this.piece.slice().buffer); this.at = 0; }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
