// npm installs the network library only for this machine's chip. The Mac app is built for both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { dependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const packages = ['arm64', 'x64'].map((arch) => `@number0/iroh-darwin-${arch}@${dependencies['@number0/iroh']}`);
execFileSync('npm', ['install', '--no-save', '--force', '--no-audit', '--no-fund', '--loglevel=error', ...packages], { stdio: 'inherit' });

// npm drops the execute permission of the helper that starts terminals.
for (const arch of ['arm64', 'x64']) fs.chmodSync(`node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`, 0o755);
