// Tests for how a note is split into passages (electron/NotesIndex.ts).
// A pinned note is sent to the model whole, rebuilt from these passages,
// so nothing in it may be lost on the way. Run with: npm test
import assert from "node:assert/strict"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { chunk } = require(path.join(root, "dist-electron/NotesIndex.js"))

// Everything a passage carries, as one string, to look for words in.
const all = (pieces) => pieces.map((p) => `${p.heading}\n${p.text}`).join("\n")

test("a short section under a heading is kept, and searched", () => {
  const pieces = chunk("# Languages\nEnglish, French\n\n# Work\nSales assistant at Acme Ltd.", true)
  const languages = pieces.find((p) => p.heading === "Languages")
  assert.equal(languages.text, "English, French")
  assert.equal(languages.scrap, undefined)
})

test("a heading with nothing under it is kept, unless the next heading carries it on", () => {
  const markdown = [
    "## Education",
    "### BSc Economics, Example University, 2019 to 2022",
    "### A levels: Maths, Economics",
    "## Languages",
    "**English (native)**",
    "**French (intermediate)**",
    "## Interests",
    "Chess"
  ].join("\n")
  const text = all(chunk(markdown, true))
  for (const fact of ["BSc Economics, Example University, 2019 to 2022", "A levels: Maths, Economics", "English (native)", "French (intermediate)", "Chess"]) {
    assert.ok(text.includes(fact), `lost: ${fact}`)
  }
  // "Education" is carried on by the headings under it, not kept alone.
  assert.equal(chunk(markdown, true).filter((p) => p.heading === "Education").length, 0)
})

test("lines in capitals in a Word CV are kept, with what is under them", () => {
  const word = ["ALEX EXAMPLE", "EXPERIENCE", "EXAMPLE TRADING LTD", "JUNIOR ANALYST", "March 2023 to August 2024. Priced daily contracts for the desk.", "LANGUAGES", "ENGLISH, FRENCH"].join("\n")
  const text = all(chunk(word, false))
  for (const fact of ["ALEX EXAMPLE", "EXAMPLE TRADING LTD", "JUNIOR ANALYST", "March 2023", "ENGLISH, FRENCH"]) {
    assert.ok(text.includes(fact), `lost: ${fact}`)
  }
})

test("a short line with no heading is kept but not searched, unless it is all the note has", () => {
  const cv = chunk("Alex Example\n\n# Work\nSales assistant at Acme Ltd from June to August 2024.", true)
  assert.deepEqual(cv[0], { heading: "", text: "Alex Example", scrap: true })
  const note = chunk("One month.", true)
  assert.deepEqual(note, [{ heading: "", text: "One month." }])
})

// ---------- what of the notes is sent (electron/gather.ts) ----------

const { NotesIndex } = require(path.join(root, "dist-electron/NotesIndex.js"))
const { fixedNotes, withoutDrafts, isExampleHeading } = require(path.join(root, "dist-electron/gather.js"))
const config = require(path.join(root, "dist-electron/config.js"))

// An index on disk holding the given files, built by chunk() as the app
// builds it, without any embedding (nothing here is searched).
function indexOf(files) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "fc-vault-"))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-index-"))
  const data = { version: 4, model: config.EMBED_MODEL, vault, updated: null, files: {} }
  for (const [file, markdown] of Object.entries(files)) {
    data.files[file] = { mtimeMs: 0, size: markdown.length, chunks: chunk(markdown, true).map((c) => ({ ...c, vector: "" })) }
  }
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(data))
  return new NotesIndex(dir, vault)
}

const STORY = [
  "# Stories",
  "## [Sales] Price list",
  "**A (Action):** Wrote a price list for the shop's second-hand bikes.",
  "**R (Result):** Sold 40 bikes in a month.",
  "**Reflection:** Suggested, confirm in your own words: a fixed price saves haggling time.",
  "## [Team] Rota",
  "**A (Action):** Drew up the weekend rota.",
  "**Reflection:** To be written by you."
].join("\n")

const VOICE = [
  "# Voice",
  "1. Open with \"So\".",
  "2. Keep to three short sentences.",
  "## Example: an answer about myself",
  "\"So the hardest thing I did was cycle to Paris, which cost me most of my savings.\""
].join("\n")

test("a suggested or unwritten field is sent as not recorded, and real fields are left alone", () => {
  const out = withoutDrafts(STORY)
  assert.ok(!out.includes("a fixed price saves haggling time"), "the suggested lesson was sent")
  assert.ok(!out.includes("To be written by you"))
  assert.match(out, /\*\*Reflection:\*\* Not recorded: the notes hold only a suggestion the user has not confirmed\./)
  assert.match(out, /\*\*Reflection:\*\* Not recorded: the user has not written it\./)
  for (const fact of ["Wrote a price list for the shop's second-hand bikes.", "Sold 40 bikes in a month.", "Drew up the weekend rota."]) {
    assert.ok(out.includes(fact), `lost: ${fact}`)
  }
  // Plain sentences that mention confirming or writing are not fields.
  const plain = "I was asked to confirm the order.\nNotes: to be read before the call."
  assert.equal(withoutDrafts(plain), plain)
  const said = "Status: Suggested to the manager, who did confirm it."
  assert.equal(withoutDrafts(said), said)
})

test("the pinned notes go without suggested lessons, and the voice file without its example answer", () => {
  const notes = indexOf({ "Career/stories.md": STORY, "Career/voice.md": VOICE })
  const fixed = fixedNotes(notes, { pinned: ["Career/stories.md"], voice: ["Career/voice.md"] })
  assert.ok(fixed.pinned.includes("Sold 40 bikes in a month."))
  assert.ok(!fixed.pinned.includes("a fixed price saves haggling time"), "a suggestion was sent as a note")
  assert.ok(!fixed.pinned.includes("To be written by you"))
  assert.ok(fixed.voice.includes("Keep to three short sentences."))
  assert.ok(!fixed.voice.includes("cycle to Paris"), "the voice file's example answer was sent")
  assert.ok(!fixed.voice.includes("savings"))
  // A heading that is not an example keeps its section.
  assert.equal(isExampleHeading("Voice > Talking through a sum"), false)
  assert.equal(isExampleHeading("Voice > Examples"), true)
})

test("with Gemini's cap the long pinned notes go whole, and a copy cut to the cap of the model on this Mac is kept for it (2.2.0)", () => {
  const config = require(path.join(root, "dist-electron/config.js"))
  const long = "# Notes\n\n" + "The imbalance price is worked out by Elexon. ".repeat(Math.ceil(config.PINNED_MAX_CHARS / 45) + 50)
  const notes = indexOf({ "Career/stories.md": STORY, "Work/long.md": long })
  const files = { pinned: ["Career/stories.md", "Work/long.md"], voice: [] }
  const local = fixedNotes(notes, files)
  assert.ok(!local.pinned.includes("--- long ---"), "a note over the cap was sent whole")
  assert.equal(local.pinnedLocal, undefined)
  const gemini = fixedNotes(notes, { ...files, cap: config.PINNED_MAX_CHARS_GEMINI })
  assert.ok(gemini.pinned.includes("--- long ---"))
  assert.ok(gemini.pinned.includes("Sold 40 bikes in a month."))
  assert.equal(gemini.pinnedLocal, local.pinned)
})

test("with no model on this Mac to index it (Ollama stopped), the voice file is still sent, and indexed again next time", async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "fc-vault-"))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-index-"))
  fs.mkdirSync(path.join(vault, "Career"))
  fs.writeFileSync(path.join(vault, "Career/voice.md"), VOICE)
  const real = globalThis.fetch
  const asked = []
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    throw new TypeError("fetch failed") // nothing listening on Ollama's port
  }
  try {
    const notes = new NotesIndex(dir, vault)
    const first = await notes.reindex(["Career"])
    assert.deepEqual(first.failedFiles, ["Career/voice.md"])
    assert.ok(asked.some((url) => url.endsWith("/api/embed")))
    const fixed = fixedNotes(notes, { pinned: [], voice: ["Career/voice.md"] })
    assert.ok(fixed.voice?.includes("Keep to three short sentences."), "the voice file was not sent")
    assert.ok(!fixed.voice.includes("cycle to Paris"), "the voice file's example answer was sent")
    assert.equal(fixed.any, true)
    assert.equal(notes.stats().chunks, 0) // kept as text, not searched
    // Kept across a restart, and tried again at the next indexing.
    const reopened = new NotesIndex(dir, vault)
    assert.ok(fixedNotes(reopened, { pinned: [], voice: ["Career/voice.md"] }).voice?.includes("Keep to three short sentences."))
    asked.length = 0
    const second = await reopened.reindex(["Career"])
    assert.deepEqual(second.failedFiles, ["Career/voice.md"])
    assert.ok(asked.some((url) => url.endsWith("/api/embed")), "the file was not tried again")
  } finally {
    globalThis.fetch = real
    fs.rmSync(vault, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the rules say a lesson, view or goal is a fact, and the voice guide holds none", () => {
  assert.match(config.NOTES_PROMPT, /A lesson, a reflection, a principle, a way of working, a motive, a view, a goal or a ranking is a fact about the user/)
  assert.match(config.VOICE_INTRO, /Nothing in the guide is a fact about the user/)
  assert.match(config.VOICE_INTRO, /only where the notes record one/)
})

test("a plain sum puts its figure first; puzzles, probability and estimates keep the guide's order", () => {
  assert.match(config.VOICE_INTRO, /for a plain sum \(arithmetic, a percentage, a quick conversion\), put the final figure on the first line/)
  assert.match(config.VOICE_INTRO, /Puzzles, probability and estimates keep the guide's order\./)
  // The working still follows the figure (all 60 of the tested answers had it).
  assert.match(config.VOICE_INTRO, /on the first line, as "So it's 36\.", then the working, then nothing more/)
  // The exception comes after the line that makes the guide govern order, so it is read as an exception to it.
  assert.ok(config.VOICE_INTRO.indexOf("One exception to the guide's order") > config.VOICE_INTRO.indexOf("follow the guide."))
})
