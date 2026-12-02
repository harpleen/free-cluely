import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

// The app's small native program (native/helper, written in Swift), which
// does the things only macOS's own frameworks can: reading text from a
// screenshot, and listening to the Mac's sound.

// In a built app the helper sits in the app's Resources folder; when run
// from source it is where `npm run build:native` put it.
export function helperPath(): string | null {
  const places = [
    path.join(process.resourcesPath ?? "", "fc-helper"),
    path.join(__dirname, "..", "dist-native", "fc-helper")
  ]
  return places.find((place) => fs.existsSync(place)) ?? null
}

// The lines of text macOS can read in an image file, in reading order.
// Empty when there is no helper, no text, or the reading fails: the caller
// then falls back to showing the image to the model.
export function readScreenText(imageFile: string): Promise<string[]> {
  const helper = helperPath()
  if (!helper) return Promise.resolve([])
  return new Promise((resolve) => {
    execFile(helper, ["ocr", imageFile], { timeout: 8000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve([])
      try {
        const result = JSON.parse(stdout) as { lines?: { text?: unknown }[] }
        resolve(
          (result.lines ?? [])
            .map((line) => (typeof line.text === "string" ? line.text.trim() : ""))
            .filter(Boolean)
        )
      } catch {
        resolve([])
      }
    })
  })
}
