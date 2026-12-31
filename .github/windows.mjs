// npm installs the network library only for the system it runs on. This adds the one for Windows, so it can be built anywhere.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { dependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
execFileSync('npm', ['install', '--no-save', '--force', '--no-audit', '--no-fund', '--loglevel=error', `@number0/iroh-win32-x64-msvc@${dependencies['@number0/iroh']}`], { stdio: 'inherit', shell: process.platform === 'win32' });
