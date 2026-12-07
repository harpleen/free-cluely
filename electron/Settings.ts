import { app } from "electron"
import fs from "node:fs"
import path from "node:path"
import { DEFAULT_FOLDERS, DEFAULT_MODEL, DEFAULT_VAULT_DIR } from "./config"
import { DEFAULT_TEXT_SIZE, savedSize, textSize, type Size } from "./sizing"

interface SettingsData {
  model: string
  // While a Gemini model is chosen: the model on this Mac that answers when
  // Gemini cannot, and writes the sum check.
  localModel: string
  // The Obsidian vault the notes are read from: an absolute path.
  vault: string
  // Vault folders whose files are indexed, relative to the vault.
  folders: string[]
  // Files left out: any file whose vault-relative path starts with an entry.
  skip: string[]
  // Files sent to the model in full with every question, such as a CV.
  pinned: string[]
  // Files describing how the user speaks. Sent in full as the rules for
  // wording an answer; never used as a source of facts.
  voice: string[]
  // While listening to a call: answer each question as soon as it has
  // been asked, without waiting for the "answer now" shortcut.
  listenAuto: boolean
  // Text size, as a percentage of the normal size (one of sizing.ts's).
  textSize: number
  // The window's size as last left, or null for the default.
  windowSize: Size | null
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

// What the app remembers between launches. Stored as a small JSON file in
// the app's own data folder, never in the repo: it names private files.
export class Settings {
  private readonly file = path.join(app.getPath("userData"), "settings.json")
  private data: SettingsData = {
    model: DEFAULT_MODEL,
    localModel: DEFAULT_MODEL,
    vault: DEFAULT_VAULT_DIR,
    folders: [...DEFAULT_FOLDERS],
    skip: [],
    pinned: [],
    voice: [],
    listenAuto: true,
    textSize: DEFAULT_TEXT_SIZE,
    windowSize: null
  }

  constructor() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"))
      if (typeof saved.model === "string" && saved.model) this.data.model = saved.model
      if (typeof saved.localModel === "string" && saved.localModel) this.data.localModel = saved.localModel
      if (typeof saved.vault === "string" && path.isAbsolute(saved.vault)) this.data.vault = saved.vault
      if (isStringList(saved.folders)) this.data.folders = saved.folders
      if (isStringList(saved.skip)) this.data.skip = saved.skip
      if (isStringList(saved.pinned)) this.data.pinned = saved.pinned
      if (isStringList(saved.voice)) this.data.voice = saved.voice
      if (typeof saved.listenAuto === "boolean") this.data.listenAuto = saved.listenAuto
      if (saved.textSize !== undefined) this.data.textSize = textSize(saved.textSize)
      this.data.windowSize = savedSize(saved.windowSize)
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

  get localModel(): string {
    return this.data.localModel
  }
  set localModel(name: string) {
    this.data.localModel = name
    this.save()
  }

  get listenAuto(): boolean {
    return this.data.listenAuto
  }
  set listenAuto(on: boolean) {
    this.data.listenAuto = on
    this.save()
  }

  get textSize(): number {
    return this.data.textSize
  }
  set textSize(size: number) {
    this.data.textSize = textSize(size)
    this.save()
  }

  get windowSize(): Size | null {
    return this.data.windowSize ? { ...this.data.windowSize } : null
  }
  set windowSize(size: Size | null) {
    const next = savedSize(size)
    const now = this.data.windowSize
    if (next && now && next.width === now.width && next.height === now.height) return
    this.data.windowSize = next
    this.save()
  }

  get vault(): string {
    return this.data.vault
  }

  // Points the app at another vault. Folder, file, pin and voice choices
  // are paths inside the old vault, so they are cleared with it.
  changeVault(dir: string): void {
    this.data.vault = dir
    this.data.folders = []
    this.data.skip = []
    this.data.pinned = []
    this.data.voice = []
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
