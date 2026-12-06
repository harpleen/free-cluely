import fs from "node:fs"
import path from "node:path"

import { ANSWER_WORDS, CRITIQUE_TASK, PRACTICE_PROMPT, PRACTICE_QUESTIONS, QUESTIONS_TASK, RETRIEVE_COUNT } from "./config"
import { isGemini } from "./Gemini"
import type { NotesIndex } from "./NotesIndex"
import type { OllamaClient } from "./OllamaClient"

// Practice mode: a mock interview. The model writes questions for a role
// the user describes and asks them one at a time; the user types an answer
// and the model critiques it against their notes. The session is saved as
// a Markdown file after every answer.

export type Stage =
  | "idle" // nothing started: the page shows the role box
  | "preparing" // writing the questions
  | "question" // waiting for the user's answer
  | "critiquing" // the critique is being written
  | "reviewed" // critique shown, waiting for "next"
  | "finished" // session over and saved

export interface Turn {
  question: string
  answer: string // "" when the question was skipped
  critique: string
  sources: string[] // titles of the notes the critique was checked against
  standIn?: string // said when the model on this Mac wrote the critique for Gemini
  model?: string // the model chosen when it was critiqued
}

export interface PracticeState {
  stage: Stage
  role: string
  questions: string[]
  index: number // which question is current
  turns: Turn[]
  file: string | null // where the session is saved, once it has been
  error: string | null
  standIn: string | null // said when the model on this Mac wrote the questions for Gemini
}

// Gemini was chosen, but the model on this Mac wrote `what`.
const stoodIn = (what: string) => (why: string, model: string) => `${why}, so ${model} on this Mac wrote ${what}.`

const title = (file: string) => path.basename(file, path.extname(file))
const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length
const two = (n: number) => String(n).padStart(2, "0")

function lengthNote(answer: string): string {
  const n = wordCount(answer)
  const { min, max } = ANSWER_WORDS
  const verdict =
    n < min
      ? `Short: under ${min} words is less than half a minute spoken.`
      : n > max
        ? `Long: over ${max} words runs past a minute spoken.`
        : `About right: ${min} to ${max} words is half a minute to a minute spoken.`
  return `**Length: ${n} words.** ${verdict}`
}

// "Why energy?" from `1. "Why energy?"` or `- Why energy?`.
function cleanQuestion(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*•]|\d+[.)])\s*/, "")
    .replace(/^\*\*(.*)\*\*$/, "$1")
    .replace(/^["“](.*)["”]$/, "$1")
    .trim()
}

export class Practice {
  private state: PracticeState = this.empty()
  private started = new Date()

  constructor(
    private readonly ollama: OllamaClient,
    private readonly notes: NotesIndex,
    // The pinned files (facts) and the files never to search (pinned + voice).
    private readonly files: () => { pinned: string[]; exclude: string[] },
    private readonly dir: string,
    private readonly changed: (state: PracticeState) => void,
    // The vault the notes are read from, so sessions can be kept out of it.
    vault: string
  ) {
    // Sessions hold the user's answers. They are written outside the vault,
    // never into it: the app only reads the vault.
    const inside = path.relative(vault, dir)
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      throw new Error("Practice sessions must not be saved inside the vault.")
    }
  }

  getState(): PracticeState {
    return this.state
  }

  getDir(): string {
    return this.dir
  }

  isActive(): boolean {
    return this.state.stage !== "idle" && this.state.stage !== "finished"
  }

  private empty(): PracticeState {
    return { stage: "idle", role: "", questions: [], index: 0, turns: [], file: null, error: null, standIn: null }
  }

  private set(change: Partial<PracticeState>): void {
    this.state = { ...this.state, ...change }
    this.changed(this.state)
  }

  // The fixed start of every practice prompt: the rules, then the pinned
  // notes in full.
  system(): string {
    const whole = this.notes.pinnedText(this.files().pinned)
    if (whole.length === 0) return PRACTICE_PROMPT
    return (
      PRACTICE_PROMPT +
      "\n\nThe user's pinned notes:\n\n" +
      whole.map((p) => `--- ${title(p.file)} ---\n${p.text}`).join("\n\n")
    )
  }

  // The model chosen when the questions were written. The model can be
  // changed in the middle of a session, so each critique notes its own.
  private questionsBy = ""

  // Starts a session: has the model write the questions for `role`.
  async start(role: string): Promise<void> {
    this.started = new Date()
    this.questionsBy = this.ollama.getModel()
    this.state = { ...this.empty(), stage: "preparing", role }
    this.changed(this.state)
    try {
      const system = this.system()
      // A model on this Mac reads the fixed part once, so that each critique
      // starts from it. Not while Gemini is chosen: Google needs no warning,
      // and the wait would hold up questions that take it a second or two.
      if (!isGemini(this.ollama.getModel())) await this.ollama.warmSystem(system)
      const task = QUESTIONS_TASK.replace("{role}", () => role)
      let standIn: string | null = null
      const say = stoodIn("these questions")
      // Read just before the request: a model chosen during the warm-up or
      // the wait is the one asked. From here on a change cancels the request.
      this.questionsBy = this.ollama.getModel()
      const reply = await this.ollama.once(system, task, 0.6, undefined, (why, model) => (standIn = say(why, model)))
      const questions = reply
        .split("\n")
        .map(cleanQuestion)
        .filter((q) => q.length >= 12 && q.length <= 400)
        .slice(0, PRACTICE_QUESTIONS)
      if (questions.length < 2) throw new Error("The model did not return a usable list of questions. Try again.")
      this.set({ stage: "question", questions, index: 0, standIn })
    } catch (error) {
      this.state = { ...this.empty(), role, error: error instanceof Error ? error.message : String(error) }
      this.changed(this.state)
    }
  }

  // Critiques the user's answer to the current question.
  async answer(text: string): Promise<void> {
    if (this.state.stage !== "question") return
    const question = this.state.questions[this.state.index]
    const turn: Turn = { question, answer: text, critique: "", sources: [], model: this.ollama.getModel() }
    this.set({ stage: "critiquing", turns: [...this.state.turns, turn], error: null })
    try {
      const { pinned, exclude } = this.files()
      let passages = ""
      try {
        const hits = await this.notes.search(question, RETRIEVE_COUNT, exclude)
        if (hits.length > 0) {
          passages =
            "Passages from the user's notes that may be relevant:\n\n" +
            hits.map((h) => `--- ${title(h.file)}${h.heading ? " - " + h.heading : ""} ---\n${h.text}`).join("\n\n") +
            "\n\n"
        }
        turn.sources = [
          ...pinned.map((p) => `${title(p)} (whole file)`),
          ...hits.map((h) => {
            const heading = h.heading.split(" > ").pop()
            return heading ? `${title(h.file)}: ${heading}` : title(h.file)
          })
        ]
      } catch {
        // No search index or Ollama's embedding model missing: the critique
        // still has the pinned notes.
        turn.sources = pinned.map((p) => `${title(p)} (whole file)`)
      }

      const task = CRITIQUE_TASK.replace("{passages}", () => passages)
        .replace("{question}", () => question)
        .replace("{answer}", () => text)
      const say = stoodIn("this critique")
      // As for the questions: the model asked is the one chosen now, after
      // the search of the notes.
      turn.model = this.ollama.getModel()
      await this.ollama.once(
        this.system(),
        task,
        0.2,
        (piece) => {
          turn.critique += piece
          this.changed(this.state)
        },
        (why, model) => (turn.standIn = say(why, model))
      )
      // A blank line before each bold label, so each part is a paragraph;
      // then the length, which the app counts itself.
      turn.critique = `${turn.critique.trim().replace(/\n+(?=\*\*)/g, "\n\n")}\n\n${lengthNote(text)}`
      this.set({ stage: "reviewed" })
      this.save()
    } catch (error) {
      // Put the question back so the answer can be sent again.
      this.set({
        stage: "question",
        turns: this.state.turns.filter((t) => t !== turn),
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  // Moves past the current question without answering it.
  skip(): void {
    if (this.state.stage !== "question") return
    const question = this.state.questions[this.state.index]
    this.state = { ...this.state, turns: [...this.state.turns, { question, answer: "", critique: "", sources: [] }] }
    this.advance()
  }

  next(): void {
    if (this.state.stage === "reviewed") this.advance()
  }

  private advance(): void {
    const index = this.state.index + 1
    if (index >= this.state.questions.length) this.end()
    else this.set({ stage: "question", index, error: null })
  }

  // Ends the session and saves what was answered.
  end(): void {
    if (!this.isActive() || this.state.stage === "preparing" || this.state.stage === "critiquing") return
    // A save that failed stays said on the finished screen.
    const saved = this.save()
    this.set({ stage: "finished", error: saved ? null : this.state.error })
  }

  // Back to the role box, once a session is over. A session in progress
  // is left as it is, so the user can look at the chat and come back.
  close(): void {
    if (this.isActive()) return
    this.state = this.empty()
    this.changed(this.state)
  }

  // Writes the session as Markdown. Called after every critique, so a
  // session cut short by quitting is still on disk. False if it could not
  // be written.
  private save(): boolean {
    const answered = this.state.turns.filter((t) => t.answer)
    if (answered.length === 0) return true
    try {
      const d = this.started
      const roleTitle = this.state.role.split("\n")[0].trim()
      const slug = roleTitle.replace(/[^\p{L}\p{N} ,&()-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 50).trim()
      const name = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())} - ${slug || "practice"}.md`
      const file = path.join(this.dir, name)

      // Every model chosen during the session. When there was more than one,
      // each part says which.
      const models = [...new Set([this.questionsBy, ...answered.map((t) => t.model ?? this.questionsBy)])]
      const mixed = models.length > 1
      const writer = mixed
        ? `the model named under each${models.some(isGemini) ? ", except where a line says otherwise" : ""}`
        : models.some(isGemini)
          ? "Gemini, except where a line says otherwise"
          : "a small local model"
      const lines = [
        `# Practice session: ${roleTitle}`,
        "",
        `- Date: ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${two(d.getHours())}:${two(d.getMinutes())}`,
        `- Model chosen: ${models.join(", ")}`,
        `- Answered: ${answered.length} of ${this.state.questions.length} questions`,
        "",
        `The questions and critiques were written by ${writer}. Check any claim about your notes against the notes themselves.`,
        "",
        ...(mixed ? [`*Questions asked of ${this.questionsBy}.*`, ""] : []),
        ...(this.state.standIn ? [`*${this.state.standIn}*`, ""] : []),
        "## Role",
        "",
        this.state.role,
        ""
      ]
      this.state.turns.forEach((turn, i) => {
        lines.push(`## ${i + 1}. ${turn.question}`, "")
        if (!turn.answer) {
          lines.push("Skipped.", "")
          return
        }
        lines.push(`**My answer** (${wordCount(turn.answer)} words)`, "", turn.answer, "", "**Critique**", "", turn.critique, "")
        if (mixed) lines.push(`*Critique asked of ${turn.model ?? this.questionsBy}.*`, "")
        if (turn.standIn) lines.push(`*${turn.standIn}*`, "")
        if (turn.sources.length > 0) lines.push(`*Checked against: ${turn.sources.join(" · ")}*`, "")
      })

      fs.mkdirSync(this.dir, { recursive: true })
      const temporary = `${file}.tmp`
      fs.writeFileSync(temporary, lines.join("\n"))
      fs.renameSync(temporary, file)
      this.set({ file })
      return true
    } catch (error) {
      // Shown at once: the page is told of every change made through set().
      this.set({ error: `Could not save the session: ${error instanceof Error ? error.message : String(error)}` })
      return false
    }
  }
}
