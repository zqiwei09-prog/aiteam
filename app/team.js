// The app's own line to a team's server, for whatever happens without a window: listening for work and moving files.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const QUIET_MS = 25_000; // the server says something every 8 seconds
const RETRY_MS = 3_000;

export async function call(team, side, action, body, token = team.token) {
  const res = await fetch(`${team.url}/api/${side}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}

/** Sends one file. `about` is { brief, name, kind, run }. */
export async function upload(team, at, about, token = team.token) {
  const query = new URLSearchParams(Object.entries(about).filter(([, v]) => v));
  const res = await fetch(`${team.url}/api/file?${query}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Length': String(fs.statSync(at).size) }, body: Readable.toWeb(fs.createReadStream(at)), duplex: 'half', signal: AbortSignal.timeout(10 * 60_000) });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}

/** Sends something for the library, which refers to it by the hash of its content. */
export async function uploadLoose(team, bytes, name) {
  const res = await fetch(`${team.url}/api/file?${new URLSearchParams({ name })}`, { method: 'POST', headers: { Authorization: `Bearer ${team.token}` }, body: bytes, signal: AbortSignal.timeout(5 * 60_000) });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}

/** Tells macOS that a file came from another computer, so it asks before running a program in it. */
const mark = (at) => new Promise((resolve) => { if (process.platform === 'darwin') execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};AIteam;`, at], () => resolve()); else resolve(); });

/** Fetches a file. It appears under its name only once it is complete. */
export async function download(team, id, to, { mark: foreign = true } = {}) {
  const res = await fetch(`${team.url}/api/file/${id}`, { headers: { Authorization: `Bearer ${team.token}` }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error((await res.json()).error);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const part = `${to}.part-${process.pid}`;
  try { await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part)); if (foreign) await mark(part); fs.renameSync(part, to); } finally { fs.rmSync(part, { force: true }); }
}

/** Follows a team's state until stopped, reconnecting as needed. */
export function follow(team, onState) {
  let stopped = false, current;
  (async () => {
    while (!stopped) {
      current = new AbortController();
      let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => current.abort(), QUIET_MS); };
      try {
        alive();
        const res = await fetch(`${team.url}/api/events?background&changes`, { headers: { Authorization: `Bearer ${team.token}` }, signal: current.signal });
        if (res.status === 401) return; // no longer part of this team
        if (!res.ok) throw new Error('not ready');
        let text = '', view = {};
        for await (const piece of res.body.pipeThrough(new TextDecoderStream())) {
          alive();
          text += piece;
          const parts = text.split('\n\n');
          text = parts.pop();
          const news = parts.filter((p) => p.startsWith('data: ')).map((p) => JSON.parse(p.slice(6)));
          if (news.length && !stopped) { view = Object.assign({}, view, ...news); onState(view); }
        }
      } catch { /* try again */ } finally { clearTimeout(timer); }
      if (!stopped) await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  })();
  return () => { stopped = true; current?.abort(); };
}
