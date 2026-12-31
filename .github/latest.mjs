// Writes dist/latest.json, which installed copies read to find updates. app/updater.js checks every field.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const files = Object.fromEntries(['arm64', 'x64', 'win-x64'].map((arch) => {
  const name = `AIteam-${version}-${arch}.${arch.startsWith('win') ? 'exe' : 'zip'}`;
  const data = fs.readFileSync(`dist/${name}`);
  return [arch, { name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }];
}));
fs.writeFileSync('dist/latest.json', `${JSON.stringify({ version, files }, null, 2)}\n`);
