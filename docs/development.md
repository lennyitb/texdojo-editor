# Development

## Release

Push a version tag and GitHub Actions builds the app on a macOS runner and publishes a GitHub
release (`.github/workflows/release.yml`). The update files (.zip, blockmap, `latest-mac.yml`) go
up first, about a minute after the tag, so **Check for updates** in the app finds the new version
right away. Notarization (2 to 3 minutes at Apple) and `TeX-dojo-<version>-arm64.dmg` follow in
the same run. The same tag adds the native app (`docs/native.md`):

```
git tag v0.2.0 && git push origin v0.2.0
```

`npm run dist` builds the same .dmg locally into `out/`. The icon is `build/icon.svg` (icon B,
torii and sun), rendered to `build/icon.png` and `build/icon.icns` (16 to 1024 px, 1x and 2x).

Signing and notarization turn on when these repository secrets are set; without them the
build is only ad-hoc signed and macOS asks you to allow it on first open (right-click › Open, or System
Settings › Privacy & Security › Open Anyway).

| Secret | What it is |
| --- | --- |
| `MAC_CERT_P12_BASE64` | Your *Developer ID Application* certificate with its private key, exported from Keychain Access as a .p12, then `base64 -i cert.p12 \| pbcopy` |
| `MAC_CERT_PASSWORD` | The password you gave the .p12 on export |
| `APPLE_API_KEY_P8` | An App Store Connect API key (Users and Access › Integrations › Team Keys, Developer access): the whole .p8 file |
| `APPLE_API_KEY_ID` | That key's Key ID |
| `APPLE_API_ISSUER` | The Issuer ID shown above the keys list |

## Tests

`npm test` runs the SyncTeX tests (Lab 08 ground truth) and the vim tests (the neovim oracle
is cached in `test/vim/oracle.json`; delete it to re-run nvim). `node scripts/smoke.mjs <doc>
<outdir>` drives the built app with Playwright against the configured server; it compiles the
document if it has no build yet, and changes nothing on the server.

## Claude chat smoke test

`node scripts/chat-smoke.mjs <doc> <outdir> [folder]` drives the built app against the server
in `TEXDOJO_URL`/`TEXDOJO_TOKEN`: a new chat whose turn merges into main and reaches the
editor, the turn's diff, Undo turn, manual mode and switching back, a file drop, and an
attached folder in the file tree. It runs a few Haiku turns at low effort on the server's
Claude credential.
