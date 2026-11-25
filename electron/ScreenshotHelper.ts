import { app, nativeImage, systemPreferences } from "electron"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export interface Screenshot {
  image: string // base64 PNG for the model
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

      const full = nativeImage.createFromBuffer(await fs.promises.readFile(file))
      if (full.isEmpty()) throw new Error("The screenshot came back empty.")

      // A Retina screenshot is several megabytes. 1600 pixels wide keeps
      // text readable for the model at a fraction of the size.
      const { width } = full.getSize()
      const forModel = width > 1600 ? full.resize({ width: 1600, quality: "best" }) : full
      const forChat = full.resize({ width: 480, quality: "good" })

      return {
        image: forModel.toPNG().toString("base64"),
        preview: `data:image/jpeg;base64,${forChat.toJPEG(70).toString("base64")}`
      }
    } finally {
      await fs.promises.rm(file, { force: true })
      showWindow()
    }
  }
}
