import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { EMBED_MODEL, OLLAMA_URL, PINNED_MAX_CHARS } from "./config"

// A searchable copy of the chosen vault folders.
//
// The vault is only ever READ here: readdir, stat, readFile and, for Word
// files, macOS's `textutil` printing text to standard output. Nothing in
// this file writes, moves or deletes anything inside the vault. The index
// itself is written to a folder outside the vault.

const INDEXABLE = new Set([".md", ".txt", ".docx"])
const SKIP_FILES = new Set(["claude.md", "skill.md", "memory.md"]) // instructions for an AI, not notes
const SKIP_DIRS = new Set(["node_modules", "__pycache__"])
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_CHUNK_CHARS = 1200
const MIN_CHUNK_CHARS = 40
const EMBED_BATCH = 16

interface StoredChunk {
  heading: string
  text: string
  vector: string // Float32Array, base64; empty for a scrap
  // A short piece with no heading over it (a name at the top of a CV). It
  // says too little to be worth finding by search, but it is part of the
  // file, so it is kept for when the file is sent whole.
  scrap?: true
}

interface StoredFile {
  mtimeMs: number
  size: number
  chunks: StoredChunk[]
}

// Raised whenever the way files are split changes, so that an index built
// the old way is rebuilt instead of being mixed with new passages.
// 3: short sections are no longer dropped (a pinned file lost "Languages:
// English, French" that way, and so did every answer). 4: nor are
// headings with nothing under them.
const INDEX_VERSION = 4

interface IndexData {
  version: number
  model: string
  vault: string // the vault this index was built from
  updated: string | null
  files: Record<string, StoredFile> // key: path relative to the vault
}

export interface FolderInfo {
  path: string // relative to the vault; "" is the vault's top level
  files: number
}

export interface Hit {
  file: string
  heading: string
  text: string
  score: number
}

interface LoadedChunk {
  file: string
  heading: string
  text: string
  vector: Float32Array
}

function emptyIndex(vault: string): IndexData {
  return { version: INDEX_VERSION, model: EMBED_MODEL, vault, updated: null, files: {} }
}

function isIndexable(name: string): boolean {
  if (name.startsWith(".") || name.startsWith("~$")) return false
  if (SKIP_FILES.has(name.toLowerCase())) return false
  return INDEXABLE.has(path.extname(name).toLowerCase())
}

// A file is left out when its vault-relative path starts with a skip entry.
// "Folder/Round notes" therefore covers every file whose name starts so.
export function isSkipped(file: string, skip: string[]): boolean {
  return skip.some((entry) => entry && file.startsWith(entry))
}

// ---------- reading files ----------

function docxToText(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/textutil",
      ["-convert", "txt", "-stdout", file],
      { maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    )
  })
}

async function readText(file: string): Promise<string> {
  if (path.extname(file).toLowerCase() === ".docx") return docxToText(file)
  return fs.promises.readFile(file, "utf8")
}

// ---------- splitting into passages ----------

// Cuts a long section at paragraph breaks, then at line breaks, so no
// passage is longer than MAX_CHUNK_CHARS.
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK_CHARS) return [text]
  const pieces: string[] = []
  let current = ""
  const push = () => {
    if (current.trim()) pieces.push(current.trim())
    current = ""
  }
  for (const paragraph of text.split(/\n\s*\n/)) {
    const units = paragraph.length > MAX_CHUNK_CHARS ? paragraph.split("\n") : [paragraph]
    for (let unit of units) {
      while (unit.length > MAX_CHUNK_CHARS) {
        push()
        pieces.push(unit.slice(0, MAX_CHUNK_CHARS))
        unit = unit.slice(MAX_CHUNK_CHARS)
      }
      if (current.length + unit.length + 2 > MAX_CHUNK_CHARS) push()
      current += (current ? "\n" : "") + unit
    }
    current += "\n"
  }
  push()
  return pieces
}

// Markdown: a new passage at every heading. Word and plain text: a new
// passage at every line in capitals, which is how CV sections are titled.
export function chunk(text: string, isMarkdown: boolean): { heading: string; text: string; scrap?: true }[] {
  let body = text.replace(/\r\n/g, "\n")
  if (isMarkdown) body = body.replace(/^---\n[\s\S]*?\n---\n/, "") // frontmatter

  const sections: { heading: string; lines: string[] }[] = [{ heading: "", lines: [] }]
  const trail: string[] = [] // heading path for Markdown, e.g. "Experience > 2026"

  for (const line of body.split("\n")) {
    const md = isMarkdown ? /^(#{1,6})\s+(.*)$/.exec(line) : null
    // A line that is bold from end to end works as a heading too. Notes of
    // prepared interview answers are written this way: "**Why energy?**"
    // followed by the answer, so each question becomes its own passage.
    const bold = isMarkdown ? /^\*\*([^*]+)\*\*\s*$/.exec(line.trim()) : null
    const caps = !isMarkdown && /^[A-Z][A-Z &/,-]{3,48}$/.test(line.trim())
    if (md) {
      trail.length = md[1].length - 1
      trail[md[1].length - 1] = md[2].trim()
      sections.push({ heading: trail.filter(Boolean).join(" > "), lines: [] })
    } else if (bold) {
      trail.length = 6
      trail[6] = bold[1].trim()
      sections.push({ heading: trail.filter(Boolean).join(" > "), lines: [] })
    } else if (caps) {
      sections.push({ heading: line.trim(), lines: [] })
    } else {
      sections[sections.length - 1].lines.push(line)
    }
  }

  // Every piece of the file is kept, in order, so that a pinned file is
  // sent whole. A short piece under a heading is a fact ("Languages" over
  // "English, French") and is searched like any other. So is a heading
  // with nothing under it ("ENGLISH, FRENCH" in a Word CV, a bold line
  // followed by another), unless the next heading carries it on as part of
  // its own path ("Education" before "Education > BSc..."). A short piece
  // with no heading is a scrap: kept, but not searched, unless it is all
  // the file has ("One month." in a note called "Notice period").
  const out: { heading: string; text: string; scrap?: true }[] = []
  sections.forEach((section, at) => {
    const content = section.lines.join("\n").trim()
    if (!content) {
      const next = sections[at + 1]
      if (section.heading && !next?.heading.startsWith(`${section.heading} > `)) {
        out.push({ heading: section.heading, text: section.heading.split(" > ").pop() ?? section.heading })
      }
      return
    }
    for (const piece of splitLong(content)) {
      if (!section.heading && piece.length < MIN_CHUNK_CHARS) out.push({ heading: "", text: piece, scrap: true })
      else out.push({ heading: section.heading, text: piece })
    }
  })
  if (out.every((piece) => piece.scrap)) for (const piece of out) delete piece.scrap
  return out
}

// ---------- vectors ----------

async function embed(inputs: string[]): Promise<Float32Array[]> {
  let response: Response
  try {
    response = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Kept in memory as long as the chat model is, so that the search
      // for a question does not first wait for this model to load.
      body: JSON.stringify({ model: EMBED_MODEL, input: inputs, truncate: true, keep_alive: "30m" })
    })
  } catch {
    throw new Error("Ollama is not running, so the notes cannot be searched.")
  }
  if (response.status === 404) {
    throw new Error(`The embedding model is not installed. Run \`ollama pull ${EMBED_MODEL}\` in a terminal.`)
  }
  if (!response.ok) throw new Error(`Ollama could not embed text (${response.status}).`)
  const data = (await response.json()) as { embeddings: number[][] }
  return data.embeddings.map((v) => {
    // Normalise, so a dot product later is the cosine similarity.
    const vector = Float32Array.from(v)
    let norm = 0
    for (const x of vector) norm += x * x
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < vector.length; i++) vector[i] /= norm
    return vector
  })
}

const encode = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64")
const decode = (s: string) => {
  const b = Buffer.from(s, "base64")
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4).slice()
}

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? [])

// The words of a question or heading that carry its subject: "Tell me
// about yourself" -> {yourself}; "Why energy?" -> {energy}.
const COMMON = new Set(
  "a an the of to in on for and or but is are was were be been do does did have has had you your yours i me my we us our it this that as by from with at what why how when where which who tell about time give describe example question questions".split(
    " "
  )
)
const keywords = (text: string) =>
  new Set((text.toLowerCase().match(/[a-z][a-z0-9-]*/g) ?? []).filter((w) => !COMMON.has(w)))

// Similarity scores here run from about 0.5 (unrelated) to 0.75 (close),
// so 0.15 is enough to lift an exact heading match to the top without
// letting a one-word overlap outrank a clearly closer passage.
const HEADING_BOOST = 0.15

// True when two passages are nearly the same text, such as one CV bullet
// repeated across four versions of the CV.
function nearDuplicate(a: Set<string>, b: Set<string>): boolean {
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared || 1) > 0.8
}

// ---------- the index ----------

// Why the notes folder cannot be read. "not-allowed" is macOS's own
// refusal: a folder under Documents, Desktop or Downloads is closed to an
// app until the user says yes to macOS's question about it, or switches
// the app on under Privacy & Security > Files & Folders. "missing" is
// everything else: moved, renamed, or on a drive that is not attached.
export class NotesUnreadable extends Error {
  constructor(
    readonly reason: "not-allowed" | "missing",
    vault: string
  ) {
    super(
      reason === "not-allowed"
        ? `macOS has not allowed this app to read the notes folder (${vault}).`
        : `the notes folder cannot be read (${vault}). The notes as last indexed are still in use.`
    )
  }
}

export class NotesIndex {
  private readonly file: string
  private readonly dir: string
  private readonly vault: string
  private data: IndexData
  private chunks: LoadedChunk[] = []
  private working = false

  // `dir` is where the index is kept; `vault` is the folder the notes are
  // read from. Both are absolute paths.
  constructor(dir: string, vault: string) {
    this.dir = dir
    this.vault = vault
    const inside = path.relative(vault, path.resolve(dir))
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      throw new Error("The index folder must not be inside the vault.")
    }
    this.file = path.join(dir, "index.json")
    this.data = emptyIndex(vault)
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as IndexData
      // An index built from another vault holds that vault's text under
      // paths that mean something else here, so it is not reused.
      if (saved.version === INDEX_VERSION && saved.model === EMBED_MODEL && saved.vault === vault) {
        this.data = saved
      }
    } catch {
      // No index yet, or one from another model or vault: start empty.
    }
    this.load()
  }

  private load(): void {
    this.chunks = []
    for (const [file, entry] of Object.entries(this.data.files)) {
      for (const c of entry.chunks) {
        if (c.scrap) continue // part of the file, not something to search for
        this.chunks.push({ file, heading: c.heading, text: c.text, vector: decode(c.vector) })
      }
    }
  }

  isWorking(): boolean {
    return this.working
  }

  stats(): { dir: string; files: number; chunks: number; updated: string | null } {
    return {
      dir: this.dir,
      files: Object.keys(this.data.files).length,
      chunks: this.chunks.length,
      updated: this.data.updated
    }
  }

  // Every vault folder that directly holds at least one file we can index.
  async listFolders(): Promise<FolderInfo[]> {
    const found: FolderInfo[] = []
    const walk = async (relative: string): Promise<void> => {
      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(path.join(this.vault, relative), { withFileTypes: true })
      } catch {
        return
      }
      const files = entries.filter((e) => e.isFile() && isIndexable(e.name)).length
      if (files > 0) found.push({ path: relative, files })
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) {
          await walk(path.join(relative, e.name))
        }
      }
    }
    await walk("")
    return found.sort((a, b) => a.path.localeCompare(b.path))
  }

  // The indexable files directly inside the given folders. Folders that
  // could not be read (renamed, moved, deleted) are added to `unreadable`,
  // and files too big to be read to `tooBig`, when they are given.
  async listFiles(folders: string[], unreadable?: string[], tooBig?: string[]): Promise<Map<string, fs.Stats>> {
    const files = new Map<string, fs.Stats>()
    for (const folder of folders) {
      const absolute = path.join(this.vault, folder)
      const inVault = path.relative(this.vault, absolute)
      if (inVault.startsWith("..") || path.isAbsolute(inVault)) continue
      let names: string[]
      try {
        names = await fs.promises.readdir(absolute)
      } catch {
        unreadable?.push(folder)
        continue
      }
      for (const name of names.sort()) {
        if (!isIndexable(name)) continue
        const stat = await fs.promises.stat(path.join(absolute, name)).catch(() => null)
        if (!stat?.isFile()) continue
        if (stat.size <= MAX_FILE_BYTES) files.set(path.join(folder, name), stat)
        else tooBig?.push(path.join(folder, name))
      }
    }
    return files
  }

  // Whether the notes folder can be read now. It is listed, not merely
  // looked at, because listing is the thing macOS guards. While macOS has
  // its question on screen and unanswered, this does not return.
  async vaultAccess(): Promise<"ok" | "not-allowed" | "missing"> {
    try {
      await fs.promises.readdir(this.vault)
      return "ok"
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === "EPERM" || code === "EACCES" ? "not-allowed" : "missing"
    }
  }

  // Brings the index in line with the chosen folders, leaving out any file
  // whose path starts with an entry in `skip`. Files that have not changed
  // since they were last indexed are kept as they are.
  async reindex(
    folders: string[],
    skip: string[] = [],
    options: { full?: boolean } = {},
    onProgress: (done: number, total: number, file: string) => void = () => {}
  ): Promise<{
    indexed: number
    kept: number
    removed: number
    failed: string[]
    failedFiles: string[]
    gaveUp: boolean // the first files all failed: Ollama is down or has no embedding model
    unreadable: string[]
    tooBig: string[]
  }> {
    if (this.working) throw new Error("Already indexing.")
    this.working = true
    try {
      // If the notes folder itself cannot be read (macOS has not allowed
      // it, or it has been moved, renamed, or is on a drive that is not
      // attached), stop here and keep the index. Going on would find no
      // files, take that to mean none are wanted any more, and wipe the
      // index that answers are still being drawn from.
      const access = await this.vaultAccess()
      if (access !== "ok") throw new NotesUnreadable(access, this.vault)
      // A full rebuild starts from nothing, and is built apart from the
      // index in use, which answers go on being drawn from until the new
      // one is swapped in at step 4. Any other run works on the index in
      // use, a file at a time.
      const previous = this.data
      const target = options.full ? emptyIndex(this.vault) : this.data

      // 1. What should be in the index.
      const unreadable: string[] = []
      const big: string[] = []
      const wanted = await this.listFiles(folders, unreadable, big)
      for (const file of [...wanted.keys()]) {
        if (isSkipped(file, skip)) wanted.delete(file)
      }
      const tooBig = big.filter((file) => !isSkipped(file, skip))

      // 2. Drop what is no longer wanted. A chosen folder that cannot be
      // read is the same case as the whole notes folder above, one level
      // down: its files stay in the index as they were, and the caller is
      // told, so that a renamed folder does not silently take a pinned CV
      // out of every answer.
      const kept = (file: string) => {
        const folder = path.dirname(file)
        return unreadable.includes(folder === "." ? "" : folder)
      }
      if (target !== previous) {
        for (const [file, entry] of Object.entries(previous.files)) if (kept(file)) target.files[file] = entry
      }
      let removed = 0
      for (const file of Object.keys(target.files)) {
        if (!wanted.has(file) && !kept(file)) {
          delete target.files[file]
          removed++
        }
      }

      // 3. Index what is new or changed.
      const todo = [...wanted].filter(([file, stat]) => {
        const have = target.files[file]
        return !have || have.mtimeMs !== stat.mtimeMs || have.size !== stat.size
      })
      const failed: string[] = []
      const failedFiles: string[] = []
      let done = 0
      let gaveUp = false
      for (const [file, stat] of todo) {
        onProgress(done, todo.length, file)
        let pieces: { heading: string; text: string; scrap?: true }[] | null = null
        try {
          const text = await readText(path.join(this.vault, file))
          pieces = chunk(text, path.extname(file).toLowerCase() === ".md")
          const title = path.basename(file, path.extname(file))
          // Scraps are stored as they are; everything else gets a vector.
          const searched = pieces.filter((p) => !p.scrap)
          const vectors: Float32Array[] = []
          for (let i = 0; i < searched.length; i += EMBED_BATCH) {
            const batch = searched.slice(i, i + EMBED_BATCH)
            vectors.push(
              ...(await embed(batch.map((p) => `search_document: ${title}${p.heading ? " - " + p.heading : ""}\n${p.text}`)))
            )
          }
          let next = 0
          const stored: StoredChunk[] = pieces.map((p) =>
            p.scrap ? { heading: "", text: p.text, vector: "", scrap: true } : { ...p, vector: encode(vectors[next++]) }
          )
          target.files[file] = { mtimeMs: stat.mtimeMs, size: stat.size, chunks: stored }
        } catch (error) {
          failed.push(`${file}: ${error instanceof Error ? error.message : String(error)}`)
          failedFiles.push(file)
          // A file that could not be read this time keeps the copy the
          // index had of it, if it had one.
          const before = previous.files[file]
          if (before) target.files[file] = before
          // One that was read but could not be given vectors (no model on
          // this Mac to make them: an 8 GB Mac runs without Ollama) is kept
          // as text only, so that a pinned or Voice file still goes with
          // every question. Not searched; tried again at the next indexing
          // (a time of 0 never matches the file's).
          if (pieces) target.files[file] = { mtimeMs: 0, size: stat.size, chunks: pieces.map((p) => ({ heading: p.heading, text: p.text, vector: "", scrap: true })) }
          // If the first three files all fail, the cause is Ollama, not the
          // files: stop instead of failing hundreds the same way.
          if (failed.length === done + 1 && failed.length >= 3) {
            gaveUp = true
            break
          }
        }
        done++
      }

      // A full rebuild that got nowhere (Ollama is not running, or its
      // embedding model is missing) must not replace a good index with an
      // empty one: the index in use stays, and the caller is told.
      if (target !== previous && gaveUp) {
        throw new Error(`the index was left as it was, because Ollama could not read the files. ${failed[0]}`)
      }

      // 4. Save, by writing a new file and swapping it in.
      this.data = target
      this.data.updated = new Date().toISOString()
      fs.mkdirSync(this.dir, { recursive: true })
      const temporary = this.file + ".tmp"
      fs.writeFileSync(temporary, JSON.stringify(this.data))
      fs.renameSync(temporary, this.file)
      this.load()
      onProgress(todo.length, todo.length, "")
      return {
        indexed: todo.length - failed.length,
        kept: wanted.size - todo.length,
        removed,
        failed,
        failedFiles,
        gaveUp,
        unreadable,
        tooBig
      }
    } finally {
      this.working = false
    }
  }

  // How many passages each indexed file has.
  passageCounts(): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const [file, entry] of Object.entries(this.data.files)) {
      counts[file] = entry.chunks.filter((c) => !c.scrap).length
    }
    return counts
  }

  // Has Ollama keep the embedding model in memory, when there is anything
  // for it to search: files that are indexed and not among `sentWhole`.
  // Without this the first searched question of a call waits a second for
  // that model to load. Failing is harmless: the search itself reports it.
  async keepSearchReady(sentWhole: string[]): Promise<void> {
    if (!this.chunks.some((c) => !sentWhole.includes(c.file))) return
    try {
      await embed(["ready"])
    } catch {
      // Ollama is not running: the next search will say so.
    }
  }

  // The whole text of the pinned files, as indexed, for sending with every
  // question. Together they may take `maxChars`, so that they cannot fill
  // the model's memory. A file is sent whole or not at all: a file cut
  // short would be answered from as though it were complete, and the part
  // cut off could not be found by search either, since pinned files are
  // left out of it. A file that does not fit stays in the search instead
  // (see tooLong). `leaveOut` names sections, by their heading path, that
  // are never sent (a voice file's worked examples: see gather.ts).
  pinnedText(
    pinned: string[],
    maxChars = PINNED_MAX_CHARS,
    leaveOut?: (heading: string) => boolean
  ): { file: string; text: string }[] {
    const out: { file: string; text: string }[] = []
    let room = maxChars
    for (const file of pinned) {
      const entry = this.data.files[file]
      if (!entry) continue
      // A heading with nothing under it was stored with its own words as
      // its text: said once, not twice.
      const said = (c: StoredChunk) =>
        !c.heading ? c.text : c.text === c.heading.split(" > ").pop() ? c.heading : `${c.heading}\n${c.text}`
      const text = entry.chunks
        .filter((c) => !leaveOut?.(c.heading))
        .map(said)
        .join("\n\n")
      if (text.length > room) continue
      room -= text.length
      out.push({ file, text })
    }
    return out
  }

  // The pinned files that are indexed but did not fit within `maxChars`
  // alongside the ones before them.
  tooLong(pinned: string[], maxChars = PINNED_MAX_CHARS, leaveOut?: (heading: string) => boolean): string[] {
    const sent = new Set(this.pinnedText(pinned, maxChars, leaveOut).map((p) => p.file))
    return pinned.filter((file) => this.data.files[file] && !sent.has(file))
  }

  // The passages closest in meaning to the question, best first. Leaves
  // out the pinned files (the model already has them), near-identical
  // repeats, and more than `perFile` passages from any one file.
  async search(question: string, count: number, pinned: string[] = [], perFile = 2): Promise<Hit[]> {
    const pool = this.chunks.filter((c) => !pinned.includes(c.file))
    if (pool.length === 0) return []
    const [query] = await embed([`search_query: ${question}`])
    const asked = keywords(question)
    const scored = pool.map((c) => {
      let score = 0
      for (let i = 0; i < query.length; i++) score += query[i] * c.vector[i]
      // Closeness in meaning alone can miss the obvious: a passage whose
      // heading IS the question ("Tell me about yourself"). So a passage
      // gains up to HEADING_BOOST by how much of its own heading's key
      // words appear in the question.
      const heading = keywords(c.heading.split(" > ").pop() ?? "")
      if (heading.size > 0) {
        let shared = 0
        for (const w of heading) if (asked.has(w)) shared++
        score += HEADING_BOOST * (shared / heading.size)
      }
      return { c, score }
    })
    scored.sort((a, b) => b.score - a.score)

    const hits: Hit[] = []
    const seen = this.chunks.filter((c) => pinned.includes(c.file)).map((c) => words(c.text))
    const taken: Record<string, number> = {}
    for (const { c, score } of scored) {
      if (hits.length >= count) break
      if ((taken[c.file] ?? 0) >= perFile) continue
      const bag = words(c.text)
      if (seen.some((s) => nearDuplicate(s, bag))) continue
      seen.push(bag)
      taken[c.file] = (taken[c.file] ?? 0) + 1
      hits.push({ file: c.file, heading: c.heading, text: c.text, score })
    }
    return hits
  }
}
