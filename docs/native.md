# The native macOS app

`mac/` is an AppKit app for macOS 26 that replaces Electron's window, not its editor: the source editor and vim engine run in one web view, the PDF pages in a second, and everything around them is native. Electron stays and ships alongside it. It does what the Electron app does: every command in `src/shared/commands.ts` works in it.

```
brew install xcodegen
mac/build.sh run        # bundles the web part, generates the Xcode project, builds, opens
mac/build.sh test       # Swift unit tests
mac/build.sh release
```

It signs in with, in this order, `TEXDOJO_URL` and `TEXDOJO_TOKEN`, the login typed into Server Login… (kept in the Keychain), or the CLI's (`texdojo login`). Local builds are ad-hoc signed and named "TeX dojo native", so they sit beside the Electron app.

## How it fits together

| Piece | Where |
| --- | --- |
| The editor page: open files, saving, merging a reload, vim keys | `src/web/editor-entry.ts` |
| The bridge, page side and Swift side | `src/web/bridge.ts`, `mac/Sources/Bridge.swift` |
| The PDF page: `PdfPane` and SyncTeX | `src/web/pdf-entry.ts` |
| HTTP, streams, open documents | `mac/Sources/Server.swift`, `Archive.swift` |
| Login and Keychain | `mac/Sources/Login.swift` |
| Builds, the change feed, log and problems, login sheet | `mac/Sources/Preview.swift` |
| The Claude chat: run events folded into a transcript; its controller; the pane | `mac/Sources/Chat.swift`, `Chats.swift`, `ChatView.swift` |
| The chat's text box, with the same vim | `src/web/chat-entry.ts`, `chat.html` |
| Replies as markdown, turns as diffs | `mac/Sources/Markdown.swift`, `Diff.swift` |
| ␣ keys outside the pages, and the overlay | `mac/Sources/Leader.swift` |
| Menus and toolbar, from `docs/layout.json` | `mac/Sources/Layout.swift` |
| One window per document, its panes, tabs and status line | `mac/Sources/DocumentWindow.swift`, `Views.swift` |
| What each command does, files in and out, notifications | `mac/Sources/Commands.swift`, `Files.swift` |
| The home screen, its forms, the server's document calls | `mac/Sources/Home.swift`, `Forms.swift`, `Documents.swift` |
| The sidebar, the palette, comments, history | `mac/Sources/Sidebar.swift`, `Palette.swift`, `Comments.swift`, `History.swift` |
| Classes and specimens; attached folders | `mac/Sources/Classes.swift`, `Volumes.swift` |
| Settings | `mac/Sources/Prefs.swift` |
| Autosave, comment threads and snippet boards, shared with Electron | `src/renderer/autosave.ts`, `comments.ts`, `snippets.ts` |

- The page calls `window.texdojo` with the Electron preload's names and shapes (`connection`, `listDocuments`, `open`, `pull`, `save`). Swift calls `texdojo._emit(channel, payload)`. The token never reaches the page.
- ⌘ keys belong to the menus. Shifted letters must be upper case in a key equivalent, or ⌘N also runs ⌘⇧N.
- The pages never talk to each other; Swift passes a SyncTeX jump, a latched scroll, a selection or the vim registers from one to the other, and moves the keys (first responder, then the page's own focus).
- A build's PDF, SyncTeX and sources go to the PDF page from memory at `texdojo://app/build/<n>/…`, not over the bridge. They are served whole: they are already in memory, and PDF.js is given all the bytes.
- ␣ in a page is read by that page (the vim engine, or `pdf-entry.ts`), which reports what is pending; in a native list or the log, `LeaderKeys` reads it. The overlay and all three use the `leader` table in `docs/layout.json`.
- `Chat.apply` is a port of `applyEvent` in `src/renderer/chat.ts`: change both, and their tests. A run's events stop when it ends, so turns merged or undone later come from `/agent/runs/<id>/turns`.
- The chat is a split view inspector whose divider runs the window's full height, with its own part of the toolbar. ␣c goes to it, or closes it when you are in it; ⌘B opens and closes it.
- Edits reach the server a second after a pause, when the window loses the keys, and on `:w`, ⌘S, closing or ⌘Q. Only `:w` and ⌘S build.
- A new command needs an entry in `commands.ts`, `npm run layout`, and its id in one of the sets at the top of `Commands.swift` with the code beside it; a Swift test fails for one that has none.
- The palette is a panel of its own, so it takes the keys while the window stays the main one. vim's `:` line shows in the same panel without taking them: it is still the editor's.
- The comment threads belong to the editor page, where they move with the text. Servers before the `.texdojo/comments.json` fix refuse them; both apps then save the text without them and say so.

## Keeping both apps

Electron and the native app are both kept, from one copy of the TypeScript.

| Change | Reaches |
| --- | --- |
| `src/vim`, `src/shared`, and from `src/renderer` the editor, PDF pane, comments, snippets and autosave | both |
| `src/main`, and the rest of `src/renderer` (`app.ts`, `home.ts`, `classes.ts`, `chat.ts`, the CSS) | Electron |
| `src/web`, `mac` | native |

- Menus, toolbar, keys and tooltips come from `src/shared/layout.ts` and `commands.ts`. Run `npm run layout` after changing them; a test fails until you do.
- Something only one app needs goes behind its host interface (`SnippetHost`, `AutosaveHost`, the bridge), not behind a check for which app it is.
- What both apps show but build apart (the chat's transcript, home, classes, the palette) has to be changed twice. The Swift file names its Electron counterpart at the top.
- Pull requests run `npm test` and the Electron bundle (`ci.yml`), and the native build and Swift tests when its sources change (`native-release.yml`). The gates below run only by hand: they need a server and a screen.
- One `v*` tag releases both, into one GitHub release. `release.yml` tests, makes the release and adds `TeX-dojo-<version>-arm64-mac.zip`, its blockmap, `latest-mac.yml` and the `.dmg`; `native-release.yml` waits for it and adds `TeX-dojo-native-<version>.zip`. Each app updates only from its own feed, `latest-mac.yml` or the appcast.

## Updates and releases

`.github/workflows/native-release.yml` builds, tests, signs and notarizes the app on pull requests that touch it, and on `v*` tags adds `TeX-dojo-native-<version>.zip` to the release that `release.yml` makes for the Electron app. It then writes `native/appcast.xml` in `lennyitb/texdojo-homepage`, whose `main` is texdojo.lenny.zone. A tag publishes nothing native until the owner has run `mac/setup-updates.sh` once, which makes the update key and the homepage key and stores both as repository secrets.

- Sparkle checks daily and from Check for Updates…. Updates are signed with the update key, and the app's copy of the public half is worked out from the secret at build time. Local builds have none and never check.
- The feed holds the newest full release and the newest test build. Tags with a suffix (`v0.3.0-beta.1`) are test builds: they reach installs that are test builds, or that ran `defaults write zone.lenny.texdojo.native updateChannel test`.
- `mac/gate-update.sh` updates one local build to the next with a throwaway key and a local feed.

## The gates

They drive a debug build with real key events, so it comes to the front while they run. Use a scratch document: all but `--look` and `--scroll` commit to it, and put its text back.

- `mac/gate.sh --build <document>`: types a line, ⌘S builds it, checks the PDF shows it, SyncTeX both ways, the ␣ overlay in both panes, pinch events, a failing build and its problem, and an edit by another client.
- `mac/gate.sh <document>`: saving with `:w` and ⌘S, the menu keys, and ⌘Q saving the last edits.
- `mac/gate.sh --chat <document>`: a Claude session with a small model, which spends a little of the server's Claude credential: a turn with a selection, its diff and PDF, Undo Turn, manual mode and Keep, ⌘., and the chat read again.
- `mac/gate.sh --parity <document>`: the home screen and its keys, autosave, a comment, the palette, the sidebar, history, files dropped and a folder attached, a snippet board, Settings, and a class's specimens (read only).
- `mac/gate.sh --look <document>`: opens it and switches tabs.
- `mac/gate.sh --scroll <document>`: scrolls its PDF and counts late frames.

## WebKit next to Electron

Measured 2026-12-15 on an M4 at 60 Hz with the same page in both engines, two runs each: 300 keys typed into `test/fixtures/lab08/lab08.tex`, and a 13-page lab report scrolled end to end and back at 40 px a frame through `PdfPane`.

| | WebKit | Electron 45 |
| --- | --- | --- |
| Key to painted frame, median / 95th percentile | 9 ms / 12-14 ms | 12 ms / 21-22 ms |
| PDF open, to first pages drawn | 97-115 ms | 57-64 ms |
| Scroll frames over 1.5x the refresh | 62-63 of 858 (7%) at first; 0-7 of 888 in the app now | 0-1 of 858 |
| Longest scroll frame | 95-125 ms at first; 25-76 ms now | 18-82 ms |
| Blank pages seen while scrolling | none | none |

Typing is faster in WebKit. PDF scrolling stuttered because PDF.js draws on software canvases by default, which WebKit copies to the GPU as they come into view; `pdf.ts` asks for GPU canvases in WebKit only (`enableHWA`). Measured in the app with `--scroll` at the same pane width: 64-66 late frames of 888 before, 0-7 in five runs after. Text selection through PDF.js gives the same text in both.

WebKit reports a pinch as gesture events, which `pdf.ts` now handles next to Chromium's ctrl+wheel. The gate sends made-up ones; a real trackpad pinch still needs a try.

Input methods compose in the editor: while one does, the keys are its own, and the text goes in when it is done (`composition` events in `src/renderer/editor.ts`, both apps).
