// Times the app's own requests against one or more local models.
//
//   npm run bench -- --questions .bench/questions.json --models bonsai-2:9b,gemma4:12b
//
// It runs the compiled main-process code (dist-electron), so the prompts,
// the notes search and the request settings are exactly the app's. The
// vault, folders, pinned and voice files come from the app's settings.json
// unless a flag overrides them. Quit the app first: this takes the model
// out of memory before and after each run.
//
// Flags:
//   --questions <file>   JSON list of { "id": "...", "text": "..." }   (required)
//   --models <a,b,c>     Ollama model names; default: the app's current model, or
//                        its stand-in while a Gemini model is chosen
//   --out <dir>          where the results go; default: .bench/results
//   --voice <path|none>  vault-relative voice file to use instead of the saved one
//   --pinned <a|b|none>  vault-relative pinned files instead of the saved ones, separated by |
//   --label <text>       added to the result file names
//   --keep-chat          do not reset the chat between questions
//
// Nothing here is sent anywhere but Ollama on this Mac. The results hold
// text from your notes: .bench/ is ignored by git, keep it that way.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

// ---------- arguments ----------

const args = process.argv.slice(2)
const flag = (name) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}
const has = (name) => args.includes(`--${name}`)

const questionsFile = flag("questions")
if (!questionsFile) {
  console.error("Give the questions file: npm run bench -- --questions .bench/questions.json")
  process.exit(1)
}
const questions = JSON.parse(fs.readFileSync(path.resolve(root, questionsFile), "utf8"))
const outDir = path.resolve(root, flag("out") ?? ".bench/results")
const label = flag("label") ? `-${flag("label")}` : ""

// ---------- the app's own code and settings ----------

execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "electron/tsconfig.json"], {
  cwd: root,
  stdio: "inherit"
})
const config = require(path.join(root, "dist-electron/config.js"))
const { OllamaClient } = require(path.join(root, "dist-electron/OllamaClient.js"))
const { NotesIndex } = require(path.join(root, "dist-electron/NotesIndex.js"))
const { fixedNotes, gatherNotes } = require(path.join(root, "dist-electron/gather.js"))
const { isGemini } = require(path.join(root, "dist-electron/Gemini.js"))

const settingsFile = path.join(os.homedir(), "Library", "Application Support", "free-cluely", "settings.json")
let saved = {}
try {
  saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"))
} catch {
  console.error(`No settings at ${settingsFile}: using the defaults in electron/config.ts.`)
}
const vault = saved.vault ?? config.DEFAULT_VAULT_DIR
const folders = saved.folders ?? config.DEFAULT_FOLDERS
const skip = saved.skip ?? []
const files = { pinned: saved.pinned ?? [], voice: saved.voice ?? [] }
if (flag("voice")) files.voice = flag("voice") === "none" ? [] : [flag("voice")]
if (flag("pinned")) files.pinned = flag("pinned") === "none" ? [] : flag("pinned").split("|")
const current = isGemini(saved.model ?? "") ? saved.localModel : saved.model
const models = (flag("models") ?? current ?? config.DEFAULT_MODEL).split(",").map((m) => m.trim()).filter(Boolean)
const paid = models.find(isGemini)
if (paid) {
  console.error(`${paid} is one of Gemini's models, which charge: this times only models on this Mac.`)
  process.exit(1)
}

// ---------- helpers ----------

const ms = (n) => `${(n / 1000).toFixed(2)} s`
const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const wordCount = (text) => text.trim().split(/\s+/).filter(Boolean).length

async function ollama(pathname, body) {
  const response = await fetch(`${config.OLLAMA_URL}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })
  return response.json()
}

// Takes a model out of memory, so the next one is timed from a fair start.
const unload = (model) => ollama("/api/generate", { model, keep_alive: 0 }).catch(() => {})

// Ollama ends every chat reply with its own counts: how many prompt tokens
// it had to read (tokens it already held from the last request are not
// read again) and how fast it read and wrote. The app ignores them; here a
// copy of each streamed reply is read to the end to pick them up.
let lastStats = null
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const response = await realFetch(url, init)
  if (String(url).endsWith("/api/chat") && response.ok && response.body) {
    lastStats = response
      .clone()
      .text()
      .then((body) => {
        const lines = body.trim().split("\n")
        const last = JSON.parse(lines[lines.length - 1])
        const perSecond = (count, nanos) => (count && nanos ? Math.round(count / (nanos / 1e9)) : null)
        return {
          promptTokensRead: last.prompt_eval_count ?? null,
          promptReadMs: last.prompt_eval_duration ? Math.round(last.prompt_eval_duration / 1e6) : null,
          promptTokensPerSecond: perSecond(last.prompt_eval_count, last.prompt_eval_duration),
          answerTokens: last.eval_count ?? null,
          answerTokensPerSecond: perSecond(last.eval_count, last.eval_duration),
          loadMs: last.load_duration ? Math.round(last.load_duration / 1e6) : null
        }
      })
      .catch(() => null)
  }
  return response
}

// ---------- run ----------

const notes = new NotesIndex(path.join(root, ".index"), vault)
const indexed = await notes.reindex(folders, skip)
console.log(
  `Vault: ${vault}\nIndex: ${notes.stats().files} files, ${notes.stats().chunks} passages` +
    ` (${indexed.indexed} read now, ${indexed.kept} unchanged${indexed.failed.length ? `, ${indexed.failed.length} FAILED: ${indexed.failed[0]}` : ""})` +
    `\nPinned: ${files.pinned.join(", ") || "none"}\nVoice: ${files.voice.join(", ") || "none"}\n`
)

fs.mkdirSync(outDir, { recursive: true })
const summary = []

for (const model of models) {
  const client = new OllamaClient(model)
  // The rules for notes apply once note folders are in use: see fixed() in
  // main.ts.
  const fixed = fixedNotes(notes, files)
  client.setFixed(folders.length > 0 ? { ...fixed, any: true } : fixed)

  // Start-up: load the model and have it read the fixed part of the prompt.
  await unload(model)
  const warmStart = performance.now()
  await client.warm()
  const warmMs = performance.now() - warmStart

  const rows = []
  for (const question of questions) {
    if (!has("keep-chat")) client.reset()
    const start = performance.now()
    let first = null
    let error = null
    let found = null
    try {
      found = await gatherNotes(notes, files, question.text)
      const searchedMs = performance.now() - start
      // The answer is what send() returns. The pieces can have a note to
      // the user after them, which is not part of it.
      const answer = await client.send(question.text, undefined, () => (first ??= performance.now()), {
        passages: found?.passages
      })
      const end = performance.now()
      rows.push({
        id: question.id,
        question: question.text,
        notes: found !== null,
        searchMs: Math.round(searchedMs),
        firstWordMs: Math.round((first ?? end) - start),
        totalMs: Math.round(end - start),
        words: wordCount(answer),
        ollama: await lastStats,
        sources: (found?.sources ?? []).map((s) => (s.pinned ? `${s.file} (whole file)` : `${s.file} :: ${s.heading}`)),
        passages: found?.passages ?? null,
        answer
      })
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
      rows.push({ id: question.id, question: question.text, error })
    }
    const row = rows[rows.length - 1]
    console.log(
      row.error
        ? `${model}  ${question.id}: ERROR ${row.error}`
        : `${model}  ${question.id}: first word ${ms(row.firstWordMs)}, finished ${ms(row.totalMs)}, ${row.words} words${row.notes ? "" : " (no notes)"}` +
            (row.ollama
              ? `  [search ${row.searchMs} ms; read ${row.ollama.promptTokensRead} tokens at ${row.ollama.promptTokensPerSecond}/s; wrote ${row.ollama.answerTokens} at ${row.ollama.answerTokensPerSecond}/s]`
              : "")
    )
  }

  // What Ollama reports about the loaded model: its size in memory.
  const loaded = await fetch(`${config.OLLAMA_URL}/api/ps`).then((r) => r.json()).catch(() => ({}))
  const inMemory = (loaded.models ?? []).find((m) => m.name === model || m.model === model)

  const good = rows.filter((r) => !r.error)
  const result = {
    model,
    when: new Date().toISOString(),
    machine: `${os.cpus()[0]?.model ?? "?"}, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
    voice: files.voice,
    pinned: files.pinned,
    warmMs: Math.round(warmMs),
    memoryGB: inMemory ? +(inMemory.size / 2 ** 30).toFixed(1) : null,
    firstWordMedianMs: good.length ? Math.round(median(good.map((r) => r.firstWordMs))) : null,
    firstWordWorstMs: good.length ? Math.max(...good.map((r) => r.firstWordMs)) : null,
    totalMedianMs: good.length ? Math.round(median(good.map((r) => r.totalMs))) : null,
    totalWorstMs: good.length ? Math.max(...good.map((r) => r.totalMs)) : null,
    errors: rows.length - good.length,
    rows
  }
  const file = path.join(outDir, `${model.replace(/[^a-zA-Z0-9._-]/g, "_")}${label}.json`)
  fs.writeFileSync(file, JSON.stringify(result, null, 2))
  summary.push(result)
  await unload(model)
}

console.log("\nModel                          start-up   first word (median / worst)   finished (median / worst)   memory")
for (const r of summary) {
  console.log(
    `${r.model.padEnd(30)} ${ms(r.warmMs).padStart(8)}   ${`${ms(r.firstWordMedianMs)} / ${ms(r.firstWordWorstMs)}`.padStart(27)}   ${`${ms(r.totalMedianMs)} / ${ms(r.totalWorstMs)}`.padStart(25)}   ${r.memoryGB ?? "?"} GB${r.errors ? `   ${r.errors} error(s)` : ""}`
  )
}
console.log(`\nAnswers saved in ${outDir}`)
