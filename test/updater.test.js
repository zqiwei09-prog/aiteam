import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { blocked, newer, readFeed, Updater } from '../app/updater.js';

test('versions are compared by number', () => {
  assert.ok(newer('0.10.0', '0.9.9'));
  assert.ok(!newer('0.2.0', '0.2.0'));
  assert.ok(!newer('0.1.9', '0.2.0'));
});

test('update information is checked field by field', () => {
  const good = { version: '1.2.3', files: { arm64: { name: 'AIteam-1.2.3-arm64.zip', size: 10, sha256: 'a'.repeat(64) } } };
  assert.equal(readFeed(good, 'arm64').version, '1.2.3');
  assert.throws(() => readFeed(good, 'x64'));
  for (const change of [{ name: '../../evil.zip' }, { size: -1 }, { size: 1e12 }, { sha256: 'nope' }]) assert.throws(() => readFeed({ ...good, files: { arm64: { ...good.files.arm64, ...change } } }, 'arm64'));
  assert.throws(() => readFeed({ ...good, version: '1.2.3; rm' }, 'arm64'));
  const windows = { version: '1.2.3', files: { ...good.files, 'win-x64': { name: 'AIteam-1.2.3-win-x64.exe', size: 10, sha256: 'b'.repeat(64) } } };
  assert.equal(readFeed(windows, 'win-x64').name, 'AIteam-1.2.3-win-x64.exe');
  assert.equal(readFeed(windows, 'arm64').name, 'AIteam-1.2.3-arm64.zip');
});

test('a copy that cannot replace itself says why', () => {
  assert.match(blocked(null), /from source/);
  assert.match(blocked('/Volumes/AIteam/AIteam.app', false), /Applications/);
  assert.match(blocked('/private/var/folders/x/AppTranslocation/y/d/AIteam.app', false), /Applications/);
  assert.equal(blocked('C:\\Users\\lin\\AppData\\Local\\Programs\\AIteam', true), null);
});

test('a damaged download is refused and never offered', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-up-'));
  const bundle = path.join(dir, 'AIteam.app');
  fs.mkdirSync(bundle);
  const feed = { version: '9.0.0', files: { arm64: { name: 'AIteam-9.0.0-arm64.zip', size: 4, sha256: 'a'.repeat(64) } } };
  const states = [];
  const u = new Updater({ version: '0.2.0', arch: 'arm64', bundle, dir: path.join(dir, 'update'), script: '', onChange: (s) => states.push(s.state), fetch: async (url) => new Response(url.endsWith('.json') ? JSON.stringify(feed) : 'evil') });
  const quiet = console.error; console.error = () => {};
  await u.check();
  console.error = quiet;
  assert.deepEqual(states, ['checking', 'downloading', 'error']);
  assert.equal(u.install({ reopen: false }), false);
});

test('the install script swaps the app, and restores the old one if that fails', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-in-'));
  const at = (...p) => path.join(dir, ...p);
  const make = (name, text) => { fs.mkdirSync(at(name)); fs.writeFileSync(at(name, 'version'), text); };
  make('AIteam.app', 'old'); make('new.app', 'new');
  const running = spawn('sleep', ['0.5']);
  const install = async (pid, fresh) => (await promisify(execFile)('/bin/sh', ['app/install-update.sh', String(pid), at('AIteam.app'), at(fresh), at('old.app'), 'stay'])).stdout;
  assert.match(await install(running.pid, 'new.app'), /Updated/);
  assert.equal(fs.readFileSync(at('AIteam.app', 'version'), 'utf8'), 'new');
  assert.ok(!fs.existsSync(at('old.app')));
  const gone = spawn('true'); await once(gone, 'exit');
  assert.match(await install(gone.pid, 'missing.app'), /Restoring/);
  assert.equal(fs.readFileSync(at('AIteam.app', 'version'), 'utf8'), 'new');
});
