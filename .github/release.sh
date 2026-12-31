#!/bin/bash
# Builds the installers and publishes them. Signs and notarizes when the Apple secrets are set.
set -euo pipefail

notes="$RUNNER_TEMP/notes.md"
cp .github/release-notes.md "$notes"

if [ -n "${MAC_CERTIFICATE:-}" ]; then
  key="$RUNNER_TEMP/notary.p8"
  trap 'rm -f "$key"' EXIT
  (umask 077 && printf '%s\n' "${APPLE_API_KEY_P8:?Add the APPLE_API_KEY_P8 secret}" > "$key")
  CSC_LINK="$MAC_CERTIFICATE" CSC_KEY_PASSWORD="${MAC_CERTIFICATE_PASSWORD:-}" APPLE_API_KEY="$key" npm run dist
  # Never publish an app that claims to be signed but that macOS would still block.
  for app in dist/mac*/AIteam.app; do
    codesign --verify --deep --strict "$app"
    xcrun stapler validate "$app"
    spctl --assess --type execute --verbose "$app"
  done
else
  echo "::warning::No Apple certificate, so this release is unsigned."
  env -u APPLE_API_KEY_ID -u APPLE_API_ISSUER npm run dist
  cat .github/release-notes-unsigned.md >> "$notes"
fi

mv from-windows/dist/AIteam-*-win-x64.exe dist/
node .github/latest.mjs
(cd dist && shasum -a 256 *.dmg *.zip *.exe > SHA256SUMS.txt)
gh release create "$TAG" dist/*.dmg dist/*.zip dist/*.exe dist/latest.json dist/SHA256SUMS.txt --target "$GITHUB_SHA" --title "AIteam ${TAG#v}" --notes-file "$notes"
