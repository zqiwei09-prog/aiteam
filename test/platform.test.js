import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WINDOWS, command, endAll, findProgram, localName, markForeign, opensSafely, powershell, start, windowsPath } from '../app/platform.js';
import { rulePath } from '../app/drivers.js';
import { setLanguage, setPlatform, keysHere, t, tError } from '../public/i18n.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-w-')));
const shim = (at) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${at}" %*\r\n`;

test('programs that npm installed on Windows are started directly, so messages arrive whole', async () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
  const script = path.join(dir, 'node_modules', 'x', 'cli.js');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  fs.writeFileSync(path.join(dir, 'x.cmd'), shim('node_modules\\x\\cli.js'));
  fs.writeFileSync(path.join(dir, 'x'), '#!/bin/sh'); // for other systems
  const node = path.join(dir, 'node.exe');
  fs.writeFileSync(node, '');
  assert.equal(findProgram('x', { Path: dir }, [], true), path.join(dir, 'x.cmd'));
  const words = 'Say "hi" & del %PATH%\nSecond line 中文';
  assert.deepEqual(command(path.join(dir, 'x.cmd'), [words], { windows: true, env: {} }), [node, [script, words]]);
  fs.writeFileSync(path.join(dir, 'broken.cmd'), 'echo hello');
  assert.throws(() => command(path.join(dir, 'broken.cmd'), [], { windows: true }), /cannot start this program/);
  if (!WINDOWS) return;
  fs.rmSync(node);
  const child = start(path.join(dir, 'x.cmd'), [words], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  for await (const part of child.stdout) out += part;
  assert.deepEqual(JSON.parse(out), [words]);
});

test('a program is ended together with what it started', async () => {
  const child = start(process.execPath, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)`], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
  const inner = Number(await new Promise((r) => child.stdout.once('data', (d) => r(String(d).trim()))));
  const alive = () => { try { process.kill(inner, 0); return true; } catch { return false; } };
  assert.ok(alive());
  const over = new Promise((r) => child.once('close', r));
  endAll(child.pid);
  await over;
  for (let n = 0; n < 40 && alive(); n += 1) await new Promise((r) => setTimeout(r, 50));
  assert.ok(!alive());
});

test('names and paths from a Mac fit on Windows', () => {
  assert.equal(localName('Offer: final?.docx', true), 'Offer_ final_.docx');
  assert.equal(localName('a/con.txt/b. ', true), 'a/_con.txt/b');
  assert.equal(localName('Offer: final?.docx', false), 'Offer: final?.docx');
  assert.equal(rulePath('/Users/lin/Docs'), '//Users/lin/Docs');
  assert.equal(rulePath('C:\\Users\\lin\\Docs'), '//c/Users/lin/Docs');
  for (const ok of ['a.pdf', 'Plan.DOCX', 'x.png']) assert.ok(opensSafely(ok), ok);
  for (const no of ['a.exe', 'a.bat', 'a.docm', 'a.html', 'a.js', 'a.lnk', 'a.pdf.scr', 'a']) assert.ok(!opensSafely(no), no);
  assert.equal(powershell('x')[0], 'powershell.exe');
});

test('on other systems the interface speaks of computers and of keys that are there', () => {
  try {
    setPlatform('win32');
    setLanguage('en');
    assert.equal(t`${'Kimi'} is not on this Mac yet.`, 'Kimi is not on this computer yet.');
    assert.equal(tError('It was opened on a Mac by Lin'), 'It was opened on a Mac by Lin', 'what people and agents write stays as it is');
    assert.equal(keysHere('⌘ K'), 'Ctrl K');
    assert.equal(keysHere('⌘N'), 'Ctrl+N');
    setLanguage('zh');
    assert.equal(t('Agents on this Mac'), '这台电脑上的智能体');
    assert.equal(tError('Claude Code is not installed on this Mac yet.').includes('Mac'), false);
    setPlatform('darwin');
    assert.equal(t('Agents on this Mac'), '这台 Mac 上的智能体');
  } finally { setPlatform('darwin'); setLanguage('en'); }
});

test('on Windows: the search path is read fresh, and foreign files are marked', { skip: !WINDOWS }, async () => {
  const found = await windowsPath();
  assert.match(found, /system32/i);
  assert.doesNotMatch(found, /%SystemRoot%/i);
  assert.ok(findProgram('node', { PATH: found }));
  const at = path.join(temp(), 'a.txt');
  fs.writeFileSync(at, 'x');
  await markForeign(at);
  assert.match(fs.readFileSync(`${at}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
});
