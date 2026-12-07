// The renderer's only door to the outside: window.texdojo.

import { contextBridge, ipcRenderer } from "electron";
import type { Bridge, StreamEvent } from "../shared/types.js";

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
  pull: inv("pull") as Bridge["pull"],
  save: inv("save") as Bridge["save"],
  build: inv("build") as Bridge["build"],
  outputs: inv("outputs") as Bridge["outputs"],
  versions: inv("versions") as Bridge["versions"],
  diff: inv("diff") as Bridge["diff"],
  sessions: inv("sessions") as Bridge["sessions"],
  openSession: inv("openSession") as Bridge["openSession"],
  sessionArchive: inv("sessionArchive") as Bridge["sessionArchive"],
  sessionEnd: inv("sessionEnd") as Bridge["sessionEnd"],
  sessionMerge: inv("sessionMerge") as Bridge["sessionMerge"],
  sessionDiscard: inv("sessionDiscard") as Bridge["sessionDiscard"],
  agentAvailable: inv("agentAvailable") as Bridge["agentAvailable"],
  agentSend: inv("agentSend") as Bridge["agentSend"],
  exportDoc: inv("exportDoc") as Bridge["exportDoc"],
  dragOut: (id, paths, texts) => ipcRenderer.send("dragOut", id, paths, texts),
  onStream(cb) {
    const f = (_e: unknown, id: string, ev: StreamEvent) => cb(id, ev);
    ipcRenderer.on("stream", f);
    return () => ipcRenderer.off("stream", f);
  },
  clipboardRead: () => ipcRenderer.sendSync("clipboardRead") as string,
  clipboardWrite: (t) => ipcRenderer.send("clipboardWrite", t),
  getPrefs: inv("getPrefs") as Bridge["getPrefs"],
  setPrefs: inv("setPrefs") as Bridge["setPrefs"],
};

contextBridge.exposeInMainWorld("texdojo", bridge);
contextBridge.exposeInMainWorld("texdojoCommands", {
  on(cb: (cmd: string) => void) {
    ipcRenderer.on("command", (_e, cmd: string) => cb(cmd));
  },
});
