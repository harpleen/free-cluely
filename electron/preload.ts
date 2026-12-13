import { contextBridge, ipcRenderer } from "electron"

// The complete list of things the page may ask the main process to do.
// There is no general-purpose "call anything" function. The notes functions
// take a vault folder or file path, which the main process accepts only if
// it matches one it listed from the vault itself, or, to take a tick or a
// mark off, one in the settings. Types are in src/api.d.ts.

function listen<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: unknown, payload: T) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

contextBridge.exposeInMainWorld("api", {
  sendChat: (text: string) => ipcRenderer.invoke("chat:send", text),
  resetChat: () => ipcRenderer.invoke("chat:reset"),
  thinkHarder: () => ipcRenderer.invoke("chat:think-harder"),
  askWith: (key: string, typed?: string) => ipcRenderer.invoke("chat:ask-with", key, typed),
  getPicks: () => ipcRenderer.invoke("app:picks"),
  onPick: (cb: (key: unknown) => void) => listen("chat:pick", cb),
  getModels: () => ipcRenderer.invoke("models:state"),
  setModel: (name: string) => ipcRenderer.invoke("models:set", name),
  getNotes: () => ipcRenderer.invoke("notes:state"),
  setNoteFolder: (change: { path: string; selected: boolean }) =>
    ipcRenderer.invoke("notes:setFolder", change),
  setNoteFile: (change: { path: string; included?: boolean; pinned?: boolean; voice?: boolean }) =>
    ipcRenderer.invoke("notes:setFile", change),
  reindexNotes: (full: boolean) => ipcRenderer.invoke("notes:reindex", full),
  chooseVault: () => ipcRenderer.invoke("notes:chooseVault"),
  dragEdge: (drag: { phase: "start" | "move" | "end"; edge: string; x: number; y: number }) =>
    ipcRenderer.invoke("window:edge", drag),
  getTextSize: () => ipcRenderer.invoke("app:textSize"),
  stepTextSize: (step: 1 | -1) => ipcRenderer.invoke("app:stepTextSize", step),
  onTextSize: (cb: (size: unknown) => void) => listen("app:textSize", cb),
  getPractice: () => ipcRenderer.invoke("practice:state"),
  startPractice: (role: string) => ipcRenderer.invoke("practice:start", role),
  answerPractice: (text: string) => ipcRenderer.invoke("practice:answer", text),
  skipPractice: () => ipcRenderer.invoke("practice:skip"),
  nextPractice: () => ipcRenderer.invoke("practice:next"),
  endPractice: () => ipcRenderer.invoke("practice:end"),
  closePractice: () => ipcRenderer.invoke("practice:close"),
  revealPractice: () => ipcRenderer.invoke("practice:reveal"),
  onPractice: (cb: (state: unknown) => void) => listen("practice:state", cb),
  getListening: () => ipcRenderer.invoke("listen:state"),
  toggleListening: () => ipcRenderer.invoke("listen:toggle"),
  setListenAuto: (on: boolean) => ipcRenderer.invoke("listen:auto", on),
  answerNow: () => ipcRenderer.invoke("listen:answerNow"),
  onListening: (cb: (state: unknown) => void) => listen("listen:state", cb),
  getShortcuts: () => ipcRenderer.invoke("app:shortcuts"),
  ready: () => ipcRenderer.invoke("app:ready"),
  quit: () => ipcRenderer.invoke("app:quit"),

  onMessage: (cb: (m: unknown) => void) => listen("chat:message", cb),
  onChunk: (cb: (c: unknown) => void) => listen("chat:chunk", cb),
  onDone: (cb: (d: unknown) => void) => listen("chat:done", cb),
  onError: (cb: (e: unknown) => void) => listen("chat:error", cb),
  onNotice: (cb: (text: unknown) => void) => listen("chat:notice", cb),
  onReset: (cb: () => void) => listen("chat:reset", cb),
  onSources: (cb: (s: unknown) => void) => listen("chat:sources", cb),
  onCheck: (cb: (c: unknown) => void) => listen("chat:check", cb),
  onNotesProgress: (cb: (p: unknown) => void) => listen("notes:progress", cb),
  onNotesChanged: (cb: () => void) => listen("notes:changed", cb)
})
