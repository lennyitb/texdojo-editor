// Every app command in one table: its long label (searched with > in the palette), its ex
// names (:Export zip), its key after ␣ (the leader) and its ⌘ key. The renderer installs the
// vim actions and the : commands from it, the key table in docs/usage.md is generated from it
// (`npm run keys`), and layout.ts places commands in the menus and bars, so none of them
// drift. Handlers live in the renderer, by id.

/** Where a ␣ key works: the source editor, the PDF, the sidebar and chat box, or an empty document. */
export type Pane = "source" | "pdf" | "agent" | "empty";

export type Group = "Panes" | "Build" | "Claude" | "Files" | "Comments" | "Problems" | "Documents" | "Snippets" | "Classes" | "View";

export interface CommandDef {
  id: string;
  /** The long name, as in the menu and the > palette. */
  label: string;
  /** A few words for the ␣ overlay, when the title or label's first clause is too long. */
  short?: string;
  group: Group;
  /** Ex names; the first is the one shown. App names start with a capital (vim's are lowercase). */
  ex?: string[];
  /** Usage of the ex arguments, e.g. "pdf | zip | folder". */
  args?: string;
  /** The key after ␣. */
  leader?: string;
  /** Other normal-mode keys in the source editor, e.g. "]t". */
  keys?: string[];
  /** Where the ␣ key works; every pane when left out. */
  panes?: Pane[];
  /** The ␣ key works in visual mode too (with the selection). */
  visual?: boolean;
  /** An Electron accelerator, shown in the menu: "CmdOrCtrl+Shift+O". */
  accel?: string;
  /** The menu item's name (Title Case), for commands that have one. */
  title?: string;
  /** Left out of the > palette and the key table (vim spellings that duplicate another command). */
  hidden?: boolean;
}

export const COMMANDS: CommandDef[] = [
  // panes
  { id: "focus-editor", title: "Editor", label: "Go to the editor (from the PDF with text selected: that text, in visual mode)", group: "Panes", ex: ["Editor"], leader: "e", accel: "CmdOrCtrl+E" },
  { id: "focus-pdf", title: "PDF", label: "Go to the PDF", group: "Panes", ex: ["Pdf", "PDF"], leader: "p" },
  { id: "focus-chat", title: "Claude Chat", label: "Go to the Claude chat", group: "Panes", ex: ["Chat"], accel: "CmdOrCtrl+K" },
  { id: "normal-mode", title: "Normal Mode", label: "Normal mode (leave insert mode)", group: "Panes", accel: "CmdOrCtrl+N" },
  { id: "claude", short: "Claude", title: "Claude Sidebar", label: "Claude sidebar: open and move into it, or close it", group: "Panes", ex: ["Claude"], leader: "c" },
  { id: "comments", short: "Comments", title: "Comments Sidebar", label: "Comments sidebar: open and move into it, or close it", group: "Panes", ex: ["Comments"], leader: "C" },
  { id: "sidebar", title: "Toggle Sidebar", label: "Show or hide the sidebar", group: "Panes", ex: ["Sidebar"], accel: "CmdOrCtrl+B" },

  // documents
  { id: "home", short: "Welcome screen", title: "Home", label: "Welcome screen", group: "Documents", ex: ["Home", "Welcome"], accel: "CmdOrCtrl+Shift+H" },
  { id: "documents", short: "All documents", title: "All Documents", label: "All documents", group: "Documents", ex: ["Docs", "Documents"], leader: "d", accel: "CmdOrCtrl+O" },
  { id: "new-document", title: "New Document…", label: "New document", group: "Documents", ex: ["New"] },
  { id: "new-snippets", title: "New Snippet Document…", label: "New snippet document (equations and figures, each its own small page)", group: "Documents", ex: ["NewSnippets"] },
  { id: "classes", title: "Document Classes…", label: "Document classes: the explorer of your classes (thumbnails or a list)", group: "Classes", ex: ["Classes"], args: "thumbs | list" },
  { id: "new-from-folder", title: "New Document from Folder…", label: "New document from a local folder", group: "Documents", ex: ["NewFromFolder"] },
  { id: "rename-document", title: "Rename Document…", label: "Rename the document (its name and short name)", group: "Documents", ex: ["Rename"] },
  { id: "export-pdf", title: "Export PDF…", label: "Export the PDF", group: "Documents", ex: ["Export"], args: "pdf | zip | folder", accel: "CmdOrCtrl+Shift+E" },
  { id: "print", title: "Print…", label: "Print the PDF", group: "Documents", ex: ["Print", "hardcopy", "ha"], leader: "P", accel: "CmdOrCtrl+Alt+P" },
  { id: "export-zip", title: "Export Source as Zip…", label: "Export the source as a zip", group: "Documents", ex: ["ExportZip"] },
  { id: "export-folder", title: "Export Source to Folder…", label: "Export the source to a folder", group: "Documents", ex: ["ExportFolder"] },
  { id: "close", title: "Close Tab", label: "Close the tab; with one tab left, go to the welcome screen; there, close the window (⌘⇧W closes it at once)", group: "Files", accel: "CmdOrCtrl+W" },
  { id: "close-tab", label: "Close the file's tab (! drops unsaved edits)", group: "Files", ex: ["q", "quit", "clo", "close", "bd", "bdelete"] },
  { id: "next-tab", label: "Next tab (in the editor or the preview; {count}gt goes to tab count)", group: "Files", ex: ["tabn", "tabnext"], keys: ["gt"] },
  { id: "prev-tab", label: "Previous tab (in the editor or the preview)", group: "Files", ex: ["tabp", "tabprevious", "tabN"], keys: ["gT"] },

  // build
  { id: "save-build", short: "Save and build", title: "Save and Build", label: "Save to the server and build", group: "Build", ex: ["w", "write", "up", "update", "wa", "wall", "x", "wq"], leader: "b", accel: "CmdOrCtrl+S" },
  { id: "build", label: "Build without saving", group: "Build", ex: ["Build", "make"] },
  { id: "pull", short: "Reload from server", title: "Reload from Server", label: "Reload the files and PDF from the server (unsaved edits are merged in)", group: "Build", ex: ["Reload", "Pull", "pull"], leader: "r", accel: "CmdOrCtrl+Shift+R" },
  { id: "edit", label: "Open a file, or pull with no name", group: "Build", ex: ["e", "edit"], args: "file", hidden: true },
  { id: "forward-sync", short: "Highlight in PDF", title: "Highlight in PDF", label: "Highlight the cursor's word in the PDF", group: "Build", ex: ["Highlight"], leader: "j", panes: ["source", "pdf", "agent"], accel: "CmdOrCtrl+J" },
  { id: "pdf-back", title: "Back in PDF", label: "Back to where the last followed PDF link was clicked", group: "Build", ex: ["Back"], leader: "[", panes: ["pdf"] },
  { id: "pdf-forward", title: "Forward in PDF", label: "Forward again after going back in the PDF", group: "Build", ex: ["Forward"], leader: "]", panes: ["pdf"] },
  { id: "latch", short: "Scroll latching", title: "Toggle Scroll Latching", label: "Scroll latching on or off", group: "Build", ex: ["Latch"], leader: "L" },
  { id: "log", title: "Build Log", label: "Build log", group: "Build", ex: ["Log"], leader: "l", accel: "CmdOrCtrl+L" },
  { id: "follow-claude", short: "Follow Claude", title: "Follow Claude", label: "Follow Claude: the preview shows Claude's builds and scrolls to the page it looks at (on or off)", group: "Build", ex: ["FollowClaude"], leader: "F" },
  { id: "claude-page", short: "Claude's page", title: "Go to Claude's Page", label: "Go to the page Claude last looked at", group: "Build", ex: ["ClaudePage"], leader: "g" },
  { id: "history", title: "History", label: "History", group: "Build", ex: ["History"], leader: "h" },

  // problems
  { id: "problems", title: "Problems", label: "Problems list", group: "Problems", ex: ["Problems", "copen"], leader: "q" },
  { id: "next-problem", title: "Next Problem", label: "Next problem", group: "Problems", ex: ["cn", "cnext"], keys: ["]q"] },
  { id: "prev-problem", title: "Previous Problem", label: "Previous problem", group: "Problems", ex: ["cp", "cprevious"], keys: ["[q"] },

  // Claude
  { id: "new-chat", short: "New chat", label: "New Claude chat", group: "Claude", ex: ["NewChat"], leader: "n" },
  { id: "chats", label: "Past chats of this document (the menu under the chat's title)", group: "Claude", ex: ["Chats"] },
  { id: "rename-chat", label: "Rename the chat on screen", group: "Claude", ex: ["RenameChat"], args: "[title]" },
  { id: "accept", short: "Accept edits / manual", label: "Accept edits or manual, for the chat on screen", group: "Claude", ex: ["Accept"], leader: "a" },
  { id: "review-resolution", short: "Review Claude's merge", label: "Review Claude's latest merge of your edits with its clashing turn", group: "Claude", ex: ["ReviewResolution"], leader: "R" },
  { id: "undo-resolution", label: "Undo Claude's latest resolution: your text comes back", group: "Claude", ex: ["UndoResolve"] },
  { id: "resolve-with-claude", label: "Ask Claude (in the chat on screen) to resolve the conflict markers in this file", group: "Claude", ex: ["Resolve"], panes: ["source"] },
  { id: "conflict-ours", label: "Conflict under the cursor: keep your edits", group: "Files", ex: ["Ours"], panes: ["source"] },
  { id: "conflict-theirs", label: "Conflict under the cursor: keep the server's version", group: "Files", ex: ["Theirs"], panes: ["source"] },
  { id: "conflict-both", label: "Conflict under the cursor: keep both, yours first", group: "Files", ex: ["Both"], panes: ["source"] },

  // files
  { id: "files", short: "Open file", title: "Open File…", label: "Open a file (palette)", group: "Files", ex: ["Files"], leader: "f", accel: "CmdOrCtrl+P" },
  { id: "palette-commands", short: "Search commands", title: "Commands…", label: "Search commands (palette)", group: "Files", ex: ["Commands"], leader: ":", accel: "CmdOrCtrl+Shift+P" },
  { id: "palette-outline", title: "Go to Section…", label: "Go to a section, figure, table or label (palette)", group: "Files", ex: ["Goto"], accel: "CmdOrCtrl+R" },
  { id: "palette-ex", title: "Ex Command…", label: "Ex command line", group: "Files", accel: "CmdOrCtrl+;" },
  { id: "outline", short: "Outline and files", title: "Outline", label: "Outline and files panel (Tab switches between them)", group: "Files", ex: ["Outline"], args: "[files | outline]", leader: "o" },
  { id: "unwrap", label: "Join hard-wrapped prose lines in the file (:'<,'>Unwrap for a range or the selection; the PDF stays the same)", group: "Files", ex: ["Unwrap"], panes: ["source"] },
  { id: "spell", short: "Spelling", title: "Check Spelling", label: "Spell mode: step through misspelled words (n N), fix with 1-9, ask Claude with c; :set nospell hides the underlines", group: "Files", ex: ["Spell"], leader: "z", panes: ["source"] },
  { id: "find", title: "Find and Replace", label: "Find and replace", group: "Files", ex: ["Find"], accel: "CmdOrCtrl+F" },
  { id: "add-files", title: "Add Files…", label: "Add files to the document", group: "Files", ex: ["AddFiles"] },
  { id: "file-mode", short: "File mode", title: "File Mode", label: "File mode: rename, delete and make files from the sidebar (r, dd, n, N)", group: "Files", ex: ["FileMode"], leader: "x" },
  { id: "new-file", title: "New File…", label: "New file (:NewFile path)", group: "Files", ex: ["NewFile"], args: "path" },
  { id: "new-folder", title: "New Folder…", label: "New folder (:Mkdir path); it is kept once a file is in it", group: "Files", ex: ["Mkdir"], args: "path" },
  { id: "move-file", title: "Rename File…", label: "Rename or move the file (:Move to, or :Move from to; folders end in /)", group: "Files", ex: ["Move", "Mv"], args: "[from] to" },
  { id: "delete-file", title: "Delete File", label: "Delete the file (:Delete, or :Delete path; :Delete! drops unsaved edits)", group: "Files", ex: ["Delete", "Rm"], args: "[path]" },
  { id: "undo-file-op", label: "Undo the last rename, delete or new file", group: "Files", ex: ["UndoFile"] },
  { id: "attach", short: "Attach a folder", title: "Attach Folder Read-Only…", label: "Attach a folder read-only", group: "Files", ex: ["Attach"], leader: "v", accel: "CmdOrCtrl+Shift+O" },

  // comments
  { id: "comment", short: "Comment", label: "Comment on the line or selection", group: "Comments", ex: ["Comment"], args: "text", leader: "m", panes: ["source"], visual: true },
  { id: "next-comment", label: "Next comment", group: "Comments", ex: ["NextComment"], keys: ["]t"] },
  { id: "prev-comment", label: "Previous comment", group: "Comments", ex: ["PrevComment"], keys: ["[t"] },

  // snippets (snippet documents)
  { id: "new-snippet", short: "New snippet / last board", label: "New snippet after this one (in a document: open its last snippet board)", group: "Snippets", ex: ["Snippet"], args: "title", leader: "s", panes: ["source", "pdf"] },
  { id: "copy-snippet", short: "Copy snippet LaTeX", label: "Copy the snippet's LaTeX", group: "Snippets", ex: ["CopySnippet"], leader: "y", panes: ["source", "pdf"] },
  { id: "copy-snippet-image", short: "Copy snippet image", label: "Copy the snippet as an image", group: "Snippets", ex: ["CopySnippetImage"], leader: "Y", panes: ["source", "pdf"] },
  { id: "export-snippet", label: "Export the snippet as a PDF", group: "Snippets", ex: ["ExportSnippet"] },
  { id: "send-snippet", label: "Add the snippet to another document", group: "Snippets", ex: ["SendSnippet"], args: "document [file]" },

  // snippet boards (.snippets/<name>.tex: variants of one figure, inside a document)
  { id: "snippet-this", short: "Snippet board for figure", label: "Try variants of the figure at the cursor on a snippet board (on a board: back to the figure)", group: "Snippets", ex: ["SnippetThis"], args: "[board name]", leader: "S", panes: ["source", "pdf"], visual: true },
  { id: "boards", label: "List the document's snippet boards (pick one to open)", group: "Snippets", ex: ["Boards"] },
  { id: "board", label: "Open a snippet board by name", group: "Snippets", ex: ["Board"], args: "name" },
  { id: "board-back", label: "Back from a snippet board to its figure", group: "Snippets", ex: ["BoardBack"] },
  { id: "dup-snippet", label: "Duplicate the variant (on a board)", group: "Snippets", ex: ["Dup"], args: "[title]" },
  { id: "promote", label: "Put the variant into the board's figure (! replaces a figure changed since; in a class: ask Claude to make the variant the default)", group: "Snippets", ex: ["Promote"], args: "[title]" },
  { id: "keep-only", label: "Keep only this variant on the board", group: "Snippets", ex: ["KeepOnly"], args: "[title]" },
  { id: "delete-snippet", label: "Delete the variant from the board", group: "Snippets", ex: ["DeleteSnippet"], args: "[title]" },
  { id: "board-delete", label: "Delete the snippet board (its history keeps it)", group: "Snippets", ex: ["BoardDelete"], args: "[name]" },
  { id: "edit-in-place", short: "Edit figure in place", label: "Edit the figure at the cursor in place, with a preview of just that figure that rebuilds in about a second (again: stop)", group: "Snippets", ex: ["EditInPlace", "Live"], panes: ["source"] },
  { id: "variants", label: "Ask Claude for variants of the board's figure (in a class: list its variants)", group: "Snippets", ex: ["Variants"], args: "[n] [what to try]" },
  { id: "next-snippet", label: "Next snippet", group: "Snippets", ex: ["NextSnippet"] },
  { id: "prev-snippet", label: "Previous snippet", group: "Snippets", ex: ["PrevSnippet"] },

  // document classes (class documents: NAME.cls tried out on specimens)
  { id: "new-class", title: "New Document Class…", label: "New document class", group: "Classes", ex: ["NewClass"], args: "[name]" },
  { id: "link-class", label: "Import a class from a GitHub repo and keep it in sync", group: "Classes", ex: ["LinkClass"], args: "owner/repo | url" },
  { id: "specimen", label: "Show a specimen of the class in the preview (add: put it in the class's list)", group: "Classes", ex: ["Specimen"], args: "[name] | add name" },
  { id: "build-specimens", label: "Build all the class's specimens (all: in every variant)", group: "Classes", ex: ["Specimens"], args: "[all]" },
  { id: "class-variant", label: "Show the specimen in a variant of the class (:Variants lists them in a class)", group: "Classes", ex: ["Variant"], args: "name" },
  { id: "compare", label: "Compare the specimen's first page in every variant", group: "Classes", ex: ["Compare"] },
  { id: "class-problem", label: "Go to the specimen's first problem in the class", group: "Classes", ex: ["ClassProblem"] },
  { id: "class-github", label: "The class's GitHub repo: make or link one, sync, or settle a conflict", group: "Classes", ex: ["GitHub"], args: "[owner/repo | sync | ours | theirs | markers | unlink]" },
  { id: "class-release", label: "Tag a release of the class (vX.Y), pushed to GitHub when linked", group: "Classes", ex: ["ClassRelease"], args: "version" },
  { id: "use-class", label: "Classes this document uses; with a name, use that class (pinned; ref live follows it)", group: "Classes", ex: ["Class"], args: "[name [main | vX.Y | live]]" },
  { id: "class-update", label: "Move the document's class pins to the newest commit", group: "Classes", ex: ["ClassUpdate"], args: "[name]" },
  { id: "class-usage", label: "Which documents use this class, at which commit", group: "Classes", ex: ["ClassUsage"] },

  // view
  { id: "theme", short: "Light / dark theme", title: "Toggle Light/Dark Theme", label: "Switch between the light and dark theme", group: "View", ex: ["Theme"], args: "light | dark | system", leader: "t", accel: "CmdOrCtrl+Shift+T" },
  { id: "check-updates", label: "Check for updates", group: "View", ex: ["Update", "CheckUpdates"] },
  { id: "restart-update", label: "Restart to install the downloaded update", group: "View", ex: ["Restart"] },
  { id: "settings", short: "Settings", title: "Settings…", label: "Settings", group: "View", ex: ["Settings", "Prefs"], leader: ",", accel: "CmdOrCtrl+," },
];

export const byId = new Map(COMMANDS.map((c) => [c.id, c]));

/** The command an ex name runs, if any. */
export function byEx(name: string): CommandDef | undefined {
  // vim wants user commands capitalized, but :spell for :Spell is what people type
  const lower = name.toLowerCase();
  return COMMANDS.find((c) => c.ex?.includes(name)) ?? COMMANDS.find((c) => c.ex?.some((x) => x.toLowerCase() === lower));
}

/** The command a ␣ key runs in a pane, if any. */
export function byLeader(key: string, pane: Pane): CommandDef | undefined {
  return COMMANDS.find((c) => c.leader === key && (!c.panes || c.panes.includes(pane)));
}

/** "CmdOrCtrl+Shift+O" → "⌘⇧O". */
export function accelLabel(a: string): string {
  const map: Record<string, string> = { CmdOrCtrl: "⌘", Cmd: "⌘", Command: "⌘", Shift: "⇧", Alt: "⌥", Option: "⌥", Ctrl: "⌃", Control: "⌃" };
  return a
    .split("+")
    .map((p) => map[p] ?? p.toUpperCase())
    .join("");
}

/** Every way to run a command, for the key table and (later) the palette and overlay. */
export function keysOf(c: CommandDef): string[] {
  const out: string[] = [];
  if (c.leader) out.push(`\`␣${c.leader}\``);
  for (const k of c.keys ?? []) out.push(`\`${k}\``);
  if (c.accel) out.push(accelLabel(c.accel));
  return out;
}

/** The command table in docs/usage.md, as markdown. */
export function keyTable(): string {
  const rows = COMMANDS.filter((c) => !c.hidden).map((c) => {
    const ex = (c.ex ?? []).map((n, i) => `\`:${n}${i === 0 && c.args ? ` ${c.args}` : ""}\``).join(" ");
    return `| ${keysOf(c).join(", ")} | ${ex.replace(/\|/g, "\\|")} | ${c.label} |`;
  });
  return ["| Keys | Ex command | Does |", "| --- | --- | --- |", ...rows].join("\n");
}

/** The overlay's groups, in order. */
export const GROUPS: Group[] = ["Panes", "Build", "Claude", "Files", "Comments", "Problems", "Documents", "Snippets", "Classes", "View"];

/** Commands that take a visual selection along, so ␣ in visual mode lists them. */
export const WITH_SELECTION = new Set(["claude", "new-chat"]);

/** A command's name in a few words, for the overlay. */
export function shortLabel(c: CommandDef): string {
  if (c.short) return c.short;
  const base = c.title ?? c.label;
  return base.replace(/…$/, "").split(/ \(|: |, /)[0];
}

/** The jump keys after ␣␣ (easymotion), in the order the plugin defines them. */
export const JUMP_KEYS: [string, string][] = [
  ["w", "word forward"],
  ["b", "word back"],
  ["e", "word end"],
  ["ge", "word end back"],
  ["W", "WORD forward"],
  ["B", "WORD back"],
  ["E", "WORD end"],
  ["gE", "WORD end back"],
  ["j", "line down"],
  ["k", "line up"],
  ["f", "char forward"],
  ["F", "char back"],
  ["t", "till char"],
  ["T", "till char back"],
  ["s", "char anywhere"],
  ["n", "search match"],
  ["N", "search match back"],
];
