import { app } from "electron"
import fs from "node:fs"
import path from "node:path"
import { DEFAULT_FOLDERS, DEFAULT_MODEL } from "./config"

interface SettingsData {
  model: string
  // Vault folders whose files are indexed, relative to the vault.
  folders: string[]
  // Files left out: any file whose vault-relative path starts with an entry.
  skip: string[]
  // Files sent to the model in full with every question, such as a CV.
  pinned: string[]
  // Files describing how the user speaks. Sent in full as the rules for
  // wording an answer; never used as a source of facts.
  voice: string[]
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

// What the app remembers between launches. Stored as a small JSON file in
// the app's own data folder, never in the repo: it names private files.
export class Settings {
  private readonly file = path.join(app.getPath("userData"), "settings.json")
  private data: SettingsData = {
    model: DEFAULT_MODEL,
    folders: [...DEFAULT_FOLDERS],
    skip: [],
    pinned: [],
    voice: []
  }

  constructor() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"))
      if (typeof saved.model === "string" && saved.model) this.data.model = saved.model
      if (isStringList(saved.folders)) this.data.folders = saved.folders
      if (isStringList(saved.skip)) this.data.skip = saved.skip
      if (isStringList(saved.pinned)) this.data.pinned = saved.pinned
      if (isStringList(saved.voice)) this.data.voice = saved.voice
    } catch {
      // No settings file yet: keep the defaults.
    }
  }

  get model(): string {
    return this.data.model
  }
  set model(name: string) {
    this.data.model = name
    this.save()
  }

  get folders(): string[] {
    return [...this.data.folders]
  }
  set folders(list: string[]) {
    this.data.folders = [...list]
    this.save()
  }

  get skip(): string[] {
    return [...this.data.skip]
  }
  set skip(list: string[]) {
    this.data.skip = [...list]
    this.save()
  }

  get pinned(): string[] {
    return [...this.data.pinned]
  }
  set pinned(list: string[]) {
    this.data.pinned = [...list]
    this.save()
  }

  get voice(): string[] {
    return [...this.data.voice]
  }
  set voice(list: string[]) {
    this.data.voice = [...list]
    this.save()
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2))
  }
}
