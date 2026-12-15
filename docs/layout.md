# Layout: one source for menus, toolbar and bars

`src/shared/layout.ts` says where every command and control sits: the menu bar, the window toolbar (the title bar today), the source and PDF pane bars, the outline/files sidebar, the drawer tabs and the status bar. Commands are named by id from `src/shared/commands.ts`, which still holds each command's name, ␣ key and ⌘ key.

- The Electron app builds its menu from `LAYOUT.menus` (`src/main/main.ts`) and renders the bars from the rest (`src/renderer/chrome.ts`, imported first by `app.ts`; the sidebar in `outline.ts`). `index.html` keeps only the empty hosts.
- The native macOS app reads `docs/layout.json`: the same layout plus every command it names, resolved (title, ␣ key, ⌘ key) and every control's tooltip. Run `npm run layout` after changing either file; a test fails while the JSON is stale.
- The Claude chat pane is not in the layout: the native app designs it separately.

To move a command, change `layout.ts` only. To add one, add it to `commands.ts`, handle it in `app.ts`, then place it in `layout.ts`.

## Rules the tests hold

- Every id in the layout is a real command; a command in a menu has a `title`.
- A command sits in one menu at most.
- Every command with a ⌘ key is in a menu, because a native app's key equivalents live in its menus. ⌘E (editor), ⌘K (chat) and ⌘N (normal mode) are pinned.
- Every toolbar button has an SF Symbol for the native toolbar.

## Roles in the native app

| Role | AppKit |
| --- | --- |
| about | `orderFrontStandardAboutPanel:` |
| services | Services menu (`NSApp.servicesMenu`) |
| hide, hideOthers, unhide | `hide:`, `hideOtherApplications:`, `unhideAllApplications:` |
| quit | `terminate:` (saves every window first: ⌘Q = save and quit) |
| cut, copy, paste, selectAll | `cut:`, `copy:`, `paste:`, `selectAll:` |
| togglefullscreen | `toggleFullScreen:` |
| windowMenu | the standard Window menu (`NSApp.windowsMenu`) |

Specials: `new-window` (⌘⇧N), `close-window` (⌘⇧W), `update` (Check for Updates… or Restart to Update; Sparkle in the native app), `reload` and `devtools` (Electron only).
