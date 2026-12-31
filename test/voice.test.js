import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { LocalVoice, MODEL, SOURCES } from '../app/voice-local.js';
import { lines } from '../app/pdf-worker.js';
import { textOf } from '../app/extract.js';
import { tight } from '../app/pdf.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiteam-v-')));

test('the speech recognition is downloaded in one piece, whatever happens on the way', async (t) => {
  const good = Buffer.from('0123456789'.repeat(5000));
  const model = [{ name: 'a.onnx', size: good.length, sha256: createHash('sha256').update(good).digest('hex') }];
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push([req.url, req.headers.range ?? '']);
    if (req.url === '/gone/a.onnx') { res.writeHead(404); res.end(); return; }
    if (req.url === '/wrong/a.onnx') { res.writeHead(200); res.end(Buffer.alloc(good.length)); return; }
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(from ? 206 : 200);
    if (req.url === '/breaks/a.onnx' && !from) { res.write(good.subarray(0, 20_000)); setTimeout(() => res.destroy(), 50); return; }
    res.end(good.subarray(from));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const at = (...names) => names.map((n) => `http://127.0.0.1:${server.address().port}/${n}/`);

  const one = new LocalVoice({ dir: temp(), model, china: () => true, sources: at('gone', 'breaks', 'fine') });
  const seen = [];
  one.on('voice', (m) => seen.push(m.download));
  assert.equal(one.ready, false);
  assert.throws(() => one.start('zh-CN'), /downloaded first/);
  await one.download();
  assert.equal(one.ready, true);
  assert.deepEqual(fs.readFileSync(path.join(one.dir, 'a.onnx')), good);
  assert.deepEqual(asked.map(([url]) => url), ['/gone/a.onnx', '/breaks/a.onnx', '/fine/a.onnx']);
  assert.match(asked[2][1], /^bytes=\d+-$/, 'it goes on where the line broke');
  assert.ok(seen.at(-1) === 1 && seen.every((x, i) => i === 0 || x >= seen[i - 1]));

  const two = new LocalVoice({ dir: temp(), model, china: () => true, sources: at('wrong') });
  await assert.rejects(two.download(), /Could not download the speech recognition. The download was damaged/);
  assert.equal(two.ready, false, 'a file with other content is never used');
  assert.throws(() => two.start('xx-XX'), /Unknown language/);
  assert.ok(MODEL.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)) && SOURCES.every((s) => s.startsWith('https://') && s.endsWith('/')));
});

test('a page of a PDF becomes lines and paragraphs', () => {
  const at = (str, x, y, width = 40) => ({ str, transform: [12, 0, 0, 12, x, y], width, height: 12 });
  assert.equal(lines([at('Hello', 10, 700), at('world', 54, 700), at('again', 10, 685), at('第二', 10, 640, 24), at('段', 34, 640, 12)]), 'Hello world\nagain\n\n第二段');
  assert.equal(lines([{ type: 'beginMarkedContent' }]), '');
});

test('the spaces that Windows puts into a scan are taken out', () => {
  assert.equal(tight('医 院 采 购 合 同 12 ， 500 元'), '医院采购合同 12,500 元');
  assert.equal(tight('合计 1 , 234 , 567 . 80 元，共 3 项'), '合计 1,234,567.80 元，共 3 项');
  assert.equal(tight('第 3，500 人；2026 ， 500 人；1, 2, 3'), '第 3，500 人；2026 ， 500 人；1, 2, 3');
});

test('the text of a Chinese PDF is read on every system', { skip: !fs.existsSync('node_modules/pdfjs-dist') }, async () => {
  const text = await textOf(path.resolve('fixtures/text.pdf'));
  assert.match(text, /临床路径优化方案\n第一步：整理数据集。第二步：核对价格 1,200 元。/);
  assert.match(text, /Hello from a PDF with two columns\n\n第二页的内容/);
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'broken.pdf'), 'not a PDF');
  assert.equal(await textOf(path.join(dir, 'broken.pdf')), '');
});

test('a scanned page is read with what the system brings along', { skip: !(process.platform === 'win32' || fs.existsSync('build/native/aiteam-read')) }, async () => {
  const text = await textOf(path.resolve('fixtures/scan.pdf'), { reader: path.resolve('build/native/aiteam-read') });
  assert.match(text, /12,\s?500/);
  if (process.platform === 'darwin' || process.env.SMOKE_CHINESE) assert.match(text, /扫描件.*医院采购合同/s);
});
