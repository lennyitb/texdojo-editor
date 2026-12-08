# TeX dojo editor

Desktop client for a [TeX dojo](https://github.com/lennyitb/texdojo) server: a vim editor with
our own engine, a PDF.js viewer with accurate SyncTeX, and a Claude panel for server-side agent
sessions. Documents always come from the server; nothing is kept on disk.

## Run

```
npm install
npm start
```

The app signs in with the CLI's login (`texdojo login`, read from
`~/Library/Application Support/texdojo/login.toml`), or asks for a server and token and keeps
them in the system keychain. `TEXDOJO_URL` and `TEXDOJO_TOKEN` override both.

## Keys

Leader is Space. In the source pane everything is vim (the engine in `src/vim`, tested
against `nvim --headless`), plus surround, commentary, sneak (`s`), easymotion (`␣␣w`, `␣␣f`…)
and LaTeX text objects (`ie`/`ae` environments, `ic`/`ac` commands, `i$`/`a$` math).

| Keys | Does |
| --- | --- |
| `:w`, `␣b`, ⌘S | Save to the server (one commit) and build |
| ⌘Q | Save unsaved files to the server and quit, in one press. Only a failed save asks (Cancel or Quit Without Saving) |
| `:e`, `:pull`, ⌘⇧P | Pull the server's head; unsaved edits are kept |
| `␣w`, ⌘⇧H, click TeX dojo | Welcome screen (Esc goes back to the editor) |
| `␣d`, ⌘O | All documents, full screen (`j`/`k`, Enter, `/`, `n` new, `d` duplicate, `A` archive) |
| ⌘N, `:New` | New document |
| ⌘⇧N, `f` on the welcome screen, `F` in All documents | New document from a local folder: copies its source files (not build output or hidden files) and picks the main file |
| `/`, `?`, ⌘F | Find and replace tab: Tab to the replace field, Enter replaces one, ⌘Enter all, Esc cancels |
| `␣f` / `␣o`, click the current file's tab | Files / outline panel (sections, figures, tables, labels with their pages) |
| `␣m` | Comment on the line or the visual selection (saved in `.texdojo/comments.json` with `:w`) |
| `]t` `[t`, `␣C` | Next and previous comment, comments panel |
| `gj` `gk`, `g0` `g$` | Move by display line on wrapped lines |
| ⌘⇧E, File › Export, `:Export pdf\|zip\|folder` | Save the PDF, or the source as a zip or a folder, to your disk |
| `.` or ⋯ in All documents | Document menu: open, duplicate, archive, export |
| Drag a file tab or a file in the `␣o` panel | Drops a copy in Finder or another app |
| ⌥← ⌥→, ⌘← ⌘→, ⌘↑ ⌘↓, ⌥↑ ⌥↓ | macOS moves (word, line, document, paragraph) in every mode; with ⇧ they select in visual mode |
| ⌥⌫ ⌘⌫, ⌥⌦ ⌘⌦ | Delete a word, or to the line start or end, back or forward |
| Mouse drag | Visual selection; double click a word, triple click a line, shift click extends |
| `␣j` | Show the cursor's word in the PDF |
| double-click or ⌘-click in the PDF | Jump to the source word |
| `␣L` | Toggle scroll latching |
| `]q` `[q`, `␣q` | Next and previous problem, problems list |
| `␣l`, `␣h` | Build log, history |
| `␣c` / `␣C`, ⌘J | Claude / comments sidebar: opens it and moves into it; pressed in the sidebar, closes it |
| `␣n` | New Claude chat (each chat is its own session and branch on the server) |
| `␣a` | Accept edits ⇄ manual for the chat on screen. Accept edits merges each turn into main and pulls it; manual keeps turns on the chat's branch |
| ⏎, ⇧⏎ in the chat box | Send; new line. The box is vim: it opens in insert mode, Esc gives normal mode, a second Esc goes back to the source |
| ⌘. (or ⌃C while Claude works) | Stop Claude's current turn. Escape never does |
| Drop files on the window, or File › Add Files… | Copied into the document as one commit. Dropped on a chat, they go into that chat's workspace only. ⌥-drop a folder to attach it instead |
| `␣v`, File › Attach Folder Read-Only…, or `attach folder` under Files (`␣o`) | Attach a local folder read-only at `/volumes/<name>` for Claude and builds. It stays in step while the editor runs, is never committed, and ejects (⏏) when the editor closes |
| `␣e`, `␣p` | Move to the editor / the PDF, from any pane (Esc leaves the chat box for the editor) |
| `␣t`, ⌘⇧T | Switch between the light (paper) and dark (terminal) theme |
| ⌘,, `␣,`, `:Settings` | Settings: theme (light, dark, match system), scroll latching, vimrc. `j`/`k` move, `h`/`l` change, Enter edits text, Esc goes back |

In the PDF: `j` `k`, `⌃d` `⌃u`, `J` `K` by page, `gg` `G`, `+` `-` `0` zoom.

## Release

Push a version tag and GitHub Actions builds `TeX-dojo-<version>-arm64.dmg` on a macOS runner
and attaches it to a GitHub release (`.github/workflows/release.yml`):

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
