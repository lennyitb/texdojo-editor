# The native macOS app

`mac/` is an AppKit app for macOS 26 that replaces Electron's window, not its editor: the source editor and vim engine run in one web view, and everything around it is native. Electron stays and ships alongside it. This is stage 1, a spike: it opens, edits, reloads and saves documents. Building, the PDF, Claude, comments and the rest come later, and their menu items are disabled until then.

```
brew install xcodegen
mac/build.sh run        # bundles the web part, generates the Xcode project, builds, opens
mac/build.sh test       # Swift unit tests
mac/build.sh release
```

It signs in with the CLI's login (`texdojo login`) or `TEXDOJO_URL` and `TEXDOJO_TOKEN`. Builds are ad-hoc signed and named "TeX dojo native", so they sit beside the Electron app.

## How it fits together

| Piece | Where |
| --- | --- |
| The editor page: open files, saving, merging a reload, vim keys | `src/web/editor-entry.ts` |
| The bridge, page side and Swift side | `src/web/bridge.ts`, `mac/Sources/Bridge.swift` |
| Login, HTTP, open documents | `mac/Sources/Server.swift`, `Archive.swift` |
| Menus and toolbar, from `docs/layout.json` | `mac/Sources/Layout.swift` |
| One window per document; tabs, status line, lists | `mac/Sources/DocumentWindow.swift`, `Views.swift` |

- The page calls `window.texdojo` with the Electron preload's names and shapes (`connection`, `listDocuments`, `open`, `pull`, `save`). Swift calls `texdojo._emit(channel, payload)`. The token never reaches the page.
- ⌘ keys belong to the menus. Shifted letters must be upper case in a key equivalent, or ⌘N also runs ⌘⇧N.
- Edits reach the server on `:w`, ⌘S, closing the window or ⌘Q. There is no autosave yet.

## The gate

`mac/gate.sh <document>` drives a debug build with real key events: it types a line, saves with `:w`, checks the server has it, saves again with ⌘S, undoes both edits and quits with ⌘Q, then checks the text is as it was. It makes three commits, so use a scratch document. `mac/gate.sh --look <document>` only opens a document and switches tabs.

## WebKit next to Electron

Measured 2026-12-15 on an M4 at 60 Hz with the same page in both engines, two runs each: 300 keys typed into `test/fixtures/lab08/lab08.tex`, and a 13-page lab report scrolled end to end and back at 40 px a frame through `PdfPane`.

| | WebKit | Electron 45 |
| --- | --- | --- |
| Key to painted frame, median / 95th percentile | 9 ms / 12-14 ms | 12 ms / 21-22 ms |
| PDF open, to first pages drawn | 97-115 ms | 57-64 ms |
| Scroll frames over 1.5x the refresh | 62-63 of 858 (7%) | 0-1 of 858 |
| Longest scroll frame | 95-125 ms | 18-82 ms |
| Blank pages seen while scrolling | none | none |

Typing is faster in WebKit. PDF scrolling stutters while pages are drawn, so stage 2 should draw them in smaller steps or further ahead. Text selection through PDF.js gives the same text in both.

Pinch zoom needs work in stage 2: `pdf.ts` listens for the ctrl+wheel events Chromium makes from a pinch, and WebKit has its own gesture events. Pinching and input methods (IME) need hands on a trackpad and keyboard and have not been tried.
