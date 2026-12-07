import { BrowserWindow, screen } from "electron"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { DEV_URL } from "./config"
import { DEFAULT_WINDOW, dragEdge, fitSize, MIN_WINDOW, type Bounds, type Edge, type Size } from "./sizing"

// In development the page comes from the Vite server that scripts/dev.mjs
// started; in a built app it is the local file.
const startUrl =
  DEV_URL ?? pathToFileURL(path.join(__dirname, "../dist/index.html")).toString()

export class WindowHelper {
  private mainWindow: BrowserWindow | null = null
  private isWindowVisible: boolean = false
  private windowPosition: { x: number; y: number } | null = null
  private windowSize: { width: number; height: number } | null = null

  // Called with the window's size whenever the user has finished changing
  // it, so that it can be remembered.
  public onSizeChosen: (size: Size) => void = () => {}

  // The size the window opens at: the one last left, kept on the screen.
  private openSize: Size = { ...DEFAULT_WINDOW }
  public setOpenSize(size: Size | null): void {
    this.openSize = size ? { ...size } : { ...DEFAULT_WINDOW }
  }

  // Dragging an edge. The page reports where the pointer is, in screen
  // coordinates, from the moment it is pressed on an edge until it is let
  // go; the window follows from where it was when the drag began. (The
  // window has no frame of its own to drag, so the page draws the edges.)
  private drag: { edge: Edge; start: Bounds; x: number; y: number } | null = null

  public dragWindowEdge(phase: "start" | "move" | "end", edge: Edge, x: number, y: number): void {
    const window = this.mainWindow
    if (!window || window.isDestroyed()) return
    if (phase === "start") {
      this.drag = { edge, start: window.getBounds(), x, y }
      return
    }
    if (!this.drag) return
    const { start } = this.drag
    const area = screen.getDisplayMatching(start).workArea
    const next = dragEdge(start, this.drag.edge, x - this.drag.x, y - this.drag.y, area)
    window.setBounds(next)
    this.windowPosition = { x: next.x, y: next.y }
    this.windowSize = { width: next.width, height: next.height }
    if (phase === "end") {
      this.drag = null
      this.onSizeChosen(this.windowSize)
    }
  }

  public createWindow(): void {
    if (this.mainWindow !== null) return

    // The size last left, made to fit the main display (the window opens
    // in its middle), which may be smaller than the one it was left on.
    const size = fitSize(this.openSize, screen.getPrimaryDisplay().workAreaSize)
    const windowSettings: Electron.BrowserWindowConstructorOptions = {
      width: size.width,
      height: size.height,
      minWidth: MIN_WINDOW.width,
      minHeight: MIN_WINDOW.height,
      webPreferences: {
        // The page gets no Node access and runs in Chromium's sandbox. It can
        // reach the main process only through the functions in preload.ts.
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        preload: path.join(__dirname, "preload.js")
      },
      show: false, // Start hidden, then show after setup
      alwaysOnTop: true,
      frame: false,
      transparent: true,
      fullscreenable: false,
      hasShadow: false,
      backgroundColor: "#00000000",
      focusable: true,
      resizable: true,
      movable: true,
      x: 100, // Start at a visible position
      y: 100
    }

    this.mainWindow = new BrowserWindow(windowSettings)
    // this.mainWindow.webContents.openDevTools()
    this.mainWindow.setContentProtection(true)

    if (process.platform === "darwin") {
      this.mainWindow.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true
      })
      this.mainWindow.setHiddenInMissionControl(true)
      this.mainWindow.setAlwaysOnTop(true, "floating")
    }
    if (process.platform === "linux") {
      // Linux-specific optimizations for better compatibility
      if (this.mainWindow.setHasShadow) {
        this.mainWindow.setHasShadow(false)
      }
      // Keep window focusable on Linux for proper interaction
      this.mainWindow.setFocusable(true)
    } 
    this.mainWindow.setSkipTaskbar(true)
    this.mainWindow.setAlwaysOnTop(true)

    // The window shows the app's own page and nothing else: no navigating
    // away, no new windows, no permission prompts.
    const contents = this.mainWindow.webContents
    contents.on("will-navigate", (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false)
    )

    // The page may fetch only its own files. Text that someone else wrote
    // reaches the model (a question on screen, words spoken on a call),
    // and a model can be talked into ending an answer with a link to a
    // picture on a stranger's server; loading that picture would tell the
    // server whatever the link was made to carry. A built app is already
    // held to its own files by its content security policy. This holds
    // the same line when the app is run from source, where the page comes
    // from the local page server and there is no such policy.
    const own = DEV_URL ? [new URL(DEV_URL).origin, `ws://${new URL(DEV_URL).host}`] : []
    contents.session.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url
      const local =
        url.startsWith("file://") ||
        url.startsWith("data:") ||
        url.startsWith("blob:") ||
        url.startsWith("devtools://") ||
        own.some((origin) => url === origin || url.startsWith(`${origin}/`))
      callback({ cancel: !local })
    })

    this.mainWindow.loadURL(startUrl).catch((err) => {
      console.error("Failed to load URL:", err)
    })

    // Show window after loading URL and center it
    this.mainWindow.once('ready-to-show', () => {
      if (this.mainWindow) {
        // Center the window first
        this.centerWindow()
        this.mainWindow.show()
        this.mainWindow.focus()
        this.mainWindow.setAlwaysOnTop(true)
        console.log("Window is now visible and centered")
      }
    })

    const bounds = this.mainWindow.getBounds()
    this.windowPosition = { x: bounds.x, y: bounds.y }
    this.windowSize = { width: bounds.width, height: bounds.height }

    this.setupWindowListeners()
    this.isWindowVisible = true
  }

  private setupWindowListeners(): void {
    if (!this.mainWindow) return

    this.mainWindow.on("move", () => {
      if (this.mainWindow) {
        const bounds = this.mainWindow.getBounds()
        this.windowPosition = { x: bounds.x, y: bounds.y }
      }
    })

    this.mainWindow.on("resize", () => {
      if (this.mainWindow) {
        const bounds = this.mainWindow.getBounds()
        this.windowSize = { width: bounds.width, height: bounds.height }
      }
    })

    // Resized by macOS itself (its own window edges, where it offers them):
    // remembered once the resizing is over.
    this.mainWindow.on("resized", () => {
      if (this.mainWindow && !this.drag) {
        const [width, height] = this.mainWindow.getSize()
        this.onSizeChosen({ width, height })
      }
    })

    this.mainWindow.on("closed", () => {
      this.mainWindow = null
      this.isWindowVisible = false
      this.windowPosition = null
      this.windowSize = null
    })
  }

  public getMainWindow(): BrowserWindow | null {
    return this.mainWindow
  }

  public hideMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      console.warn("Main window does not exist or is destroyed.")
      return
    }

    const bounds = this.mainWindow.getBounds()
    this.windowPosition = { x: bounds.x, y: bounds.y }
    this.windowSize = { width: bounds.width, height: bounds.height }
    this.mainWindow.hide()
    this.isWindowVisible = false
  }

  public showMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      console.warn("Main window does not exist or is destroyed.")
      return
    }

    if (this.windowPosition && this.windowSize) {
      this.mainWindow.setBounds({
        x: this.windowPosition.x,
        y: this.windowPosition.y,
        width: this.windowSize.width,
        height: this.windowSize.height
      })
    }

    this.mainWindow.showInactive()

    this.isWindowVisible = true
  }

  public toggleMainWindow(): void {
    if (this.isWindowVisible) {
      this.hideMainWindow()
    } else {
      this.showMainWindow()
    }
  }

  private centerWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return
    }

    const primaryDisplay = screen.getPrimaryDisplay()
    const workArea = primaryDisplay.workAreaSize
    
    // Get current window size or use defaults
    const windowBounds = this.mainWindow.getBounds()
    const windowWidth = windowBounds.width || 400
    const windowHeight = windowBounds.height || 600
    
    // Calculate center position
    const centerX = Math.floor((workArea.width - windowWidth) / 2)
    const centerY = Math.floor((workArea.height - windowHeight) / 2)
    
    // Set window position
    this.mainWindow.setBounds({
      x: centerX,
      y: centerY,
      width: windowWidth,
      height: windowHeight
    })
    
    // Update internal state
    this.windowPosition = { x: centerX, y: centerY }
    this.windowSize = { width: windowWidth, height: windowHeight }
  }

  public centerAndShowWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      console.warn("Main window does not exist or is destroyed.")
      return
    }

    this.centerWindow()
    this.mainWindow.show()
    this.mainWindow.focus()
    this.mainWindow.setAlwaysOnTop(true)
    this.isWindowVisible = true
    
    console.log(`Window centered and shown`)
  }
}
