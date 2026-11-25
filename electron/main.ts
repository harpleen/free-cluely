import { app, globalShortcut, ipcMain, Menu, nativeImage, shell, Tray } from "electron"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

// One data folder whether the app runs from source or as a built app.
// Must be set before anything reads the settings.
app.setPath("userData", path.join(app.getPath("appData"), "free-cluely"))

import { PERSONAL_QUESTION, RETRIEVE_COUNT, SHORTCUTS, VAULT_DIR } from "./config"
import { isSkipped, NotesIndex } from "./NotesIndex"
import { OllamaClient } from "./OllamaClient"
import { Practice } from "./Practice"
import { ScreenshotHelper } from "./ScreenshotHelper"
import { Settings } from "./Settings"
import { WindowHelper } from "./WindowHelper"

// The search index lives in the project folder (git-ignored), found by
// walking up from this file to the folder that holds .git. A copy of the
// app moved elsewhere falls back to its own data folder.
// Practice sessions are saved the same way, in the project's `sessions`.
function projectDir(inProject: string, fallback: string): string {
  let dir = __dirname
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, ".git"))) return path.join(dir, inProject)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.join(app.getPath("userData"), fallback)
}

const settings = new Settings()
const ollama = new OllamaClient(settings.model)
const screenshots = new ScreenshotHelper()
const notes = new NotesIndex(projectDir(".index", "index"))
const windows = new WindowHelper()
const practice = new Practice(
  ollama,
  notes,
  () => ({ pinned: settings.pinned, exclude: [...settings.pinned, ...settings.voice] }),
  projectDir("sessions", "sessions"),
  (state) => toPage("practice:state", state)
)
let tray: Tray | null = null
let busy = false
const WINDOW_WIDTH = 520

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const title = (file: string) => path.basename(file, path.extname(file))

// Sends an event to the page, if the window is still there.
function toPage(channel: string, payload?: unknown): void {
  const window = windows.getMainWindow()
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
}

// ---------- notes ----------

interface Source {
  file: string
  heading: string
  pinned: boolean
}

// What the model is given from the user's own files for one question: the
// pinned files in full, then the best-matching passages from the rest.
async function gatherNotes(
  question: string
): Promise<{ voice?: string; pinned?: string; passages?: string; sources: Source[] } | null> {
  if (!PERSONAL_QUESTION.test(question)) return null
  const pinnedFiles = settings.pinned
  const voiceFiles = settings.voice
  const whole = notes.pinnedText(pinnedFiles)
  // The voice file is rules for wording, not facts: it is never searched
  // and never listed as a source.
  const hits = await notes.search(question, RETRIEVE_COUNT, [...pinnedFiles, ...voiceFiles])
  if (whole.length === 0 && hits.length === 0) return null
  const { voice, pinned } = fixedNotes()

  const sources: Source[] = [
    ...whole.map((p) => ({ file: p.file, heading: "", pinned: true })),
    ...hits.map((h) => ({ file: h.file, heading: h.heading, pinned: false }))
  ]
  const passages = hits.length
    ? "Passages from the user's notes that may be relevant:\n\n" +
      hits.map((h) => `--- ${title(h.file)}${h.heading ? " - " + h.heading : ""} ---\n${h.text}`).join("\n\n")
    : undefined
  return { voice, pinned, passages, sources }
}

// The parts of the notes that go with every question: the voice file(s)
// and the pinned file(s), as text.
function fixedNotes(): { voice?: string; pinned?: string } {
  const whole = notes.pinnedText(settings.pinned)
  const style = notes.pinnedText(settings.voice)
  return {
    voice: style.length ? style.map((s) => s.text).join("\n\n") : undefined,
    pinned: whole.length
      ? "The user's pinned notes:\n\n" + whole.map((p) => `--- ${title(p.file)} ---\n${p.text}`).join("\n\n")
      : undefined
  }
}

// Gets the model to read the fixed notes ahead of the first question. Left
// alone during a practice session, which has its own fixed text in place.
function warmModel(): void {
  if (!busy && !practice.isActive()) void ollama.warm(fixedNotes())
}

async function reindex(full = false): Promise<void> {
  if (notes.isWorking()) return
  try {
    const result = await notes.reindex(settings.folders, settings.skip, { full }, (done, total, file) =>
      toPage("notes:progress", { done, total, file })
    )
    if (result.failed.length > 0) {
      toPage("chat:notice", `Could not index ${result.failed.length} file(s). First: ${result.failed[0]}`)
    }
  } catch (error) {
    toPage("chat:notice", `Indexing failed: ${message(error)}`)
  }
  toPage("notes:changed")
  // The fixed notes may have changed: have the model read them again now.
  warmModel()
}

async function notesState() {
  const folders = await notes.listFolders()
  const selected = settings.folders
  const files = await notes.listFiles(selected)
  const counts = notes.passageCounts()
  const skip = settings.skip
  const pinned = settings.pinned
  const voice = settings.voice
  return {
    vault: VAULT_DIR,
    index: notes.stats(),
    working: notes.isWorking(),
    folders: folders.map((f) => ({ ...f, selected: selected.includes(f.path) })),
    files: [...files.keys()].map((file) => ({
      path: file,
      passages: counts[file] ?? 0,
      included: !isSkipped(file, skip),
      pinned: pinned.includes(file),
      voice: voice.includes(file)
    }))
  }
}

// ---------- chat ----------

// Streams the model's answer to `question` into a new assistant message.
async function answer(question: string): Promise<void> {
  const id = randomUUID()
  toPage("chat:message", { id, role: "assistant", text: "", pending: true })
  try {
    let found: Awaited<ReturnType<typeof gatherNotes>> = null
    try {
      found = await gatherNotes(question)
    } catch (error) {
      toPage("chat:notice", `Answering without your notes: ${message(error)}`)
    }
    if (found) toPage("chat:sources", { id, sources: found.sources })
    await ollama.send(question, undefined, (piece) => toPage("chat:chunk", { id, piece }), {
      voice: found?.voice,
      pinned: found?.pinned,
      passages: found?.passages
    })
    toPage("chat:done", { id })
  } catch (error) {
    toPage("chat:error", { id, error: message(error) })
  }
}

function refuseIfBusy(): boolean {
  if (busy) toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
  return busy
}

async function ask(text: string): Promise<void> {
  if (refuseIfBusy()) return
  busy = true
  try {
    toPage("chat:message", { id: randomUUID(), role: "user", text })
    await answer(text)
  } finally {
    busy = false
  }
}

async function screenshotAndAsk(): Promise<void> {
  if (refuseIfBusy()) return
  busy = true
  try {
    let shot
    try {
      shot = await screenshots.capture(
        () => windows.hideMainWindow(),
        () => windows.showMainWindow()
      )
    } catch (error) {
      // macOS refuses the capture until Screen Recording is allowed. The
      // attempt itself makes macOS show its prompt and list the app.
      toPage(
        "chat:notice",
        screenshots.hasPermission()
          ? `Screenshot failed: ${message(error)}`
          : "macOS has not allowed screen recording for this app. Open System Settings > Privacy & Security > Screen & System Audio Recording, switch it on for this app (in development: for the program you ran `npm start` from, such as Terminal), then quit and reopen."
      )
      return
    }

    // Step 1: read the question out of the image, so there is text to
    // search the notes with. Step 2: answer it like a typed question.
    const id = randomUUID()
    toPage("chat:message", { id, role: "user", text: "Reading the screenshot...", preview: shot.preview })
    let question: string
    try {
      question = await ollama.transcribe(shot.image)
    } catch (error) {
      toPage("chat:update", { id, text: "Screenshot" })
      toPage("chat:notice", message(error))
      return
    }
    if (!question) {
      toPage("chat:update", { id, text: "Screenshot" })
      toPage("chat:notice", "The model could not read anything from the screenshot.")
      return
    }
    toPage("chat:update", { id, text: question })
    await answer(question)
  } finally {
    busy = false
  }
}

function resetChat(): void {
  ollama.reset()
  toPage("chat:reset")
}

// ---------- what the page may ask for ----------

// Each handler checks its input. Paths are accepted only when they match a
// folder or file the main process itself listed from the vault.
function registerIpc(): void {
  ipcMain.handle("chat:send", async (_event, text: unknown) => {
    if (typeof text !== "string" || !text.trim() || text.length > 20000) return
    await ask(text.trim())
  })

  ipcMain.handle("chat:reset", () => resetChat())

  ipcMain.handle("models:state", async () => {
    const running = await ollama.isRunning()
    return {
      running,
      installed: running ? await ollama.listModels() : [],
      current: ollama.getModel()
    }
  })

  ipcMain.handle("models:set", async (_event, name: unknown) => {
    const installed = await ollama.listModels()
    if (typeof name !== "string" || !installed.includes(name)) {
      return { ok: false, error: "That model is not installed in Ollama." }
    }
    ollama.reset()
    ollama.setModel(name)
    settings.model = name
    toPage("chat:reset")
    warmModel()
    return { ok: true }
  })

  ipcMain.handle("notes:state", () => notesState())

  ipcMain.handle("notes:setFolder", async (_event, change: unknown) => {
    const { path: folder, selected } = (change ?? {}) as { path?: unknown; selected?: unknown }
    const known = (await notes.listFolders()).map((f) => f.path)
    if (typeof folder !== "string" || !known.includes(folder) || typeof selected !== "boolean") return
    const folders = settings.folders.filter((f) => f !== folder)
    if (selected) folders.push(folder)
    settings.folders = folders
    settings.pinned = settings.pinned.filter((p) => folders.includes(path.dirname(p)))
    settings.voice = settings.voice.filter((p) => folders.includes(path.dirname(p)))
    void reindex()
  })

  ipcMain.handle("notes:setFile", async (_event, change: unknown) => {
    const { path: file, included, pinned, voice } = (change ?? {}) as {
      path?: unknown
      included?: unknown
      pinned?: unknown
      voice?: unknown
    }
    const listed = [...(await notes.listFiles(settings.folders)).keys()]
    if (typeof file !== "string" || !listed.includes(file)) return

    if (typeof included === "boolean") {
      let skip = settings.skip
      if (included) {
        // Remove whatever skip entries cover this file. A broader entry is
        // replaced by exact entries for the other files it covered.
        for (const entry of skip.filter((e) => e && file.startsWith(e))) {
          skip = skip.filter((e) => e !== entry)
          for (const other of listed) {
            if (other !== file && other.startsWith(entry) && !skip.includes(other)) skip.push(other)
          }
        }
      } else if (!isSkipped(file, skip)) {
        skip.push(file)
        settings.pinned = settings.pinned.filter((p) => p !== file)
        settings.voice = settings.voice.filter((p) => p !== file)
      }
      settings.skip = skip
    }

    // A file is facts (pinned) or style (voice), never both.
    if (typeof pinned === "boolean" && !isSkipped(file, settings.skip)) {
      const list = settings.pinned.filter((p) => p !== file)
      if (pinned) list.push(file)
      settings.pinned = list
      if (pinned) settings.voice = settings.voice.filter((p) => p !== file)
    }
    if (typeof voice === "boolean" && !isSkipped(file, settings.skip)) {
      const list = settings.voice.filter((p) => p !== file)
      if (voice) list.push(file)
      settings.voice = list
      if (voice) settings.pinned = settings.pinned.filter((p) => p !== file)
    }
    void reindex()
  })

  ipcMain.handle("notes:reindex", (_event, full: unknown) => {
    void reindex(full === true)
  })

  // Practice mode. start and answer return an error to show, or null.
  ipcMain.handle("practice:state", () => practice.getState())

  ipcMain.handle("practice:start", async (_event, role: unknown) => {
    if (typeof role !== "string" || role.trim().length < 3 || role.length > 4000) {
      return "Describe the role in a few words first."
    }
    if (busy) return "Still answering the last question. Reset the chat to stop it."
    busy = true
    try {
      await practice.start(role.trim())
    } finally {
      busy = false
    }
    return null
  })

  ipcMain.handle("practice:answer", async (_event, text: unknown) => {
    if (typeof text !== "string" || !text.trim() || text.length > 20000) return "Type an answer first."
    if (busy) return "Still working on the last request."
    busy = true
    try {
      await practice.answer(text.trim())
    } finally {
      busy = false
    }
    return null
  })

  ipcMain.handle("practice:skip", () => practice.skip())
  ipcMain.handle("practice:next", () => practice.next())
  ipcMain.handle("practice:end", () => practice.end())
  ipcMain.handle("practice:close", () => {
    practice.close()
    // Back to the chat: have the model read the chat's fixed notes again.
    warmModel()
  })
  ipcMain.handle("practice:reveal", () => {
    // Shows the saved session in Finder, or the sessions folder.
    const file = practice.getState().file
    if (file && fs.existsSync(file)) shell.showItemInFolder(file)
    else if (fs.existsSync(practice.getDir())) void shell.openPath(practice.getDir())
  })

  ipcMain.handle("window:resize", (_event, size: unknown) => {
    // The window has a fixed width and grows downwards with the chat.
    const { height } = (size ?? {}) as { height?: unknown }
    if (typeof height === "number" && height > 0 && height < 4000) {
      windows.setWindowDimensions(WINDOW_WIDTH, height)
    }
  })

  ipcMain.handle("app:shortcuts", () => SHORTCUTS)
  ipcMain.handle("app:quit", () => app.quit())
}

function registerShortcuts(): void {
  globalShortcut.register(SHORTCUTS.toggleWindow, () => windows.toggleMainWindow())
  globalShortcut.register(SHORTCUTS.screenshot, () => void screenshotAndAsk())
  globalShortcut.register(SHORTCUTS.resetChat, () => resetChat())
  globalShortcut.register(SHORTCUTS.quit, () => app.quit())
}

// The menu-bar item. With the Dock icon hidden this is the app's only
// visible handle, so it must always offer Show and Quit.
function createTray(): void {
  tray = new Tray(nativeImage.createEmpty())
  tray.setTitle("FC")
  tray.setToolTip("Free Cluely")
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show window", click: () => windows.centerAndShowWindow() },
      { label: "Show or hide", accelerator: SHORTCUTS.toggleWindow, click: () => windows.toggleMainWindow() },
      { type: "separator" },
      { label: "Screenshot and answer", accelerator: SHORTCUTS.screenshot, click: () => void screenshotAndAsk() },
      { label: "Reset chat", accelerator: SHORTCUTS.resetChat, click: () => resetChat() },
      { type: "separator" },
      { label: "Quit", accelerator: SHORTCUTS.quit, click: () => app.quit() }
    ])
  )
}

registerIpc()

app.whenReady().then(() => {
  windows.createWindow()
  createTray()
  registerShortcuts()
  // Pick up notes that changed since the last run. Unchanged files are
  // skipped, so this normally takes a moment.
  void reindex()
})

app.on("activate", () => {
  if (windows.getMainWindow() === null) windows.createWindow()
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})

app.on("will-quit", () => {
  globalShortcut.unregisterAll()
  ollama.cancel()
  screenshots.clearAll()
})

app.dock?.hide() // Hide dock icon (optional)
app.commandLine.appendSwitch("disable-background-timer-throttling")
