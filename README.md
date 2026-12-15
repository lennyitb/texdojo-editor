# TeX dojo editor

A Mac LaTeX editor for a [TeX dojo](https://github.com/lennyitb/texdojo) server, its other half. Documents live on the server; the editor keeps nothing on disk.

![The way of the TeX dojo: server and editor as yin and yang](docs/img/yinyang.svg)

- **SyncTeX that actually works.** Double-click a word in the PDF and land on its line. LuaLaTeX's SyncTeX data is only trustworthy in its word-space records, so that is all the editor reads: on a real lab report that put 94% of clicks on the exact line, against 32% for LaTeX Workshop. Forward search highlights the word, and the two panes can scroll latched together.
- **Tools built to work with each other.** Vim (our own engine, tested against neovim, with easymotion, sneak, surround and commentary), the PDF, the Claude chat, comments and snippet boards share one Space-led keymap and one command table, so every command has a ␣ key, a ⌘ key and an ex name, in every pane. Claude's turns, your autosaves and the builds all land in the same git history on the server.

Building your own TeX editor? Borrow any idea here you like.

## Run

```
npm install
npm start
```

It signs in with the CLI's login (`texdojo login`), or asks for a server and token and keeps them in the keychain. Releases are signed DMGs on the [releases page](https://github.com/lennyitb/texdojo-editor/releases), and the app updates itself.

- [Using the editor](docs/usage.md): every key and command, autosave, Claude chats, comments
- [Development](docs/development.md): releases, signing, tests
- [The native macOS app](docs/native.md): building it, how it fits together, what it does so far
