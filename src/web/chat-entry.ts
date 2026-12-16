// The native macOS app's chat box: the editor's vim engine in a small page. The transcript,
// the buttons and the frame around it are native (mac/Sources/ChatView.swift).

import { ChatBox } from "../renderer/chatbox.js";
import { byEx, COMMANDS } from "../shared/commands.js";
import { completeEx } from "../shared/excomplete.js";
import { followSystemTheme, installChatBridge, modeName, onChat } from "./bridge.js";
import { SharedRegisters } from "./registers.js";

const tell = installChatBridge();
let clipboard = "";
let live = false;

const command = (id: string, args = "") => tell({ type: "command", id, args });

const host = document.getElementById("agent-input")!;
const box = new ChatBox(host, {
  send: (text) => tell({ type: "send", text }),
  leave: () => command("focus-editor"),
  interrupt: () => {
    if (live) tell({ type: "interrupt" });
    return live;
  },
  onState: report,
  message: (text, kind) => tell({ type: "message", text, kind }),
  clipboardRead: () => clipboard,
  clipboardWrite: (text) => {
    clipboard = text;
    tell({ type: "clipboard", text });
  },
  exCommand: (cmd, args) => {
    const c = byEx(cmd);
    if (c) command(c.id, args);
    return !!c;
  },
});
const registers = new SharedRegisters((r) => tell({ type: "registers", registers: r }));
box.vim.registers = registers;
box.vim.completer = (text) => completeEx(text, []);
onChat("prefs", (p) => {
  box.vim.displayJk = p.displayJk;
  if (p.labelKeys) box.vim.labelKeys = p.labelKeys;
});
for (const c of COMMANDS)
  if (c.leader && (!c.panes || c.panes.includes("agent")))
    box.vim.defineAction(`<leader>${c.leader}`, (eng) => {
      if (eng.mode.startsWith("visual")) eng.feed("<Esc>");
      command(c.id);
    }, { modes: ["n", "v"] });

let queued = false;
function report() {
  if (queued) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    const v = box.vim;
    tell({
      type: "chat-state",
      state: {
        mode: modeName(v),
        showcmd: v.showcmd,
        cmdline: v.cmdline ? v.cmdline.prefix + v.cmdline.text : "",
        leader: v.showcmd.startsWith(" ") && !v.cmdline ? v.showcmd.slice(1) : null,
        empty: !box.text.trim(),
        height: Math.ceil(box.editor.view.contentHeight),
      },
    });
  }, 0);
}
// a wrapped line changes the height with no key of its own (the pane was resized)
new ResizeObserver(report).observe(box.editor.view.contentDOM);

onChat("focus", () => void box.focus());
onChat("clipboard", ({ text }) => (clipboard = text));
onChat("registers", ({ registers: r }) => registers.take(r));
onChat("submit", () => box.submit());
onChat("normal-mode", () => {
  const v = box.vim;
  if (v.cmdline || v.mode !== "normal") v.feed("<Esc>");
});
onChat("chat-box", (s) => {
  live = s.live;
  box.disabled = s.disabled;
  box.placeholder = s.placeholder;
});
onChat("set-text", ({ text }) => {
  const lines = text.split("\n");
  box.editor.setText(text, { line: lines.length - 1, ch: 0 });
  if (box.vim.mode !== "insert") box.vim.feed("A");
  box.focus();
  report();
});
Object.assign((window as unknown as { texdojo: object }).texdojo, { _text: () => box.text });

followSystemTheme();
tell({ type: "ready" });
report();

// The box is taller than its text: a click anywhere in it, under the last line too, puts the
// keys in it, where CodeMirror alone takes only clicks on a line.
document.addEventListener("mousedown", (e) => {
  if ((e.target as Element | null)?.closest?.(".cm-content")) return;
  e.preventDefault();
  box.focus();
});
