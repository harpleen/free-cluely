import { app, nativeImage, systemPreferences } from "electron"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { readScreenText } from "./Helper"

export interface Screenshot {
  // The text macOS read in the screenshot, line by line in reading order.
  // Empty when it found none or the native helper is missing.
  lines: string[]
  // The screenshot as a base64 PNG for the model. Made only when asked
  // for: for the picture shortcut, or when there is no text to go on.
  image: () => string
  preview: string // small data: URL for the chat
}

// Takes a screenshot with macOS's own `screencapture` command. The file
// exists only for the moment between capture and reading it back; nothing
// is kept on disk afterwards.
export class ScreenshotHelper {
  private readonly dir = path.join(app.getPath("temp"), "free-cluely-shots")

  constructor() {
    this.clearAll()
  }

  // Removes anything a crashed earlier run may have left behind.
  clearAll(): void {
    fs.rmSync(this.dir, { recursive: true, force: true })
  }

  // macOS only lets an app see other windows once Screen Recording is
  // allowed for it. Without that, a capture shows the wallpaper alone.
  hasPermission(): boolean {
    return systemPreferences.getMediaAccessStatus("screen") === "granted"
  }

  async capture(hideWindow: () => void, showWindow: () => void): Promise<Screenshot> {
    fs.mkdirSync(this.dir, { recursive: true })
    const file = path.join(this.dir, `${randomUUID()}.png`)

    try {
      hideWindow()
      try {
        // Give macOS a moment to take the window off the screen.
        await new Promise((resolve) => setTimeout(resolve, 150))
        await new Promise<void>((resolve, reject) => {
          // -x: no shutter sound. Arguments are passed as a list, so a path
          // with spaces is safe.
          execFile("/usr/sbin/screencapture", ["-x", "-t", "png", file], (error) =>
            error ? reject(error) : resolve()
          )
        })
      } finally {
        // The screen is captured: bring the window back before the reading
        // starts, so the wait is not spent looking at nothing.
        showWindow()
      }

      // Read the text at full size, where small print is sharpest, while
      // the picture is loaded for the chat.
      const [buffer, lines] = await Promise.all([fs.promises.readFile(file), readScreenText(file)])
      const full = nativeImage.createFromBuffer(buffer)
      if (full.isEmpty()) throw new Error("The screenshot came back empty.")
      const forChat = full.resize({ width: 480, quality: "good" })

      return {
        lines,
        // A Retina screenshot is several megabytes. 1600 pixels wide keeps
        // text readable for the model at a fraction of the size.
        image: () => {
          const { width } = full.getSize()
          const forModel = width > 1600 ? full.resize({ width: 1600, quality: "best" }) : full
          return forModel.toPNG().toString("base64")
        },
        preview: `data:image/jpeg;base64,${forChat.toJPEG(70).toString("base64")}`
      }
    } finally {
      await fs.promises.rm(file, { force: true })
    }
  }
}
