# Using the editor

## Keys

Leader is Space. In the source pane everything is vim (the engine in `src/vim`, tested
against `nvim --headless`), plus surround, commentary, sneak (`s`), easymotion (`␣␣w`, `␣␣f`…)
and LaTeX text objects (`ie`/`ae` environments, `ic`/`ac` commands, `i$`/`a$` math).

## Windows

Each window holds one document. ⌘⇧N opens a new window on the welcome screen; opening a
document that another window has open brings that window to the front instead. ⌘W closes the
file's tab, then goes to the welcome screen, then closes the window; ⌘⇧W closes the window at
once. ⌘Q saves every window's unsaved work and quits.

## Commands

Every command is in one table, `src/shared/commands.ts`: its ␣ key, its ⌘ key, its ex name and
its long name. The menu and the vim keys come from it, and so does this list (`npm run keys`
rewrites it; a test fails if it is out of date). ␣ keys work in the editor, the PDF, the sidebar
and the chat box's normal mode, except where a command only makes sense in the editor.

<!-- keys:start -->
| Keys | Ex command | Does |
| --- | --- | --- |
| `␣e`, ⌘E | `:Editor` | Go to the editor (from the PDF with text selected: that text, in visual mode) |
| `␣p` | `:Pdf` `:PDF` | Go to the PDF |
| ⌘K | `:Chat` | Go to the Claude chat |
| ⌘N |  | Normal mode (leave insert mode) |
| `␣c` | `:Claude` | Claude sidebar: open and move into it, or close it |
| `␣C` | `:Comments` | Comments sidebar: open and move into it, or close it |
| ⌘B | `:Sidebar` | Show or hide the sidebar |
| ⌘⇧H | `:Home` `:Welcome` | Welcome screen |
| `␣d`, ⌘O | `:Docs` `:Documents` | All documents |
|  | `:New` | New document |
|  | `:NewSnippets` | New snippet document (equations and figures, each its own small page) |
|  | `:Classes thumbs \| list` | Document classes: the explorer of your classes (thumbnails or a list) |
|  | `:NewFromFolder` | New document from a local folder |
|  | `:Rename` | Rename the document (its name and short name) |
| ⌘⇧E | `:Export pdf \| zip \| folder` | Export the PDF |
| `␣P`, ⌘⌥P | `:Print` `:hardcopy` `:ha` | Print the PDF |
|  | `:ExportZip` | Export the source as a zip |
|  | `:ExportFolder` | Export the source to a folder |
| ⌘W |  | Close the tab; with one tab left, go to the welcome screen; there, close the window (⌘⇧W closes it at once) |
|  | `:q` `:quit` `:clo` `:close` `:bd` `:bdelete` | Close the file's tab (! drops unsaved edits) |
| `gt` | `:tabn` `:tabnext` | Next tab (in the editor or the preview; {count}gt goes to tab count) |
| `gT` | `:tabp` `:tabprevious` `:tabN` | Previous tab (in the editor or the preview) |
| `␣b`, ⌘S | `:w` `:write` `:up` `:update` `:wa` `:wall` `:x` `:wq` | Save to the server and build |
|  | `:Build` `:make` | Build without saving |
| `␣r`, ⌘⇧R | `:Reload` `:Pull` `:pull` | Reload the files and PDF from the server (unsaved edits are merged in) |
| `␣j`, ⌘J | `:Highlight` | Highlight the cursor's word in the PDF |
| `␣[` | `:Back` | Back to where the last followed PDF link was clicked |
| `␣]` | `:Forward` | Forward again after going back in the PDF |
| `␣L` | `:Latch` | Scroll latching on or off |
| `␣l`, ⌘L | `:Log` | Build log |
| `␣F` | `:FollowClaude` | Follow Claude: the preview shows Claude's builds and scrolls to the page it looks at (on or off) |
| `␣g` | `:ClaudePage` | Go to the page Claude last looked at |
| `␣h` | `:History` | History |
| `␣q` | `:Problems` `:copen` | Problems list |
| `]q` | `:cn` `:cnext` | Next problem |
| `[q` | `:cp` `:cprevious` | Previous problem |
| `␣n` | `:NewChat` | New Claude chat |
|  | `:Chats` | Past chats of this document (the menu under the chat's title) |
|  | `:RenameChat [title]` | Rename the chat on screen |
| `␣a` | `:Accept` | Accept edits or manual, for the chat on screen |
| `␣R` | `:ReviewResolution` | Review Claude's latest merge of your edits with its clashing turn |
|  | `:UndoResolve` | Undo Claude's latest resolution: your text comes back |
|  | `:Resolve` | Ask Claude (in the chat on screen) to resolve the conflict markers in this file |
|  | `:Ours` | Conflict under the cursor: keep your edits |
|  | `:Theirs` | Conflict under the cursor: keep the server's version |
|  | `:Both` | Conflict under the cursor: keep both, yours first |
| `␣f`, ⌘P | `:Files` | Open a file (palette) |
| `␣:`, ⌘⇧P | `:Commands` | Search commands (palette) |
| ⌘R | `:Goto` | Go to a section, figure, table or label (palette) |
| ⌘; |  | Ex command line |
| `␣o` | `:Outline [files \| outline]` | Outline and files panel (Tab switches between them) |
|  | `:Unwrap` | Join hard-wrapped prose lines in the file (:'<,'>Unwrap for a range or the selection; the PDF stays the same) |
| `␣z` | `:Spell` | Spell mode: step through misspelled words (n N), fix with 1-9, ask Claude with c; :set nospell hides the underlines |
| ⌘F | `:Find` | Find and replace |
|  | `:AddFiles` | Add files to the document |
| `␣x` | `:FileMode` | File mode: rename, delete and make files from the sidebar (r, dd, n, N) |
|  | `:NewFile path` | New file (:NewFile path) |
|  | `:Mkdir path` | New folder (:Mkdir path); it is kept once a file is in it |
|  | `:Move [from] to` `:Mv` | Rename or move the file (:Move to, or :Move from to; folders end in /) |
|  | `:Delete [path]` `:Rm` | Delete the file (:Delete, or :Delete path; :Delete! drops unsaved edits) |
|  | `:UndoFile` | Undo the last rename, delete or new file |
| `␣v`, ⌘⇧O | `:Attach` | Attach a folder read-only |
| `␣m` | `:Comment text` | Comment on the line or selection |
| `]t` | `:NextComment` | Next comment |
| `[t` | `:PrevComment` | Previous comment |
| `␣s` | `:Snippet title` | New snippet after this one (in a document: open its last snippet board) |
| `␣y` | `:CopySnippet` | Copy the snippet's LaTeX |
| `␣Y` | `:CopySnippetImage` | Copy the snippet as an image |
|  | `:ExportSnippet` | Export the snippet as a PDF |
|  | `:SendSnippet document [file]` | Add the snippet to another document |
| `␣S` | `:SnippetThis [board name]` | Try variants of the figure at the cursor on a snippet board (on a board: back to the figure) |
|  | `:Boards` | List the document's snippet boards (pick one to open) |
|  | `:Board name` | Open a snippet board by name |
|  | `:BoardBack` | Back from a snippet board to its figure |
|  | `:Dup [title]` | Duplicate the variant (on a board) |
|  | `:Promote [title]` | Put the variant into the board's figure (! replaces a figure changed since; in a class: ask Claude to make the variant the default) |
|  | `:KeepOnly [title]` | Keep only this variant on the board |
|  | `:DeleteSnippet [title]` | Delete the variant from the board |
|  | `:BoardDelete [name]` | Delete the snippet board (its history keeps it) |
|  | `:EditInPlace` `:Live` | Edit the figure at the cursor in place, with a preview of just that figure that rebuilds in about a second (again: stop) |
|  | `:Variants [n] [what to try]` | Ask Claude for variants of the board's figure (in a class: list its variants) |
|  | `:NextSnippet` | Next snippet |
|  | `:PrevSnippet` | Previous snippet |
|  | `:NewClass [name]` | New document class |
|  | `:LinkClass owner/repo \| url` | Import a class from a GitHub repo and keep it in sync |
|  | `:Specimen [name] \| add name` | Show a specimen of the class in the preview (add: put it in the class's list) |
|  | `:Specimens [all]` | Build all the class's specimens (all: in every variant) |
|  | `:Variant name` | Show the specimen in a variant of the class (:Variants lists them in a class) |
|  | `:Compare` | Compare the specimen's first page in every variant |
|  | `:ClassProblem` | Go to the specimen's first problem in the class |
|  | `:GitHub [owner/repo \| sync \| ours \| theirs \| markers \| unlink]` | The class's GitHub repo: make or link one, sync, or settle a conflict |
|  | `:ClassRelease version` | Tag a release of the class (vX.Y), pushed to GitHub when linked |
|  | `:Class [name [main \| vX.Y \| live]]` | Classes this document uses; with a name, use that class (pinned; ref live follows it) |
|  | `:ClassUpdate [name]` | Move the document's class pins to the newest commit |
|  | `:ClassUsage` | Which documents use this class, at which commit |
| `␣t`, ⌘⇧T | `:Theme light \| dark \| system` | Switch between the light and dark theme |
|  | `:Update` `:CheckUpdates` | Check for updates |
|  | `:Restart` | Restart to install the downloaded update |
| `␣,`, ⌘, | `:Settings` `:Prefs` | Settings |
<!-- keys:end -->

## More keys

| Keys | Does |
| --- | --- |
| In the palette (`␣f` ⌘P) | Search files; start with `>` for commands by name, `@` for the outline, `:` for an ex command. `⌃n`/`⌃p` or ↑/↓ move, Enter picks, Esc closes |
| `:` (or ⌘;) | Vim's command line, shown in the palette with completions: Tab and ⇧Tab cycle them (command names, then arguments such as `:Theme dark` or `:e results.tex`), ↑/↓ walk the history of commands starting with what you typed |
| ⌘Q | Save unsaved files to the server and quit, in one press. Only a failed save asks (Cancel or Quit Without Saving) |
| click TeX dojo | Welcome screen (Esc goes back to the editor) |
| In All documents | `j`/`k`, Enter, `/`, `n` new, `d` duplicate, `A` archive, `F` new from a folder, `.` or ⋯ document menu |
| `f` on the welcome screen | New document from a local folder: copies its source files (not build output or hidden files) and picks the main file |
| `/`, `?` | Find and replace tab: Tab to the replace field, Enter replaces one, ⌘Enter all, Esc cancels |
| click the current file's tab | Files / outline panel (sections, figures, tables, labels with their pages) |
| `j` `k`, `gj` `gk`, `g0` `g$` | `j`/`k` (and ↑ ↓, in insert mode too) move by screen line on wrapped lines and `gj`/`gk` by file line (a count or an operator keeps `j`/`k` on file lines); Settings › j and k swaps them back. `g0`/`g$` go to the screen line's start and end |
| Drag a file tab or a file in the `␣o` panel | Drops a copy in Finder or another app |
| ⌥← ⌥→, ⌘← ⌘→, ⌘↑ ⌘↓, ⌥↑ ⌥↓ | macOS moves (word, line, document, paragraph) in every mode; with ⇧ they select in visual mode |
| ⌥⌫ ⌘⌫, ⌥⌦ ⌘⌦ | Delete a word, or to the line start or end, back or forward |
| Mouse drag | Visual selection; double click a word, triple click a line, shift click extends |
| double-click or ⌘-click in the PDF | Jump to the source word. A double click held down (or dragged) selects words instead |
| select text in the PDF | Drag, double click and hold, triple click. ⌘C or `y` copies it as clean text (lines joined, hyphenation undone, ligatures expanded); Esc clears it |
| select text in the PDF | The editor shows the same source range in visual mode at once, without taking the keys, so the next chat message sends it. The chip over the chat box says when the range is approximate (an end in math, a table or a picture); Claude then also gets the PDF text. A click off the selection or ⎋ drops it from both. In insert mode the editor is left alone and the chat still sends the PDF selection |
| click the PDF selection (or ⌘-click), or `␣e` | The editor takes the keys, with the range still selected (`gv` brings it back later) |
| right-click in the PDF | Look Up, Copy, Copy as LaTeX Source, Show in Editor, Ask Claude About This, Search with Google, Speech |
| click a link in the PDF | Follow it: `\ref`, `\cite` and contents entries jump within the PDF, `\url` and `\href` open in the browser. Back with `␣[`, `⌃o`, `⌘[` or the mouse's back button; forward with `␣]`, `⌃i`, `⌘]`. ⌘-click a link to jump to its source instead |
| ⏎, ⇧⏎ in the chat box | Send; new line. The box is vim: it opens in insert mode, Esc gives normal mode, a second Esc goes back to the source |
| ⌘. (or ⌃C while Claude works) | Stop Claude's current turn. Escape never does |
| Drop files on the window | Copied into the document as one commit. Dropped on a chat, they go into that chat's workspace only. ⌥-drop a folder to attach it instead |
| `attach folder` under Files (`␣o`) | Attach a local folder read-only at `/volumes/<name>` for Claude and builds, as a network drive: nothing is copied up front, and a file is read from this Mac when something opens it. It works while the editor runs, is never committed, and ejects (⏏) when the editor closes |
| `␣␣w` `␣␣b` `␣␣e`, `␣␣j` `␣␣k`, `␣␣f`/`F`/`t`/`T`/`s` + a character | Easymotion: labels on the visible targets, nearest first; type a label to jump (also after an operator, `d␣␣w`). The letters are a setting (Settings › Jump label letters, default `aoeuidhtnspyfgcrlqjkxbmwvz`) |
| In Settings | `j`/`k` move, `h`/`l` change, Enter edits text, Esc goes back |

**Autosave.** Edits reach the server a second after you pause (two while typing, at least every
15 s), and at once when you leave the text (`␣c`, `␣p`…), switch files or documents, the window
loses focus, or you send Claude a message. Autosaves fold into one rolling commit, so the history
stays readable; `:w` still saves and builds. `:set noautosave` turns it off for one document, and
Settings › Autosave for all. A file with conflict markers from a reload waits until they're gone:
`:Ours`, `:Theirs` and `:Both` keep a side of the conflict under the cursor, `:Resolve` asks Claude.

Comments are saved in `.texdojo/comments.json` along with the text. Each Claude chat is its own
session and branch on the server; accept edits merges each turn into main and pulls it, manual
keeps turns on the chat's branch. A file tab marked ✎ is one a running turn is writing to. If you
both change the same lines, Claude resolves the clash right after its turn, keeping your text where
the two disagree; the chat shows a Resolution card. `␣R` reviews what it changed in your text, and
Undo resolution (`:UndoResolve`) puts your text back.

In the PDF: `j` `k`, `⌃d` `⌃u`, `J` `K` by page, `gg` `G`, `+` `-` `0` zoom.
