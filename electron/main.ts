import { app, dialog, globalShortcut, ipcMain, Menu, nativeImage, shell, Tray } from "electron"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

// One data folder whether the app runs from source or as a built app.
// Must be set before anything reads the settings.
app.setPath("userData", path.join(app.getPath("appData"), "free-cluely"))

import { PythonSandbox } from "./Calculator"
import {
  DEV_URL,
  GEMINI_MODELS,
  MODEL_PICKS,
  type ModelPick,
  PINNED_MAX_CHARS,
  PINNED_MAX_CHARS_GEMINI,
  SCREEN_CONTEXT,
  SCREEN_PICTURE_NOTE,
  SCREEN_QUESTION,
  SCREEN_TEXT_MAX_CHARS,
  SCREEN_TEXT_MIN_CHARS,
  SHORTCUTS,
  THINK_HARDER,
  VOICE_MAX_CHARS
} from "./config"
import { fixedNotes, gatherNotes, leftOut, pinnedSent, type Gathered } from "./gather"
import { Gemini, isGemini } from "./Gemini"
import { together } from "./Hearing"
import { Listener } from "./Listener"
import { isSkipped, NotesIndex, NotesUnreadable } from "./NotesIndex"
import { OllamaClient } from "./OllamaClient"
import { Practice } from "./Practice"
import { clipLines, questionSpan } from "./questions"
import { ScreenshotHelper } from "./ScreenshotHelper"
import { Settings } from "./Settings"
import { EDGES, stepTextSize, type Edge } from "./sizing"
import { WindowHelper } from "./WindowHelper"

// The search index lives in the project folder (git-ignored), found by
// walking up from this file to the folder that holds .git. A copy of the
// app moved elsewhere falls back to its own data folder.
// Practice sessions are saved the same way, in the project's `sessions`.
function projectDir(inProject: string, fallback: string): string {
  let dir = __dirname
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, ".git"))) return path.join(dir, inProject)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.join(app.getPath("userData"), fallback)
}

const settings = new Settings()
const gemini = new Gemini()
const ollama = new OllamaClient(settings.model, new PythonSandbox(), gemini, settings.localModel)
ollama.onNotice = (text) => toPage("chat:notice", text)
const screenshots = new ScreenshotHelper()
const notes = new NotesIndex(projectDir(".index", "index"), settings.vault)
const windows = new WindowHelper()
// The window opens at the size it was last left at, and remembers each
// new size the user gives it.
windows.setOpenSize(settings.windowSize)
windows.onSizeChosen = (size) => {
  settings.windowSize = size
}

// The files marked Pin and Voice in the Notes panel. What is read from them
// for a question is worked out in gather.ts.
// Gemini takes more of the pinned notes whole than the model on this Mac
// (PINNED_MAX_CHARS_GEMINI, 15 Dec 2026).
const noteFiles = () => ({ pinned: settings.pinned, voice: settings.voice, cap: isGemini(settings.model) ? PINNED_MAX_CHARS_GEMINI : PINNED_MAX_CHARS })

const practice = new Practice(
  ollama,
  notes,
  () => {
    // The pinned files actually sent whole, and everything the search
    // should leave alone (those, and the voice files).
    const sent = pinnedSent(notes, noteFiles())
    return { pinned: sent, exclude: [...sent, ...settings.voice] }
  },
  projectDir("sessions", "sessions"),
  (state) => toPage("practice:state", state),
  settings.vault
)
let tray: Tray | null = null

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const title = (file: string) => path.basename(file, path.extname(file))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Sends an event to the page, if the window is still there. A notice
// raised before the page has said it is listening (the check of the notes
// at start-up can finish first), or while there is no window, is held
// until there is a page to show it.
let pageReady = false
const heldNotices: unknown[] = []
function toPage(channel: string, payload?: unknown): void {
  const window = windows.getMainWindow()
  const open = window !== null && !window.isDestroyed()
  if (channel === "chat:notice" && (!pageReady || !open)) {
    heldNotices.push(payload)
    return
  }
  if (open) window.webContents.send(channel, payload)
}

function openWindow(): void {
  pageReady = false
  windows.createWindow()
}

// Show, and show or hide: from the shortcut and the menu-bar item, the
// only handles the app has. Should the window have been closed, it is
// opened again.
function showWindow(): void {
  if (windows.getMainWindow() === null) openWindow()
  else windows.centerAndShowWindow()
}

function toggleWindow(): void {
  if (windows.getMainWindow() === null) openWindow()
  else windows.toggleMainWindow()
}

// ---------- one request at a time ----------

// The model answers one thing at a time. `working` says what, if anything:
// a question the user typed, a screenshot they took, a question heard on
// the call, or a practice-mode request. Each request has a number, which
// is how a stop is aimed at one request and cannot hit the next.
type Work = "typed" | "screenshot" | "heard" | "practice"
let working: Work | null = null
let requests = 0
let current = 0 // the number of the request in flight, while there is one

// The requests that have been told to stop. A request that has not
// reached the model yet (it is still searching the notes, or reading a
// screenshot) looks here before it does, and gives up.
const stopping = new Set<number>()

// A question heard while the user's own question was being answered. It
// is answered when that finishes, if that is soon enough to still matter.
let waitingQuestion: { text: string; at: number; pick?: ModelPick } | null = null
const WAITING_QUESTION_MS = 30000
const stillMatters = (waiting: { at: number }) => Date.now() - waiting.at <= WAITING_QUESTION_MS
const tellNotAnswered = (waiting: { text: string }) =>
  toPage(
    "chat:notice",
    `Not answered, because it was heard more than half a minute ago while your own question was being answered: "${waiting.text}"`
  )

// The question heard on the call that is being answered now, if any.
let heardInFlight: string | null = null

// What a question came with: see answer().
type From = { context?: string; search?: string | null; image?: string }

// The question being answered now, kept so that a model button pressed
// part-way through can ask the same thing of another model.
let inFlight: { question: string; from: From; kind: Work } | null = null

// A model button is asking the last question again (see askWith).
let askingAgain = false

// The fixed notes changed while the model was busy, so it has still to
// read them.
let warmOwed = false

// Stops the request in flight and waits for it to wind down. The stop is
// repeated while waiting, because a request only becomes stoppable once
// it reaches the model. It ends as soon as that request has gone, even
// if another has started by then.
async function stopCurrent(): Promise<void> {
  if (working === null) return
  const target = current
  stopping.add(target)
  for (let waited = 0; working !== null && current === target && waited < 5000; waited += 25) {
    ollama.cancel()
    await pause(25)
  }
}

// Stops whatever is in flight, and drops a heard question waiting behind
// it. Another heard question can start in the very instant a request ends,
// so the stop is made again, a few times at most.
async function stopEverything(): Promise<void> {
  for (let tries = 0; working !== null && tries < 3; tries++) {
    waitingQuestion = null
    const target = current
    await stopCurrent()
    // The same request still going after the wait: waiting again would not
    // stop it either.
    if (working !== null && current === target) break
  }
}

// Stops the answer to a question heard on the call, to make way for
// something newer. Returns that question. Like the above, made again if
// another has started by the time the first has gone.
async function stopHeard(): Promise<string | null> {
  let stopped: string | null = null
  for (let tries = 0; working === "heard" && tries < 3; tries++) {
    stopped = heardInFlight
    const target = current
    await stopCurrent()
    if (working !== null && current === target) break
  }
  return stopped
}

// Runs one request. Callers check `working` is null in the same breath as
// calling this, so two can never run together.
async function run(kind: Work, job: () => Promise<void>): Promise<void> {
  // A code check still under way is dropped now, before anything is read or
  // looked up for the new request.
  ollama.dropCheck()
  working = kind
  const mine = ++requests
  current = mine
  try {
    await job()
  } finally {
    working = null
    stopping.delete(mine)
    const waiting = waitingQuestion
    waitingQuestion = null
    if (waiting && stillMatters(waiting)) {
      void heard(waiting.text, waiting.pick)
    } else {
      if (waiting) tellNotAnswered(waiting)
      if (warmOwed) warmModel()
    }
  }
}

// ---------- notes ----------

// Whether the notes folder could be read at the last look. macOS keeps
// Documents, Desktop and Downloads closed to an app until the user says
// yes to its question, so on a first run the answer can be a long time
// coming.
let notesAccess: "checking" | "ok" | "not-allowed" | "missing" = "checking"

// The fixed notes for the model. Once note folders have been chosen,
// every question goes out under the rules for notes, even while nothing
// is indexed because the folder has not been readable yet: a question
// about the user is then answered "Your notes do not cover this", not
// made up. With no notes folder at all (a first run on a new Mac) there
// is nothing for those rules to speak of.
function fixed(): ReturnType<typeof fixedNotes> {
  const found = fixedNotes(notes, noteFiles())
  return settings.folders.length > 0 && notesAccess !== "missing" ? { ...found, any: true } : found
}

// Gets the model to read the fixed notes ahead of the next question: now,
// or as soon as it has finished what it is doing. While Gemini is chosen,
// that is the model on this Mac that stands in for it.
function warmModel(): void {
  ollama.setFixed(fixed())
  tellLeftOut()
  warmOwed = working !== null
  if (!warmOwed) void ollama.warm()
}

// The notes as they were last indexed, so a question asked before the
// start-up check of the vault finishes is answered from them.
ollama.setFixed(fixed())

// Files the last index run could not read (Ollama down, say) or left out
// for being over 2 MB. They are not gone, and are not called gone below:
// each has its own notice.
let notIndexed = new Set<string>()

// Says so, once per change, when a pinned or voice file is too long to be
// sent whole, or is no longer among the indexed notes at all.
let toldLeftOut = ""
function tellLeftOut(): void {
  const out = leftOut(notes, noteFiles())
  const indexed = notes.passageCounts()
  // A file can only be called gone once the notes folder has been read.
  const gone =
    notesAccess === "ok"
      ? [...settings.pinned, ...settings.voice].filter((file) => !(file in indexed) && !notIndexed.has(file))
      : []
  const now = JSON.stringify({ out, gone })
  if (now === toldLeftOut) return
  toldLeftOut = now
  for (const file of gone) {
    toPage(
      "chat:notice",
      `"${title(file)}" is marked Pin or Voice but is not among your indexed notes any more (moved, renamed or deleted), so it is not being used. Mark it again in the Notes panel.`
    )
  }
  for (const file of out.pinned) {
    toPage(
      "chat:notice",
      `"${title(file)}" is pinned but too long to send whole alongside the other pinned notes (they may take ${noteFiles().cap.toLocaleString("en-GB")} characters between them). It is being searched instead. Unpin another file, or pin a shorter one.`
    )
  }
  for (const file of out.voice) {
    toPage(
      "chat:notice",
      `"${title(file)}" is marked Voice but is longer than ${VOICE_MAX_CHARS.toLocaleString("en-GB")} characters, so it is not being used. A voice note works best at around a dozen rules. A section headed as an example is never sent, so its facts cannot be taken for yours.`
    )
  }
}

// Every few minutes, and when listening is switched on: make sure Ollama
// still holds the model with the notes read. Left idle, Ollama lets a
// model go after half an hour, and the next question would then wait for
// the whole of the notes to be read again (15 to 25 seconds).
async function keepLoaded(): Promise<void> {
  if (working !== null) return
  if ((await ollama.stayLoaded()) === "absent" && working === null) warmModel()
  keepSearchReady()
}

// The same for the small model that searches the notes.
function keepSearchReady(): void {
  if (working !== null || notes.isWorking()) return
  void notes.keepSearchReady([...pinnedSent(notes, noteFiles()), ...settings.voice])
}

// A change of ticks made while the index is being built is not lost: one
// more pass is run when the current one ends.
let reindexAgain: { full: boolean } | null = null

// The notes folder cannot be read: because macOS has not let the app into
// it, or because it is not there (a drive not attached, a folder renamed,
// a first run on a new Mac). Said once, and looked at again every 15
// seconds for up to twelve hours, so that the notes load by themselves the
// moment they can.
type Unreadable = "not-allowed" | "missing"
const WITHOUT_NOTES = () =>
  notes.stats().files > 0
    ? "Until then, answers use your notes as they were last indexed."
    : "Until then, answers cannot use your notes."
const UNREADABLE: Record<Unreadable, () => string> = {
  "not-allowed": () =>
    `macOS has not let Free Cluely read your notes folder yet. ${WITHOUT_NOTES()} If macOS is asking whether Free Cluely may access files in your Documents folder, click Allow, and the notes load by themselves. If it is not asking, switch Free Cluely on under System Settings > Privacy & Security > Files & Folders.`,
  missing: () =>
    `Your notes folder cannot be found: ${settings.vault}. If it is on a drive, attach the drive, and the notes load by themselves; if it has moved, choose it again under Notes > Change. ${WITHOUT_NOTES()}`
}
const NOTES_RETRY_MS = 15000
const NOTES_WAIT_MS = 12 * 60 * 60 * 1000
let lookingAtNotes = false
let notesRetry: NodeJS.Timeout | null = null
let waitingForNotesSince: number | null = null
let toldUnreadable: Unreadable | null = null
const toldTooBig = new Set<string>() // files already said to be too big to read
let toldFailed = "" // the last "could not index" said, so that a retry does not say it again

function tellUnreadable(why: Unreadable): void {
  waitingForNotesSince ??= Date.now()
  if (toldUnreadable === why) return
  toldUnreadable = why
  toPage("chat:notice", UNREADABLE[why]())
}

// Looks at the notes again in 15 seconds, for up to twelve hours from the
// first time it could not get at them.
function lookAgainSoon(full: boolean): void {
  waitingForNotesSince ??= Date.now()
  if (Date.now() - waitingForNotesSince >= NOTES_WAIT_MS) return
  notesRetry = setTimeout(() => {
    notesRetry = null
    void reindex(full)
  }, NOTES_RETRY_MS)
}

async function reindex(full = false): Promise<void> {
  if (lookingAtNotes || notes.isWorking()) {
    reindexAgain = { full: full || (reindexAgain?.full ?? false) }
    return
  }
  if (notesRetry) clearTimeout(notesRetry)
  notesRetry = null

  // While macOS has its question on screen, this look does not return.
  // After five seconds, say what is being waited for, unless something
  // has been said already.
  lookingAtNotes = true
  const slow = setTimeout(() => {
    if (toldUnreadable === null) tellUnreadable("not-allowed")
  }, 5000)
  const access = await notes.vaultAccess()
  clearTimeout(slow)
  lookingAtNotes = false

  if (access !== "ok") {
    const already = notesAccess === access
    notesAccess = access
    tellUnreadable(access)
    lookAgainSoon(full)
    // Nothing has changed since the last look: leave the model alone.
    if (already && !reindexAgain) return
  } else {
    notesAccess = "ok"
    if (toldUnreadable !== null) {
      toldUnreadable = null
      toPage("chat:notice", "Your notes can be read now. Give the model half a minute to read them.")
    }
    try {
      const result = await notes.reindex(settings.folders, settings.skip, { full }, (done, total, file) =>
        toPage("notes:progress", { done, total, file })
      )
      notIndexed = new Set([...result.failedFiles, ...result.tooBig])
      if (result.gaveUp) {
        // Ollama is not running yet, or has no embedding model: try again
        // in a while, instead of waiting for the next start.
        lookAgainSoon(full)
      } else {
        waitingForNotesSince = null
      }
      const failed = result.failed.length > 0 ? `Could not index ${result.failed.length} file(s). First: ${result.failed[0]}` : ""
      if (failed && failed !== toldFailed) toPage("chat:notice", failed)
      toldFailed = failed
      for (const folder of result.unreadable) {
        toPage(
          "chat:notice",
          `The ticked notes folder "${folder || "(top level)"}" cannot be read (moved or renamed?). Its notes as last indexed are still in use. Untick it in the Notes panel, and tick its new place.`
        )
      }
      for (const file of result.tooBig.filter((big) => !toldTooBig.has(big))) {
        toldTooBig.add(file)
        toPage(
          "chat:notice",
          `"${title(file)}" is larger than 2 MB, so it is not being read. Save a smaller copy of it, or untick it in the Notes panel.`
        )
      }
    } catch (error) {
      if (error instanceof NotesUnreadable) {
        // The folder went between the look and the index run.
        notesAccess = error.reason
        tellUnreadable(error.reason)
      } else {
        toPage("chat:notice", `Indexing failed: ${message(error)}`)
      }
      lookAgainSoon(full)
    }
  }
  toPage("notes:changed")
  if (reindexAgain) {
    const next = reindexAgain
    reindexAgain = null
    return reindex(next.full)
  }
  // The fixed notes may have changed: have the model read them again now.
  warmModel()
  keepSearchReady()
}

async function notesState() {
  // The folder is not touched until it is known to be readable: a look at
  // it while macOS's question is unanswered would not come back.
  const reachable = notesAccess === "ok"
  const selected = settings.folders
  const folders = reachable ? await notes.listFolders() : []
  const big: string[] = []
  const files = reachable ? [...(await notes.listFiles(selected, undefined, big)).keys()] : []
  const counts = notes.passageCounts()
  const skip = settings.skip
  const pinned = settings.pinned
  const voice = settings.voice
  const out = leftOut(notes, noteFiles())
  const exists = (relative: string) => fs.existsSync(path.join(settings.vault, relative))
  // A ticked folder with no notes directly in it is listed with its tick,
  // and one that is no longer there as "not found", as is a marked file
  // that has gone, so that the tick or the mark can be taken off.
  const otherTicked = reachable ? selected.filter((folder) => !folders.some((f) => f.path === folder)) : []
  const goneFiles = reachable
    ? [...new Set([...pinned, ...voice])].filter((file) => !files.includes(file) && !big.includes(file) && !exists(file))
    : []
  return {
    vault: settings.vault,
    access: notesAccess,
    index: notes.stats(),
    working: notes.isWorking(),
    folders: [
      ...otherTicked.map((folder) => ({ path: folder, files: 0, selected: true, missing: !exists(folder) })),
      ...folders.map((f) => ({ ...f, selected: selected.includes(f.path), missing: false }))
    ],
    files: [...goneFiles, ...files, ...big].map((file) => ({
      path: file,
      passages: counts[file] ?? 0,
      included: !isSkipped(file, skip),
      pinned: pinned.includes(file),
      voice: voice.includes(file),
      tooLong: out.pinned.includes(file) || out.voice.includes(file),
      overSize: big.includes(file),
      missing: goneFiles.includes(file)
    }))
  }
}

// ---------- chat ----------

// Streams the model's answer to `question` into a new assistant message.
// `from.context` is material the question came out of (the text of a
// screenshot) and `from.image` the screenshot itself. `from.search` is
// what to look up in the notes when that is not the question itself; null
// means do not search. `pick` is a model the user chose for this question
// with a model button; without one the app chooses by the kind of question.
async function answer(question: string, from: From = {}, pick?: ModelPick): Promise<void> {
  const id = randomUUID()
  const mine = current
  const flight = working === null ? null : { question, from, kind: working }
  inFlight = flight
  // Says the press was taken, before the model has said anything.
  if (pick) toPage("chat:notice", `Asking ${pick.label}.`)
  toPage("chat:message", { id, role: "assistant", text: "", pending: true, forHeard: working === "heard" })
  try {
    let found: Gathered | null = null
    const search = from.search === undefined ? question : from.search
    if (search !== null) {
      try {
        found = await gatherNotes(notes, noteFiles(), search)
      } catch (error) {
        // The pinned notes still go with the question; only the search of
        // the other files is lost.
        toPage("chat:notice", `Answering from your pinned notes only: ${message(error)}`)
      }
    }
    // Told to stop while still getting ready: do not start.
    if (stopping.has(mine)) throw new Error("Cancelled.")
    if (found) toPage("chat:sources", { id, sources: found.sources })
    await ollama.send(question, from.image, (piece) => toPage("chat:chunk", { id, piece }), {
      passages: found?.passages,
      context: from.context,
      pick
    })
    toPage("chat:done", { id })
    // A sum or a puzzle gets a second look, with the answer already on
    // screen. Not one asked by screenshot: the words sent about a screenshot
    // are not the question on it.
    if (!from.context && !from.image) void secondLook(id, question)
  } catch (error) {
    // An answer stopped on purpose (a newer question came in, or Reset)
    // is not a failure. The page keeps what was written, marked as
    // stopped, and drops the message if nothing was.
    if (message(error) === "Cancelled.") toPage("chat:done", { id, stopped: true })
    else toPage("chat:error", { id, error: message(error) })
  } finally {
    if (inFlight === flight) inFlight = null
  }
}

// The code check on a question just answered (see OllamaClient.check). Not
// waited for: the next question stops it.
async function secondLook(id: string, question: string): Promise<void> {
  let running = false
  const note = await ollama.check(question, () => {
    running = true
    toPage("chat:check", { id, running })
  })
  if (running) toPage("chat:check", { id, running: false, note })
}

// A question the user typed. It takes priority over an answer to
// something heard on the call, which is stopped to make way; the user's
// own earlier question is not, and they are told to wait for it.
async function ask(text: string, pick?: ModelPick): Promise<void> {
  await stopHeard()
  if (working !== null) {
    toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
    return
  }
  await run("typed", async () => {
    toPage("chat:message", { id: randomUUID(), role: "user", text })
    await answer(text, {}, pick)
  })
}

// A screenshot of the question. Normally macOS reads the text in it and
// the model answers from the text, which is fast. With `asPicture` the
// model is shown the screenshot too, for a chart or a diagram: slower by
// several seconds, since a picture is a great deal for a model to read.
async function screenshotAndAsk(asPicture = false): Promise<void> {
  await stopHeard()
  if (working !== null) {
    toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
    return
  }
  await run("screenshot", async () => {
    let shot
    try {
      shot = await screenshots.capture(
        () => windows.hideMainWindow(),
        () => windows.showMainWindow()
      )
    } catch (error) {
      // macOS refuses the capture until Screen Recording is allowed. The
      // attempt itself makes macOS show its prompt and list the app.
      toPage(
        "chat:notice",
        screenshots.hasPermission()
          ? `Screenshot failed: ${message(error)}`
          : "macOS has not allowed screen recording for this app. Open System Settings > Privacy & Security > Screen & System Audio Recording, switch it on for this app (in development: for the program you ran `npm start` from, such as Terminal), then quit and reopen."
      )
      return
    }

    const readable = shot.lines.join("").replace(/\s/g, "").length >= SCREEN_TEXT_MIN_CHARS
    // With no text to go on (the text reader is missing or failed), the
    // picture is all there is.
    const picture = asPicture || !readable
    const span = readable ? questionSpan(shot.lines) : null
    const text = clipLines(shot.lines, SCREEN_TEXT_MAX_CHARS, span?.last).join("\n")
    toPage("chat:message", {
      id: randomUUID(),
      role: "user",
      text: span?.question ?? (picture ? "Screenshot, as a picture" : "Screenshot"),
      preview: shot.preview
    })
    // The model is asked about the screen as a whole, not about the one
    // sentence picked out above: on a coding task that sentence was only
    // the closing "What is its time complexity?", and answering it alone
    // lost the task. The picked sentence is shown in the chat and used to
    // search the notes; with none there is nothing to search with, and
    // the pinned notes go along as always.
    const context = readable
      ? SCREEN_CONTEXT.replace("{text}", () => text) + (picture ? ` ${SCREEN_PICTURE_NOTE}` : "")
      : undefined
    await answer(SCREEN_QUESTION, {
      context,
      search: span?.question ?? null,
      image: picture ? shot.image() : undefined
    })
  })
}

async function resetChat(): Promise<void> {
  await stopEverything()
  ollama.reset()
  // What was heard before Reset is not the lead-up of the next question.
  listener.forget()
  // Costs nothing when the model still holds the fixed notes, and puts
  // them back when it does not.
  warmModel()
  toPage("chat:reset")
}

// "Think harder": the last question answered, asked again of a stronger
// model (THINK_HARDER in config.ts), which is slower to start. Asked for by
// the user, so it waits for nothing heard; while anything is still being
// answered it is refused, as a typed question is.
async function thinkHarder(): Promise<void> {
  if (working !== null) {
    toPage("chat:notice", "Still answering. Think harder once the answer is finished.")
    return
  }
  const question = ollama.lastQuestion()
  if (question === null) {
    toPage("chat:notice", "Nothing has been answered yet, so there is nothing to think harder about.")
    return
  }
  await run("typed", async () => {
    toPage("chat:message", { id: randomUUID(), role: "user", text: `Think harder: ${question}` })
    const id = randomUUID()
    toPage("chat:message", { id, role: "assistant", text: "", pending: true, forHeard: false })
    toPage("chat:notice", `${THINK_HARDER.label} is thinking. It usually starts within 15 to 30 seconds; Reset stops it.`)
    try {
      await ollama.thinkHarder((piece) => toPage("chat:chunk", { id, piece }))
      toPage("chat:done", { id })
    } catch (error) {
      if (message(error) === "Cancelled.") toPage("chat:done", { id, stopped: true })
      else toPage("chat:error", { id, error: message(error) })
    }
  })
}

// ---------- listening ----------

const listener = new Listener(
  {
    onQuestion: (question) => void heard(question),
    onState: (state) => toPage("listen:state", state)
  },
  settings.listenAuto
)

// A question heard on the call.
//
// It takes the place of an answer to an earlier heard question: in a
// conversation the newest question is the one that matters, and the
// earlier one is often the first half of this one.
//
// It does not cut off an answer the user asked for themselves by typing or
// by screenshot. It waits for that to finish and is answered then.
async function heard(question: string, pick?: ModelPick): Promise<void> {
  // If the earlier question's answer was still being written, this is most
  // likely a follow-up to it ("And what did you learn from it?"), which
  // means nothing alone. Stopping the answer also takes that question out
  // of the conversation, so the two are asked together.
  const earlier = await stopHeard()
  const asking = earlier ? together(earlier, question) : question
  if (working === "practice") {
    toPage("chat:notice", `Heard "${question}" while a practice answer was being checked, so it was not answered.`)
    return
  }
  if (working !== null) {
    // Two heard while the user's own question is being answered wait as
    // one, for the same reason.
    const before = waitingQuestion
    if (before && !stillMatters(before)) tellNotAnswered(before)
    waitingQuestion = {
      text: before && stillMatters(before) ? together(before.text, asking) : asking,
      at: Date.now(),
      pick: pick ?? before?.pick
    }
    return
  }
  await run("heard", async () => {
    heardInFlight = asking
    try {
      toPage("chat:message", { id: randomUUID(), role: "user", text: asking, heard: true })
      await answer(asking, {}, pick)
    } finally {
      heardInFlight = null
    }
  })
}

// The "answer now" shortcut: answers what was last said, whether or not
// it sounded like a question.
function answerNow(): void {
  if (!listener.getState().on) {
    toPage("chat:notice", "Listening is off. Press Listen first.")
    return
  }
  const said = listener.recent()
  if (!said.text) toPage("chat:notice", "Nothing has been heard yet.")
  else if (said.alreadyAsked && working === "heard") toPage("chat:notice", "That question is already being answered.")
  else void heard(said.text)
}

// ---------- the model buttons ----------

// A model button (MODEL_PICKS in config.ts): one question asked of the model
// the user picks, whatever kind of question it is. The question is, in this
// order: what the user has typed and not sent (`typed`, from the page); what
// has just been heard and not answered, or is being answered now; the
// question being answered now, typed or from a screenshot, which is stopped
// and asked again; or the last question answered, asked again, the new
// answer taking the earlier one's place.
async function askWith(key: unknown, typed?: unknown): Promise<void> {
  const pick = MODEL_PICKS.find((p) => p.key === key)
  if (!pick) return
  if (!isGemini(ollama.getModel())) {
    toPage("chat:notice", "The model buttons ask Gemini. Choose a Gemini model under Models first.")
    return
  }
  if (working === "practice") {
    toPage("chat:notice", "The model buttons are for the chat. Go back to Chat to use them.")
    return
  }
  if (typeof typed === "string" && typed.trim() && typed.length <= 20000) {
    await ask(typed.trim(), pick)
    return
  }
  if (listener.getState().on) {
    const said = listener.recent()
    // Not yet answered; or being answered now, which heard() stops first.
    if (said.text && (!said.alreadyAsked || working === "heard")) {
      await heard(said.text, pick)
      return
    }
  }
  if (working !== null) {
    const now = inFlight
    if (!now && !askingAgain) {
      toPage("chat:notice", "Still getting ready to answer. Press the model button again in a moment.")
      return
    }
    await stopEverything()
    if (working !== null) {
      toPage("chat:notice", "Still answering the last question. Reset the chat to stop it.")
      return
    }
    if (now) {
      // The same question, with what it came with, as the same kind of work.
      await run(now.kind, async () => {
        if (now.kind === "heard") heardInFlight = now.question
        try {
          await answer(now.question, now.from, pick)
        } finally {
          if (now.kind === "heard") heardInFlight = null
        }
      })
      return
    }
  }
  const question = ollama.lastQuestion()
  if (question === null) {
    toPage("chat:notice", "Nothing to ask yet. Type a question, press Listen, or take a screenshot, then press a model button.")
    return
  }
  await run("typed", async () => {
    askingAgain = true
    toPage("chat:message", { id: randomUUID(), role: "user", text: `${pick.name}: ${question}` })
    const id = randomUUID()
    toPage("chat:message", { id, role: "assistant", text: "", pending: true, forHeard: false })
    toPage("chat:notice", `Asking ${pick.label}.${(pick.firstWordsMs ?? 0) > 30000 ? " It can take 10 to 20 seconds to start; Reset stops it." : ""}`)
    try {
      await ollama.askAgain(pick, (piece) => toPage("chat:chunk", { id, piece }))
      toPage("chat:done", { id })
    } catch (error) {
      if (message(error) === "Cancelled.") toPage("chat:done", { id, stopped: true })
      else toPage("chat:error", { id, error: message(error) })
    } finally {
      askingAgain = false
    }
  })
}

// A model button's shortcut. The press goes by way of the page when there
// is one, because only the page knows whether a question has been typed and
// not sent; the page then calls askWith.
function pickFromKeys(key: string): void {
  const window = windows.getMainWindow()
  if (pageReady && window !== null && !window.isDestroyed()) toPage("chat:pick", key)
  else void askWith(key)
}

function toggleListening(): void {
  listener.toggle()
  // A call is about to start: have the model ready for its first question.
  if (listener.getState().starting) void keepLoaded()
}

// ---------- what the page may ask for ----------

// The folder a vault file is in, the way the Notes panel names folders:
// the vault's top level is "", not ".".
const folderOf = (file: string) => {
  const dir = path.dirname(file)
  return dir === "." ? "" : dir
}

// Each handler checks its input. Paths are accepted only when they match a
// folder or file the main process itself listed from the vault, or, to
// take a tick or a mark off, one that is in the settings.
function registerIpc(): void {
  ipcMain.handle("chat:send", async (_event, text: unknown) => {
    if (typeof text !== "string" || !text.trim() || text.length > 20000) return
    await ask(text.trim())
  })

  ipcMain.handle("chat:reset", () => resetChat())
  ipcMain.handle("chat:think-harder", () => thinkHarder())
  ipcMain.handle("chat:ask-with", (_event, key: unknown, typed: unknown) => askWith(key, typed))
  ipcMain.handle("app:picks", () =>
    MODEL_PICKS.map(({ key, name, label, hint, shortcut }) => ({ key, name, label, hint, shortcut }))
  )

  // Gemini's models are offered only once the user has saved a key.
  const geminiModels = async () =>
    (await gemini.hasKey()) ? Object.entries(GEMINI_MODELS).map(([name, model]) => ({ name, label: model.label })) : []

  ipcMain.handle("models:state", async () => {
    const running = await ollama.isRunning()
    return {
      running,
      installed: running ? await ollama.listModels() : [],
      gemini: await geminiModels(),
      current: ollama.getModel(),
      local: ollama.getLocalModel()
    }
  })

  ipcMain.handle("models:set", async (_event, name: unknown) => {
    const installed = [...(await ollama.listModels()), ...(await geminiModels()).map((model) => model.name)]
    if (typeof name !== "string" || !installed.includes(name)) {
      const error = typeof name === "string" && isGemini(name) ? "No Gemini key is saved (the README says how)." : "That model is not installed in Ollama."
      return { ok: false, error }
    }
    await stopEverything()
    ollama.reset()
    // The local model being left is let go at once: two models in memory
    // together is more than a 24 GB Mac has to spare. Choosing Gemini keeps
    // it, to answer when Gemini cannot, and to write the sum check.
    if (!isGemini(name) && name !== ollama.getLocalModel()) void ollama.unload()
    ollama.setModel(name)
    settings.model = name
    settings.localModel = ollama.getLocalModel()
    toPage("chat:reset")
    warmModel()
    return { ok: true }
  })

  ipcMain.handle("notes:state", () => notesState())

  ipcMain.handle("notes:setFolder", async (_event, change: unknown) => {
    const { path: folder, selected } = (change ?? {}) as { path?: unknown; selected?: unknown }
    if (typeof folder !== "string" || typeof selected !== "boolean") return
    // A ticked folder that is no longer there can still be unticked.
    const known = (await notes.listFolders()).map((f) => f.path)
    if (!known.includes(folder) && (selected || !settings.folders.includes(folder))) return
    const folders = settings.folders.filter((f) => f !== folder)
    if (selected) folders.push(folder)
    settings.folders = folders
    settings.pinned = settings.pinned.filter((p) => folders.includes(folderOf(p)))
    settings.voice = settings.voice.filter((p) => folders.includes(folderOf(p)))
    void reindex()
  })

  ipcMain.handle("notes:setFile", async (_event, change: unknown) => {
    const { path: file, included, pinned, voice } = (change ?? {}) as {
      path?: unknown
      included?: unknown
      pinned?: unknown
      voice?: unknown
    }
    if (typeof file !== "string") return
    // A file over 2 MB is listed so that it can be left out, and can be
    // given no other mark: it is never read.
    const big: string[] = []
    const listed = [...(await notes.listFiles(settings.folders, undefined, big)).keys(), ...big]
    if (big.includes(file) && (pinned === true || voice === true)) return
    if (!listed.includes(file)) {
      // A marked file that is no longer there can have its mark taken off,
      // and nothing else.
      if (pinned === false) settings.pinned = settings.pinned.filter((p) => p !== file)
      if (voice === false) settings.voice = settings.voice.filter((p) => p !== file)
      if (pinned === false || voice === false) void reindex()
      return
    }

    if (typeof included === "boolean") {
      let skip = settings.skip
      if (included) {
        // Remove whatever skip entries cover this file. A broader entry is
        // replaced by exact entries for the other files it covered.
        for (const entry of skip.filter((e) => e && file.startsWith(e))) {
          skip = skip.filter((e) => e !== entry)
          for (const other of listed) {
            if (other !== file && other.startsWith(entry) && !skip.includes(other)) skip.push(other)
          }
        }
      } else if (!isSkipped(file, skip)) {
        skip.push(file)
        settings.pinned = settings.pinned.filter((p) => p !== file)
        settings.voice = settings.voice.filter((p) => p !== file)
      }
      settings.skip = skip
    }

    // A file is facts (pinned) or style (voice), never both.
    if (typeof pinned === "boolean" && !isSkipped(file, settings.skip)) {
      const list = settings.pinned.filter((p) => p !== file)
      if (pinned) list.push(file)
      settings.pinned = list
      if (pinned) settings.voice = settings.voice.filter((p) => p !== file)
    }
    if (typeof voice === "boolean" && !isSkipped(file, settings.skip)) {
      const list = settings.voice.filter((p) => p !== file)
      if (voice) list.push(file)
      settings.voice = list
      if (voice) settings.pinned = settings.pinned.filter((p) => p !== file)
    }
    void reindex()
  })

  ipcMain.handle("notes:reindex", (_event, full: unknown) => {
    // Asked for by hand: if the folder cannot be read, say so again, and
    // go back to looking every 15 seconds, however long it has been.
    toldUnreadable = null
    waitingForNotesSince = null
    void reindex(full === true)
  })

  // Lets the user point the app at another vault folder. The index and
  // every notes choice belong to one vault, so after a change the app
  // restarts with a clean slate for the new one.
  ipcMain.handle("notes:chooseVault", async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose your notes folder (Obsidian vault)",
      defaultPath: fs.existsSync(settings.vault) ? settings.vault : app.getPath("documents"),
      properties: ["openDirectory"]
    })
    const chosen = result.filePaths[0]
    if (result.canceled || !chosen || path.resolve(chosen) === path.resolve(settings.vault)) return false
    // The index and the practice sessions must stay outside the vault. A
    // folder that holds either would stop the app starting, so refuse it.
    const holdsAppFiles = [notes.stats().dir, practice.getDir()].some((own) => {
      const inside = path.relative(path.resolve(chosen), path.resolve(own))
      return !inside.startsWith("..") && !path.isAbsolute(inside)
    })
    if (holdsAppFiles) {
      toPage("chat:notice", "That folder contains the app's own files, so it cannot be the notes folder.")
      return false
    }
    settings.changeVault(path.resolve(chosen))
    if (DEV_URL) {
      // Run from source, the page comes from a server that `npm start`
      // shuts down when the app quits. A relaunched app would come up
      // with no page and still hold the keyboard shortcuts, so here the
      // app only quits and says how to start it again.
      dialog.showMessageBoxSync({
        message: "Notes folder changed",
        detail: "The app will now close. Start it again with `npm start`."
      })
    } else {
      // Started again as it was, except that listening only ever starts
      // when someone asks for it.
      app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== LISTEN_SWITCH) })
    }
    app.quit()
    return true
  })

  // Practice mode. start and answer return an error to show, or null.
  ipcMain.handle("practice:state", () => practice.getState())

  ipcMain.handle("practice:start", async (_event, role: unknown) => {
    if (typeof role !== "string" || role.trim().length < 3) return "Describe the role in a few words first."
    if (role.length > 4000) return "The role is too long: keep it under 4,000 characters; the key lines of the advert are enough."
    if (working !== null) return "Still answering the last question. Reset the chat to stop it."
    await run("practice", () => practice.start(role.trim()))
    return null
  })

  ipcMain.handle("practice:answer", async (_event, text: unknown) => {
    if (typeof text !== "string" || !text.trim() || text.length > 20000) return "Type an answer first."
    if (working !== null) return "Still working on the last request."
    await run("practice", () => practice.answer(text.trim()))
    // A critique that failed puts the question back; saying so keeps the
    // answer in its box, to be sent again rather than typed again.
    const after = practice.getState()
    return after.stage === "question" ? after.error : null
  })

  ipcMain.handle("practice:skip", () => practice.skip())
  ipcMain.handle("practice:next", () => practice.next())
  ipcMain.handle("practice:end", () => practice.end())
  ipcMain.handle("practice:close", () => {
    practice.close()
    // Back to the chat: have the model read the chat's fixed notes again.
    warmModel()
  })
  ipcMain.handle("practice:reveal", () => {
    // Shows the saved session in Finder, or the sessions folder.
    const file = practice.getState().file
    if (file && fs.existsSync(file)) shell.showItemInFolder(file)
    else if (fs.existsSync(practice.getDir())) void shell.openPath(practice.getDir())
  })

  // An edge of the window being dragged (see WindowHelper.dragWindowEdge).
  ipcMain.handle("window:edge", (_event, drag: unknown) => {
    const { phase, edge, x, y } = (drag ?? {}) as { phase?: unknown; edge?: unknown; x?: unknown; y?: unknown }
    if (phase !== "start" && phase !== "move" && phase !== "end") return
    if (!EDGES.includes(edge as Edge)) return
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return
    windows.dragWindowEdge(phase, edge as Edge, x, y)
  })

  // Text size: the bar's control and the shortcuts.
  ipcMain.handle("app:textSize", () => settings.textSize)
  ipcMain.handle("app:stepTextSize", (_event, step: unknown) => {
    if (step === 1 || step === -1) stepText(step)
    return settings.textSize
  })

  // Listening to the call.
  ipcMain.handle("listen:state", () => listener.getState())
  ipcMain.handle("listen:toggle", () => toggleListening())
  ipcMain.handle("listen:auto", (_event, on: unknown) => {
    if (typeof on !== "boolean") return
    settings.listenAuto = on
    listener.setAuto(on)
  })
  ipcMain.handle("listen:answerNow", () => answerNow())

  ipcMain.handle("app:shortcuts", () => SHORTCUTS)
  ipcMain.handle("app:ready", () => {
    pageReady = true
    for (const notice of heldNotices.splice(0)) toPage("chat:notice", notice)
  })
  ipcMain.handle("app:quit", () => app.quit())
}

// Makes the text one size bigger (1) or smaller (-1), remembers it and
// tells the page.
function stepText(step: 1 | -1): void {
  settings.textSize = stepTextSize(settings.textSize, step)
  toPage("app:textSize", settings.textSize)
}

// A shortcut another program already holds for itself alone cannot be
// taken: says which, so that it is not found out in a call. (A second copy
// of this app is not such a program: macOS lets both have the keys.)
function registerShortcuts(): void {
  const taken = (
    [
      [SHORTCUTS.toggleWindow, () => toggleWindow()],
      [SHORTCUTS.screenshot, () => void screenshotAndAsk()],
      [SHORTCUTS.screenshotPicture, () => void screenshotAndAsk(true)],
      [SHORTCUTS.listen, () => toggleListening()],
      [SHORTCUTS.answerNow, () => answerNow()],
      [SHORTCUTS.resetChat, () => void resetChat()],
      [SHORTCUTS.thinkHarder, () => void thinkHarder()],
      [SHORTCUTS.pickFast, () => pickFromKeys("fast")],
      [SHORTCUTS.pickHydrogen, () => pickFromKeys("hydrogen")],
      [SHORTCUTS.pickNeon, () => pickFromKeys("neon")],
      [SHORTCUTS.quit, () => app.quit()],
      [SHORTCUTS.textBigger, () => stepText(1)],
      [SHORTCUTS.textSmaller, () => stepText(-1)]
    ] as const
  )
    .filter(([keys, run]) => !globalShortcut.register(keys, run))
    .map(([keys]) => keys)
  if (taken.length > 0) {
    toPage(
      "chat:notice",
      `Another program already uses ${taken.join(", ")}, so ${taken.length === 1 ? "that shortcut does" : "those shortcuts do"} nothing here. The menu-bar item FC offers the same actions.`
    )
  }
}

// The menu-bar item. With the Dock icon hidden this is the app's only
// visible handle, so it must always offer Show and Quit.
function createTray(): void {
  tray = new Tray(nativeImage.createEmpty())
  tray.setTitle("FC")
  tray.setToolTip("Free Cluely")
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show window", click: () => showWindow() },
      { label: "Show or hide", accelerator: SHORTCUTS.toggleWindow, click: () => toggleWindow() },
      { type: "separator" },
      { label: "Screenshot the main display and answer", accelerator: SHORTCUTS.screenshot, click: () => void screenshotAndAsk() },
      {
        label: "Screenshot as a picture (charts, diagrams)",
        accelerator: SHORTCUTS.screenshotPicture,
        click: () => void screenshotAndAsk(true)
      },
      { label: "Listen to the call (on or off)", accelerator: SHORTCUTS.listen, click: () => toggleListening() },
      { label: "Answer what was just said", accelerator: SHORTCUTS.answerNow, click: () => answerNow() },
      { label: "Reset chat", accelerator: SHORTCUTS.resetChat, click: () => void resetChat() },
      { label: "Think harder about the last question", accelerator: SHORTCUTS.thinkHarder, click: () => void thinkHarder() },
      ...MODEL_PICKS.map((pick) => ({
        label: `Ask ${pick.label} (${pick.name})`,
        accelerator: SHORTCUTS[pick.shortcut],
        click: () => pickFromKeys(pick.key)
      })),
      { type: "separator" },
      { label: "Bigger text", accelerator: SHORTCUTS.textBigger, click: () => stepText(1) },
      { label: "Smaller text", accelerator: SHORTCUTS.textSmaller, click: () => stepText(-1) },
      { type: "separator" },
      { label: "Quit", accelerator: SHORTCUTS.quit, click: () => app.quit() }
    ])
  )
}

// The menu, which nobody sees (the app has no Dock icon) but whose keys
// work while the window has the keyboard. Electron's own would let a stray
// Cmd+W close the window in the middle of a call and Cmd+R empty the chat;
// this one has quitting and the editing keys, and in development the page
// tools.
function setMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: app.name, submenu: [{ role: "quit" }] },
      { role: "editMenu" },
      ...(DEV_URL ? [{ role: "viewMenu" as const }] : [])
    ])
  )
}

// Started with this, the app begins listening at once:
// open -a "Free Cluely" --args --listen
// Only for when you are at the Mac: the first time, macOS has a question
// to ask, and it must not be left unanswered (see Listener.ts).
const LISTEN_SWITCH = "--listen"

// Whether this is the only copy of the app open. macOS hands a global
// shortcut to every app that asks for it, so with two copies open one press
// of Listen would start listening in both, two requests to macOS at once.
// A second copy (the app run from source beside the installed one, say)
// therefore takes no shortcuts, starts no listening by itself and leaves
// the model alone when it quits, and says so; the first copy shows its
// window. The second is not turned away: after a crash the record of the
// first copy can be out of date, and an app that will not open is worse.
// The lock is asked for once the app is running, because a copy refused
// it any earlier never finished starting.
let onlyCopy = true
app.on("second-instance", () => showWindow())

registerIpc()

app.whenReady().then(() => {
  setMenu()
  openWindow()
  createTray()
  onlyCopy = app.requestSingleInstanceLock()
  if (onlyCopy) {
    registerShortcuts()
  } else {
    toPage(
      "chat:notice",
      "Another copy of Free Cluely is open, so this copy's keyboard shortcuts are off (its FC menu still works). Quit one of them."
    )
  }
  // Have the model read the notes as last indexed while the notes folder
  // is looked at: on a first run macOS can hold that look up for as long
  // as its question waits for an answer.
  warmModel()
  // Pick up notes that changed since the last run. Unchanged files are
  // skipped, so this normally takes a moment.
  void reindex()
  setInterval(() => void keepLoaded(), 5 * 60 * 1000)
  if (onlyCopy && process.argv.includes(LISTEN_SWITCH)) toggleListening()
})

app.on("activate", () => {
  if (windows.getMainWindow() === null) openWindow()
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})

// On the way out, ask Ollama to let go of the model, so its memory (many
// gigabytes) is free at once instead of half an hour later. The quit is
// not held up for that request, which is handed to a program of its own.
// Holding the quit until Ollama replied worked from the app's own Quit,
// but when macOS asked the app to quit (a restart, a log-out, `kill`) it
// left the app running with no window and its shortcuts still taken.
app.on("will-quit", () => {
  globalShortcut.unregisterAll()
  listener.stop()
  ollama.cancel()
  if (onlyCopy) ollama.unloadOnExit()
  screenshots.clearAll()
})

app.dock?.hide() // Hide dock icon (optional)
app.commandLine.appendSwitch("disable-background-timer-throttling")
