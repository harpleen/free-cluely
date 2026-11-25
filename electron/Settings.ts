import { app } from "electron"
import fs from "node:fs"
import path from "node:path"
import { DEFAULT_MODEL } from "./config"

interface SettingsData {
  model: string
}

// The one thing the app remembers between launches: which model to use.
// Stored as a small JSON file in the app's own data folder.
export class Settings {
  private readonly file = path.join(app.getPath("userData"), "settings.json")
  private data: SettingsData = { model: DEFAULT_MODEL }

  constructor() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"))
      if (typeof saved.model === "string" && saved.model) {
        this.data.model = saved.model
      }
    } catch {
      // No settings file yet: keep the defaults.
    }
  }

  get model(): string {
    return this.data.model
  }

  set model(name: string) {
    this.data.model = name
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2))
  }
}
