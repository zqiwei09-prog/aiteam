// Packaging settings. With an Apple certificate (CSC_LINK) the app is signed and notarized.
// Without one, contributors still get a working build that macOS blocks the first time.
const notary = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
const signed = Boolean(process.env.CSC_LINK);

if (signed) {
  // The packager only warns about these, which would publish an app that macOS still blocks.
  const missing = ['CSC_KEY_PASSWORD', ...notary].filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Signing needs these as well: ${missing.join(', ')}`);
}

module.exports = {
  appId: 'io.github.zqiwei09-prog.aiteam',
  productName: 'AIteam',
  copyright: 'Apache 2.0',
  files: ['app', 'bin', 'src', 'public', '!node_modules/@number0/iroh/{src,test,Cargo.toml,build.rs}',
    '!node_modules/node-pty/{src,deps,scripts,third_party,binding.gyp}', '!node_modules/node-pty/build', '!node_modules/@napi-rs/**', '!node_modules/pdfjs-dist/{build,web,types,image_decoders,iccs,wasm}/**', '!node_modules/pdfjs-dist/legacy/{web,image_decoders}/**',
    '!node_modules/pdfjs-dist/legacy/build/{*.map,pdf.mjs,pdf.worker.mjs,pdf.sandbox*,pdf.renderer.mjs}'],
  artifactName: 'AIteam-${version}-${arch}.${ext}',
  protocols: [{ name: 'AIteam invitation', schemes: ['aiteam'] }],
  asarUnpack: ['node_modules/@number0/**', 'node_modules/node-pty/**', 'node_modules/sherpa-onnx-*/**'],
  forceCodeSigning: signed,
  mac: {
    category: 'public.app-category.productivity',
    icon: 'build/icon.png',
    electronLanguages: ['en', 'zh_CN'],
    files: ['!node_modules/node-pty/prebuilds/win32-*/**', '!node_modules/@number0/iroh-win32-*/**', '!app/{tray,waiting}.png', '!app/{voice-worker.js,speech-pauses.onnx,read-scan.ps1}', '!node_modules/sherpa-onnx-*/**'],
    extraResources: [{ from: 'build/native/aiteam-voice', to: 'aiteam-voice' }, { from: 'build/native/aiteam-read', to: 'aiteam-read' }, { from: 'build/InfoPlist.zh.strings', to: 'zh_CN.lproj/InfoPlist.strings' }],
    // People download the dmg. Installed copies update themselves from the zip.
    target: ['dmg', 'zip'].map((target) => ({ target, arch: ['arm64', 'x64'] })),
    extendInfo: { NSLocalNetworkUsageDescription: 'AIteam connects teammates and their agents on your network.', NSMicrophoneUsageDescription: 'AIteam writes down what you say while the microphone button is on.', NSSpeechRecognitionUsageDescription: 'AIteam turns what you say into text for your message.' },
    ...(signed
      ? { hardenedRuntime: true, notarize: true, entitlements: 'build/entitlements.plist', entitlementsInherit: 'build/entitlements.plist' }
      : { identity: '-', hardenedRuntime: false, notarize: false }),
  },
  // Installs for one person, without administrator rights, so AIteam can also update itself.
  win: {
    icon: 'build/icon.png',
    electronLanguages: ['en-US', 'zh-CN'],
    files: ['!node_modules/node-pty/prebuilds/{darwin-*,win32-arm64}/**', '!node_modules/@number0/iroh-{darwin,linux}-*/**', '!node_modules/sherpa-onnx-{darwin,linux}-*/**', '!app/trayTemplate*.png'],
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: 'AIteam-${version}-win-${arch}.${ext}',
  },
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, installerLanguages: ['en_US', 'zh_CN'] },
  dmg: {
    title: 'AIteam',
    window: { width: 560, height: 360 },
    contents: [{ x: 150, y: 170 }, { x: 410, y: 170, type: 'link', path: '/Applications' }],
  },
};
