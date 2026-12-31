// Builds the small programs for speech and for scanned pages, for both kinds of Mac. Needs Apple's free command line tools (xcode-select --install).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const out = path.join(here, '..', 'build', 'native');
fs.mkdirSync(out, { recursive: true });
const plist = path.join(out, 'voice.plist');
fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.zqiwei09-prog.aiteam.voice</string><key>CFBundleName</key><string>AIteam</string>
<key>NSMicrophoneUsageDescription</key><string>AIteam writes down what you say while the microphone button is on.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>AIteam turns what you say into text for your message.</string></dict></plist>`);
for (const [name, more] of [['voice', ['-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist]], ['read', []]]) {
  const parts = ['arm64', 'x86_64'].map((arch) => {
    const at = path.join(out, `${name}-${arch}`);
    execFileSync('xcrun', ['swiftc', '-O', '-target', `${arch}-apple-macosx13.0`, path.join(here, `${name}.swift`), '-o', at, ...more], { stdio: 'inherit' });
    return at;
  });
  const both = path.join(out, `aiteam-${name}`);
  execFileSync('lipo', ['-create', ...parts, '-output', both]);
  execFileSync('strip', ['-x', both], { stdio: 'ignore' });
  execFileSync('codesign', ['--force', '--sign', '-', both], { stdio: 'ignore' });
  for (const p of parts) fs.rmSync(p);
  console.log(`Built ${path.relative(process.cwd(), both)}, ${Math.round(fs.statSync(both).size / 1024)} KB`);
}
fs.rmSync(plist);
