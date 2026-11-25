import { app, globalShortcut, ipcMain, Menu, nativeImage, Tray } from "electron"
import { randomUUID } from "node:crypto"
import { SHORTCUTS } from "./config"
import { OllamaClient } from "./OllamaClient"
import { ScreenshotHelper } from "./ScreenshotHelper"
import { Settings } from "./Settings"
import { WindowHelper } from "./WindowHelper"

const settings = new Settings()
const ollama = new OllamaClient(settings.model)
const screenshots = new ScreenshotHelper()
const windows = new WindowHelper()
let tray: Tray | null = null
const WINDOW_WIDTH = 520

// Sends an event to the page, if the window is still there.
function toPage(channel: string, payload?: unknown): void {
  const window = windows.getMainWindow()
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
}

// One question to the model. The page is told about the user's turn, then
// receives the reply piece by piece under the same message id.
async function ask(text: string, shot?: { image: string; preview: string }): Promise<void> {
  if (ollama.isBusy()) {
    toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
    return
  }
  toPage("chat:message", { id: randomUUID(), role: "user", text, preview: shot?.preview })
  const id = randomUUID()
  toPage("chat:message", { id, role: "assistant", text: "", pending: true })
  try {
    await ollama.send(text, shot?.image, (piece) => toPage("chat:chunk", { id, piece }))
    toPage("chat:done", { id })
  } catch (error) {
    toPage("chat:error", { id, error: error instanceof Error ? error.message : String(error) })
  }
}

async function screenshotAndAsk(): Promise<void> {
  if (ollama.isBusy()) {
    toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
    return
  }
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
        ? `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`
        : "macOS has not allowed screen recording for this app. Open System Settings > Privacy & Security > Screen & System Audio Recording, switch it on for this app (in development: for the program you ran `npm start` from, such as Terminal), then quit and reopen."
    )
    return
  }
  await ask("Here is a screenshot. Read the question in it and answer it.", shot)
}

function resetChat(): void {
  ollama.reset()
  toPage("chat:reset")
}

// Everything the page is allowed to ask for. Each handler checks its input;
// none of them takes a file path.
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
    return { ok: true }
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
