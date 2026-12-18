// The renderer's only door to the outside: window.texdojo.

import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { Bridge, DocEvent, RunEvent, StreamEvent, UpdateState, Volume } from "../shared/types.js";

const inv =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args);

const bridge: Bridge = {
  connection: inv("connection") as Bridge["connection"],
  login: inv("login") as Bridge["login"],
  listDocuments: inv("listDocuments") as Bridge["listDocuments"],
  createDocument: inv("createDocument") as Bridge["createDocument"],
  updateDocument: inv("updateDocument") as Bridge["updateDocument"],
  thumbnail: inv("thumbnail") as Bridge["thumbnail"],
  allSessions: inv("allSessions") as Bridge["allSessions"],
  whoami: inv("whoami") as Bridge["whoami"],
  open: inv("open") as Bridge["open"],
  focusIfOpen: inv("focusIfOpen") as Bridge["focusIfOpen"],
  pull: inv("pull") as Bridge["pull"],
  save: inv("save") as Bridge["save"],
  build: inv("build") as Bridge["build"],
  buildLog: inv("buildLog") as Bridge["buildLog"],
  outputs: inv("outputs") as Bridge["outputs"],
  versions: inv("versions") as Bridge["versions"],
  diff: inv("diff") as Bridge["diff"],
  sessions: inv("sessions") as Bridge["sessions"],
  openSession: inv("openSession") as Bridge["openSession"],
  sessionArchive: inv("sessionArchive") as Bridge["sessionArchive"],
  sessionEnd: inv("sessionEnd") as Bridge["sessionEnd"],
  sessionMerge: inv("sessionMerge") as Bridge["sessionMerge"],
  sessionDiscard: inv("sessionDiscard") as Bridge["sessionDiscard"],
  agentStatus: inv("agentStatus") as Bridge["agentStatus"],
  runs: inv("runs") as Bridge["runs"],
  run: inv("run") as Bridge["run"],
  startRun: inv("startRun") as Bridge["startRun"],
  followRun: inv("followRun") as Bridge["followRun"],
  unfollowRun: (id) => ipcRenderer.send("unfollowRun", id),
  runMessage: inv("runMessage") as Bridge["runMessage"],
  runInterrupt: inv("runInterrupt") as Bridge["runInterrupt"],
  runStop: inv("runStop") as Bridge["runStop"],
  runModel: inv("runModel") as Bridge["runModel"],
  runAccept: inv("runAccept") as Bridge["runAccept"],
  runTitle: inv("runTitle") as Bridge["runTitle"],
  runTurns: inv("runTurns") as Bridge["runTurns"],
  revertTurn: inv("revertTurn") as Bridge["revertTurn"],
  turnReviewed: inv("turnReviewed") as Bridge["turnReviewed"],
  pdfAt: inv("pdfAt") as Bridge["pdfAt"],
  addFiles: inv("addFiles") as Bridge["addFiles"],
  pickFiles: inv("pickFiles") as Bridge["pickFiles"],
  pathForFile: (f) => webUtils.getPathForFile(f),
  volumes: inv("volumes") as Bridge["volumes"],
  attachVolume: inv("attachVolume") as Bridge["attachVolume"],
  ejectVolume: inv("ejectVolume") as Bridge["ejectVolume"],
  onVolumes(cb) {
    const f = (_e: unknown, doc: string, vols: Volume[]) => cb(doc, vols);
    ipcRenderer.on("volumes", f);
    return () => ipcRenderer.off("volumes", f);
  },
  notify: (title, body) => ipcRenderer.send("notify", title, body),
  exportDoc: inv("exportDoc") as Bridge["exportDoc"],
  exportSnippet: inv("exportSnippet") as Bridge["exportSnippet"],
  copyImage: inv("copyImage") as Bridge["copyImage"],
  previewMenu: inv("previewMenu") as Bridge["previewMenu"],
  appendToDocument: inv("appendToDocument") as Bridge["appendToDocument"],
  boards: inv("boards") as Bridge["boards"],
  classApi: inv("classApi") as Bridge["classApi"],
  specimenPdf: inv("specimenPdf") as Bridge["specimenPdf"],
  newBoard: inv("newBoard") as Bridge["newBoard"],
  deleteBoard: inv("deleteBoard") as Bridge["deleteBoard"],
  buildBoard: inv("buildBoard") as Bridge["buildBoard"],
  boardOutputs: inv("boardOutputs") as Bridge["boardOutputs"],
  promote: inv("promote") as Bridge["promote"],
  unwrap: inv("unwrap") as Bridge["unwrap"],
  fileOps: inv("fileOps") as Bridge["fileOps"],
  fileChanges: inv("fileChanges") as Bridge["fileChanges"],
  spellCheck: inv("spellCheck") as Bridge["spellCheck"],
  spellSuggest: inv("spellSuggest") as Bridge["spellSuggest"],
  spellAsk: inv("spellAsk") as Bridge["spellAsk"],
  spellWord: inv("spellWord") as Bridge["spellWord"],
  spellMenu: inv("spellMenu") as Bridge["spellMenu"],
  print: inv("print") as Bridge["print"],
  pickFolder: inv("pickFolder") as Bridge["pickFolder"],
  createFromFolder: inv("createFromFolder") as Bridge["createFromFolder"],
  dragOut: (id, paths, texts) => ipcRenderer.send("dragOut", id, paths, texts),
  watch: (id) => ipcRenderer.send("watch", id),
  onDocEvent(cb) {
    const f = (_e: unknown, doc: string, ev: DocEvent) => cb(doc, ev);
    ipcRenderer.on("doc-event", f);
    return () => ipcRenderer.off("doc-event", f);
  },
  onStream(cb) {
    const f = (_e: unknown, id: string, ev: StreamEvent | RunEvent) => cb(id, ev);
    ipcRenderer.on("stream", f);
    return () => ipcRenderer.off("stream", f);
  },
  clipboardRead: () => ipcRenderer.sendSync("clipboardRead") as string,
  clipboardWrite: (t) => ipcRenderer.send("clipboardWrite", t),
  getPrefs: inv("getPrefs") as Bridge["getPrefs"],
  setPrefs: inv("setPrefs") as Bridge["setPrefs"],
  updateState: inv("updateState") as Bridge["updateState"],
  checkForUpdates: inv("checkForUpdates") as Bridge["checkForUpdates"],
  setUpdateToken: inv("setUpdateToken") as Bridge["setUpdateToken"],
  hasUpdateToken: inv("hasUpdateToken") as Bridge["hasUpdateToken"],
  installUpdate: inv("installUpdate") as Bridge["installUpdate"],
  onUpdate(cb) {
    const f = (_e: unknown, s: UpdateState) => cb(s);
    ipcRenderer.on("update", f);
    return () => ipcRenderer.off("update", f);
  },
};

contextBridge.exposeInMainWorld("texdojo", bridge);
contextBridge.exposeInMainWorld("texdojoCommands", {
  on(cb: (cmd: string) => void) {
    ipcRenderer.on("command", (_e, cmd: string) => cb(cmd));
  },
  /** Quitting asks what is unsaved, then maybe to save it; each answer goes back by id. */
  onQuit(check: () => string[], save: () => Promise<boolean>) {
    ipcRenderer.on("quit-check", (_e, id: number) => ipcRenderer.send("quit-check:reply", id, check()));
    ipcRenderer.on("quit-save", async (_e, id: number) => {
      let ok = false;
      try {
        ok = await save();
      } catch {
        ok = false;
      }
      ipcRenderer.send("quit-save:reply", id, ok);
    });
  },
});
