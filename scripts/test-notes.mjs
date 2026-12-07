// Tests for how a note is split into passages (electron/NotesIndex.ts).
// A pinned note is sent to the model whole, rebuilt from these passages,
// so nothing in it may be lost on the way. Run with: npm test
import assert from "node:assert/strict"
import { createRequire } from "node:module"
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
