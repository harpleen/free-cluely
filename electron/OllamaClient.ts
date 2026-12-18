import { spawn } from "node:child_process"

import type { Calculator } from "./Calculator"
import {
  ANSWER_AND_CHECK_MS,
  ANSWER_MAX_TOKENS,
  CHECK_AGAIN,
  CHECK_BUDGET_MS,
  CHECK_FOLLOW,
  CHECK_NOTE,
  CHECK_PROMPT,
  CHECK_TEMPERATURE,
  CHECK_TOKENS,
  CODE_CHECK,
  CONTEXT_TOKENS,
  GEMINI_CONTEXT_TOKENS,
  DEFAULT_MODEL,
  ENERGY_ANSWER_FORM,
  HISTORY_KEEP_EXCHANGES,
  HISTORY_MAX_EXCHANGES,
  LINK,
  MODEL_PICKS,
  type ModelPick,
  NOTES_PROMPT,
  OLLAMA_URL,
  OPENING,
  SYSTEM_PROMPT,
  GEMINI_ANSWER_TOKENS,
  FALLBACK_NOTE,
  THINK_HARDER,
  type QuestionKind,
  type ThinkingLevel,
  VOICE_INTRO
} from "./config"
import { type Gemini, GeminiError, isGemini } from "./Gemini"
import { conversationKind, leansOnEarlier, opensAsFollowUp, picksUpEarlier, thinkingKind, wantsCheck } from "./questions"

// How long Ollama keeps the model in memory after a request. Its default
// is five minutes; a practice session has longer pauses than that, and a
// reload costs the model everything it had read. While the app is open it
// renews this every few minutes (see stayLoaded), so this is in effect how
// long the model outlives a crash of the app; a normal quit lets it go at
// once.
const KEEP_ALIVE = "30m"

// Rough sizes for deciding whether a conversation still fits in the
// model's memory: an English token is about three and a half characters,
// an answer is given room for 700 tokens, and a screenshot sent as a
// picture counts as about 1,500 tokens.
const CHARS_PER_TOKEN = 3.5
const ANSWER_TOKENS = 700
const IMAGE_CHARS = 1500 * CHARS_PER_TOKEN

// The shortest answer the model is asked to read back ahead of the next
// question (see settle): about 60 tokens.
const SETTLE_MIN_CHARS = 200

// How much chance is let into the choice of each word of an answer: a
// little. With none (0) the model always takes its likeliest word, which
// sounds safer and measured worse: in both runs of the 25 test questions
// at 0 it led one sum with a wrong figure, which it got right in every
// run at 0.2 (1 Dec 2026).
const ANSWER_TEMPERATURE = 0.2

interface ChatMessage {
  role: "user" | "assistant"
  content: string
  images?: string[] // base64, no data: prefix
}

// A turn as it is remembered. `plain` is the user's question without the
// screen text or note passages that were sent with it, for when the
// conversation is cut back (see trim). `checked` is what a program run to
// check an answer printed, told to the model with a follow-up (see send).
// `screen` marks a question asked about the screen; `followsOn` and
// `afterScreen` say whether a question came after another, and after such a
// one (see check). None is sent as it is.
type StoredMessage = ChatMessage & {
  plain?: string
  checked?: string
  screen?: boolean
  followsOn?: boolean
  afterScreen?: boolean
}

type WireMessage = ChatMessage | { role: "system"; content: string }

// The part of the user's notes that goes with every request: how they
// speak, and their pinned files. `any` is true when questions are to be
// answered under the rules for notes: something is indexed, pinned or
// not, or a notes folder is in use (see fixed() in main.ts).
export interface FixedNotes {
  voice?: string
  pinned?: string
  // The pinned notes cut to what the model on this Mac holds, when the ones
  // above are cut to Gemini's larger cap (see PINNED_MAX_CHARS_GEMINI).
  pinnedLocal?: string
  any: boolean
}

// The program in a reply that was asked for one, once its block is closed.
const codeIn = (reply: string): string | null => reply.match(/```(?:python3?|py)?[ \t]*\r?\n([\s\S]*?)```/i)?.[1] ?? null

// An answer on screen that works something out.
const SHOWS_WORKING = /[=≈]|\\approx/

// Resolves when the signal is aborted, so that a wait can be given up.
const givenUp = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))

// A figure with a long fraction, taken whole, thousands separators and
// exponent included. One grouped some other way ("12_999.99...") is left.
const LONG_FRACTION = /(?<![\d.,]|\d[ _'’   ])-?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{9,}(?:e[-+]?\d+)?(?![\d.])/g

// Rounds away the tail of a binary fraction ("2100.000000000051" is 2100):
// of a figure printed to the full 15 digits or more, or one ending in a run
// of noughts or nines. Ten significant figures, but never fewer than two
// decimal places. Anything else is left as printed.
function rounded(figure: string): string {
  const [mantissa, exponent] = figure.split("e")
  const [whole, fraction] = mantissa.split(".")
  const leading = whole.replace(/\D/g, "").replace(/^0+/, "")
  const digits = `${leading}${fraction}`.replace(/^0+/, "")
  if ((digits.length < 15 && !/(?:0{6,}|9{6,})\d{0,4}$/.test(fraction)) || leading.length > 15) return figure
  const value = Number(mantissa.replace(/,/g, ""))
  let text =
    Math.abs(value) >= 1 ? value.toFixed(Math.max(2, 10 - leading.length)) : String(Number(value.toPrecision(10)))
  if (text.includes(".") && !text.includes("e")) text = text.replace(/\.?0+$/, "")
  // Never rounded up to certainty: 1 - 0.5**40 is not 1.
  if (/^-?(?:1|100)$/.test(text) && Math.abs(Number(text)) - Math.abs(value) > 8 * Number.EPSILON * Math.abs(value))
    return figure
  if (whole.includes(",")) text = text.replace(/^(-?\d+)/, (head) => head.replace(/\B(?=(?:\d{3})+$)/g, ","))
  return exponent === undefined ? text : `${text}e${exponent}`
}

// A search that found nothing, or a sum that blew up, bare or in brackets or
// after a label. "None of A to D" is an answer.
const NOTHING =
  /\bNone\b(?!\s+of\b)|\bnan\b|\bNaN\b|(?:^|[([{,=:]\s*)-?[£$€]?-?(?:inf|Infinity)\b(?!\s+of\b)|^(?:\[\]|\{\}|\(\)|set\(\))/

// What a program gave as its answer: its last "ANSWER:" line, or else the
// last line it printed, with long fractions rounded (see rounded). Null for
// nothing, or too much to be an answer.
export function printedAnswer(output: string): string | null {
  const marked = [...output.matchAll(/ANSWER:[ \t]*(.+?)[ \t]*$/gm)].pop()?.[1]
  const answer = (marked ?? output.split("\n").map((line) => line.trim()).filter(Boolean).pop() ?? "")
    .replace(LONG_FRACTION, rounded)
    .trim()
  return answer && !NOTHING.test(answer) && answer.length <= 200 ? answer : null
}

// Talks to Ollama on this machine, and, only while a Gemini model is
// chosen, to Google (see Gemini.ts). Holds the conversation so each
// question is answered with the earlier ones in view.
//
// Speed rests on one rule: every request starts with the same text (the
// rules, the fixed notes and the opening exchange), so the model reads
// that text once, at start-up, and each question costs only its own
// words. A request that started differently would make the model read the
// notes again, for that request and for the one after it. See OPENING in
// config.ts.
export class OllamaClient {
  private history: StoredMessage[] = []
  // Whether a turn of this conversation has gone to the energy route (until
  // Reset), and the route of the question now being answered (see send).
  private energyTalk = false
  private turnKind: QuestionKind | undefined
  private controller: AbortController | null = null
  private fixed: FixedNotes = { any: false }

  // `model` is the chosen one: a model Ollama runs, or a Gemini model, which
  // `gemini` asks. `standIn` is then the local model that answers when
  // Gemini cannot, and writes the sum check's programs.
  constructor(
    private model: string,
    private readonly calculator: Calculator | null = null,
    private readonly gemini: Gemini | null = null,
    private standIn: string = DEFAULT_MODEL
  ) {}

  // Told when the local model answers in Gemini's place.
  onNotice: (text: string) => void = () => {}

  getModel(): string {
    return this.model
  }

  // The model Ollama holds: the chosen one, or Gemini's stand-in.
  getLocalModel(): string {
    return isGemini(this.model) ? this.standIn : this.model
  }

  setModel(name: string): void {
    if (isGemini(name) && !isGemini(this.model)) this.standIn = this.model
    this.model = name
    this.thinking = undefined
  }

  // Some models reason privately before answering unless told not to. That
  // can add tens of seconds on a small machine, so it is switched off for
  // models that have the option. Models without it must not be sent the
  // setting at all, so the model is asked what it supports, once.
  private thinking: boolean | undefined
  private async extraOptions(): Promise<{ think?: false }> {
    if (this.thinking === undefined) {
      try {
        const response = await fetch(`${OLLAMA_URL}/api/show`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: this.getLocalModel() }),
          signal: AbortSignal.timeout(5000)
        })
        // A model that is not installed yet has no answer to give: ask
        // again next time, or "no such switch" would be remembered for a
        // model pulled a minute later.
        if (!response.ok) return {}
        const data = (await response.json()) as { capabilities?: string[] }
        this.thinking = (data.capabilities ?? []).includes("thinking")
      } catch {
        return {} // Ollama unreachable: the request itself will report it.
      }
    }
    return this.thinking ? { think: false } : {}
  }

  reset(): void {
    this.cancel()
    this.history = []
    this.energyTalk = false
  }

  cancel(): void {
    this.controller?.abort()
    this.controller = null
    this.dropSettle()
    this.dropCheck()
  }

  // After an answer, the model is asked to read that answer back, in the
  // quiet that follows it, so that the next question does not wait for
  // it (see LINK in config.ts). The request carries the conversation up
  // to the linking user turn and asks for a single token, which is
  // thrown away. It is dropped the moment anything else needs the model.
  private settling: AbortController | null = null
  private settled: Promise<void> = Promise.resolve() // the last read-back

  private settle(system: string): void {
    this.dropSettle()
    // Google keeps what it has read by itself (see Gemini.ts).
    if (isGemini(this.model)) {
      this.settled = Promise.resolve()
      return
    }
    const controller = new AbortController()
    this.settling = controller
    const messages = [...this.opened(system, this.history), { role: "user", content: LINK.user }]
    this.settled = (async () => {
      try {
        const extra = await this.extraOptions()
        await fetch(`${OLLAMA_URL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
          body: JSON.stringify({
            model: this.model,
            ...extra,
            stream: false,
            keep_alive: KEEP_ALIVE,
            options: { num_ctx: CONTEXT_TOKENS, temperature: 0.2, num_predict: 1 },
            messages
          })
        })
      } catch {
        // Only a head start: the next question does the reading instead.
      } finally {
        if (this.settling === controller) this.settling = null
      }
    })()
  }

  private dropSettle(): void {
    this.settling?.abort()
    this.settling = null
  }

  // A second look at a sum or a puzzle that has just been answered: the
  // model is asked, with nothing but the question, for a program that works
  // it out, and the program is run in the sandbox. Returns the line to show
  // under the answer, or null when there is nothing to show: not that sort
  // of question, no program, or one that did not finish. Dropped as soon as
  // anything else needs the model.
  private checking: AbortController | null = null
  private askedAt = 0 // when the last question was sent

  // Off unless CODE_CHECK in config.ts turns it on (off since 16 Dec 2026).
  codeCheck: boolean = CODE_CHECK

  async check(question: string, onStart: () => void = () => {}): Promise<string | null> {
    if (!this.codeCheck) return null
    const answered = this.history[this.history.length - 1]
    if (!this.calculator || this.controller || answered?.role !== "assistant") return null
    const asked = this.history[this.history.length - 2]
    // The program writer sees only this question. So no check of one that
    // carries on from an earlier one, nor of any asked while a question about
    // the screen is still remembered, which it may be about.
    if (!wantsCheck(question) || opensAsFollowUp(question)) return null
    if (asked?.afterScreen || (asked?.followsOn && leansOnEarlier(question))) return null
    // A line goes only under an answer that works something out. One from the
    // notes or from knowledge does not, and the program would have to make
    // the facts up.
    if (!SHOWS_WORKING.test(answered.content)) return null
    const left = ANSWER_AND_CHECK_MS - (Date.now() - this.askedAt)
    if (left <= 0) return null
    this.dropCheck()
    const controller = new AbortController()
    this.checking = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(CHECK_BUDGET_MS, left))])
    try {
      if (!(await this.calculator.available()) || signal.aborted) return null
      onStart()
      // The answer is read back first. Sent at the same moment, Ollama has
      // served the check's short request ahead of the long read-back, and
      // the next question then waited while the answer was read (3 Dec 2026).
      await Promise.race([this.settled, givenUp(signal)])
      if (signal.aborted) return null
      const code = await this.program(question, signal)
      if (code === null) return null
      const result = await this.calculator.run(code, signal)
      const printed = result.done ? printedAnswer(result.output) : null
      // Not if something newer has the model, or the conversation moved on.
      if (signal.aborted || printed === null || this.history[this.history.length - 1] !== answered) return null
      // The model is told of it with a follow-up (see send).
      answered.checked = printed
      // Shown as code, so that "2**10" is not read as bold.
      return CHECK_NOTE.replace("{answer}", () => printed.replace(/`/g, "'"))
    } catch {
      return null // only a second look: the answer stands without it
    } finally {
      if (this.checking === controller) this.checking = null
    }
  }

  // Stops a check under way. Called as soon as anything newer starts, before
  // it searches the notes or reads the screen.
  dropCheck(): void {
    this.checking?.abort()
    this.checking = null
  }

  // The program the model writes for a question, or null if it wrote none.
  // A program that was cut off or left open is asked for once more; a reply
  // that finished without starting one is taken at its word. The requests
  // carry nothing of the chat: no rules, no notes, no earlier answer.
  private async program(question: string, signal: AbortSignal): Promise<string | null> {
    const messages: WireMessage[] = [
      { role: "system", content: CHECK_PROMPT },
      { role: "user", content: question }
    ]
    const first = await this.write(messages, signal)
    const code = codeIn(first.reply)
    if (code !== null || signal.aborted) return signal.aborted ? null : code
    if (!first.cut && !first.reply.includes("```")) return null
    const again = await this.write(
      [...messages, { role: "assistant", content: first.reply }, { role: "user", content: CHECK_AGAIN }],
      signal
    )
    return signal.aborted ? null : codeIn(again.reply)
  }

  // One request for a program, stopped as soon as its code block closes.
  // `cut` is true if the length limit ended it first.
  private async write(messages: WireMessage[], signal: AbortSignal): Promise<{ reply: string; cut: boolean }> {
    const enough = new AbortController()
    let reply = ""
    let cut = false
    try {
      await this.stream(
        messages,
        CHECK_TEMPERATURE,
        AbortSignal.any([signal, enough.signal]),
        (piece) => {
          reply += piece
          if (codeIn(reply) !== null) enough.abort()
        },
        () => (cut = true),
        CHECK_TOKENS,
        "check"
      )
    } catch (error) {
      if (!enough.signal.aborted) throw error
    }
    return { reply, cut }
  }

  async isRunning(): Promise<boolean> {
    try {
      const response = await fetch(`${OLLAMA_URL}/api/version`, {
        signal: AbortSignal.timeout(1500)
      })
      return response.ok
    } catch {
      return false
    }
  }

  // The models Ollama runs on this Mac. Ollama can also list models that
  // run on its own cloud service, reached through the same local address;
  // those would send the notes and every question off the Mac, so they are
  // left out.
  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${OLLAMA_URL}/api/tags`, {
        signal: AbortSignal.timeout(3000)
      })
      if (!response.ok) return []
      const data = (await response.json()) as { models?: { name: string; remote_host?: string; remote_model?: string }[] }
      return (data.models ?? [])
        .filter((m) => !m.remote_host && !m.remote_model)
        .map((m) => m.name)
        .sort()
    } catch {
      return []
    }
  }

  // Tells the client which notes go with every request. Call warm() after
  // a change, so the model reads the new text before the next question.
  setFixed(notes: FixedNotes): void {
    this.fixed = notes
  }

  // Today's date, for the rules ("a job that ended before today is over").
  // Worked out once: text that changed at midnight would make the model
  // read the notes again in the middle of a session.
  private readonly today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })

  // The fixed start of every chat request: rules, then how the user
  // speaks, then their pinned notes.
  private system(fixed: FixedNotes = this.fixed, local = false): string {
    if (!fixed.any) return SYSTEM_PROMPT
    return [
      NOTES_PROMPT.replace("{today}", this.today),
      fixed.voice ? `${VOICE_INTRO}\n\n${fixed.voice}` : "",
      (local && fixed.pinnedLocal !== undefined ? fixed.pinnedLocal : fixed.pinned) ?? ""
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  // A system prompt, the opening exchange, then the turns given, with the
  // linking exchange between each answer and the next question.
  private opened(system: string, turns: StoredMessage[]): WireMessage[] {
    const wire: WireMessage[] = [
      { role: "system", content: system },
      { role: "user", content: OPENING.user },
      { role: "assistant", content: OPENING.assistant }
    ]
    turns.forEach(({ role, content, images }, index) => {
      if (role === "user" && index > 0) {
        wire.push({ role: "user", content: LINK.user }, { role: "assistant", content: LINK.assistant })
      }
      wire.push(images ? { role, content, images } : { role, content })
    })
    return wire
  }

  // Has the model read the fixed start of the chat prompt before the first
  // question arrives. Reading it takes a few seconds (around 20 on an 8 GB
  // M1); done here, that wait is not added to an answer.
  async warm(): Promise<void> {
    await this.warmSystem(this.system(this.fixed, true))
  }

  // The same, for any fixed system prompt (practice mode has its own). Only
  // the model on this Mac is asked: while Gemini is chosen that is its
  // stand-in, which reads the notes so that it can take over without a
  // wait. Google is sent nothing ahead of a question (see Gemini.warm).
  async warmSystem(system: string): Promise<void> {
    if (this.controller) return
    this.dropSettle()
    return this.warmLocal(system)
  }

  // The request stops at the end of the opening user turn, which leaves
  // Ollama a point to resume from that every later request shares.
  private async warmLocal(system: string): Promise<void> {
    try {
      const extra = await this.extraOptions()
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(120000),
        body: JSON.stringify({
          model: this.getLocalModel(),
          ...extra,
          stream: false,
          keep_alive: KEEP_ALIVE,
          options: { num_ctx: CONTEXT_TOKENS, temperature: 0.2, num_predict: 1 },
          messages: [
            { role: "system", content: system },
            { role: "user", content: OPENING.user }
          ]
        })
      })
    } catch {
      // Warming is an optimisation. If Ollama is down, the first real
      // question reports it.
    }
  }

  // Keeps the model in memory without giving it anything to read, so the
  // notes it read at start-up are not thrown away after half an hour of
  // quiet. Returns "absent" when Ollama is running but no longer holds the
  // model (the caller then has it read the notes again), "loaded" when it
  // does, and "unknown" when Ollama cannot be reached. While Gemini is
  // chosen this looks after its stand-in and never asks anything of Gemini,
  // as each request to it costs money.
  async stayLoaded(): Promise<"loaded" | "absent" | "unknown"> {
    if (this.controller) return "loaded"
    const model = this.getLocalModel()
    try {
      const response = await fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(3000) })
      if (!response.ok) return "unknown"
      const data = (await response.json()) as { models?: { name?: string; model?: string }[] }
      const held = (data.models ?? []).some((m) => m.name === model || m.model === model)
      if (!held) return "absent"
      // A request with no messages only resets Ollama's clock for the
      // model. The context size must match every other request, or Ollama
      // would start the model again and lose what it has read.
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ model, messages: [], keep_alive: KEEP_ALIVE, options: { num_ctx: CONTEXT_TOKENS } })
      })
      return "loaded"
    } catch {
      return "unknown"
    }
  }

  // The request unload() makes, for when the app is on its way out and
  // cannot wait for a reply. It is handed to a small program of its own
  // (curl, which every Mac has), which goes on after the app has gone. Like
  // every other request it goes to Ollama on this Mac and nowhere else.
  unloadOnExit(): void {
    this.dropCheck()
    try {
      const child = spawn(
        "/usr/bin/curl",
        [
          // First of all: take no settings from a ~/.curlrc, and use no
          // proxy whatever the environment says, so that the request can
          // only go where it is addressed.
          "--disable",
          "--noproxy",
          "*",
          "--silent",
          "--max-time",
          "3",
          "--output",
          "/dev/null",
          "--header",
          "Content-Type: application/json",
          "--data",
          JSON.stringify({ model: this.getLocalModel(), messages: [], keep_alive: 0 }),
          `${OLLAMA_URL}/api/chat`
        ],
        { detached: true, stdio: "ignore" }
      )
      child.on("error", () => {})
      child.unref()
    } catch {
      // Ollama lets go by itself after KEEP_ALIVE anyway.
    }
  }

  // Asks Ollama to let go of the model now, freeing its memory. Used when
  // another model is chosen. Gives up after a second and a half.
  async unload(): Promise<void> {
    this.dropCheck()
    try {
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(1500),
        body: JSON.stringify({ model: this.getLocalModel(), messages: [], keep_alive: 0 })
      })
    } catch {
      // Ollama lets go by itself after KEEP_ALIVE anyway.
    }
  }

  // The question "Think harder" would ask again: the last one answered, in
  // the words shown in the chat. null when nothing has been answered.
  lastQuestion(): string | null {
    const answered = this.history[this.history.length - 1]
    const asked = this.history[this.history.length - 2]
    if (answered?.role !== "assistant" || asked?.role !== "user") return null
    return asked.plain ?? asked.content
  }

  // "Think harder": the last question asked again of THINK_HARDER's model,
  // which is the Neon model button on a question already answered.
  async thinkHarder(onChunk: (piece: string) => void): Promise<string> {
    const neon = MODEL_PICKS.find((p) => p.model === THINK_HARDER.model)
    if (!neon) throw new Error("Think harder has no model set")
    return this.askAgain(neon, onChunk)
  }

  // A model button on a question already answered: the last question, exactly
  // as it was sent (notes, screen text and picture included) and with the
  // chat before it, asked again of the model picked, with that pick's clock
  // for first words and room to think. Its answer takes the place of the
  // earlier one, so a follow-up builds on it. Only Gemini can do this: the
  // model on this Mac does not stand in, and a failure is said plainly.
  async askAgain(pick: ModelPick, onChunk: (piece: string) => void): Promise<string> {
    if (this.controller) throw new Error("Still answering the last question.")
    const question = this.lastQuestion()
    if (question === null) throw new Error("Nothing has been answered yet, so there is nothing to ask again.")
    if (!this.gemini) throw new Error(`${pick.label} needs Gemini, which is not set up`)
    this.dropSettle()
    this.dropCheck()
    const answered = this.history[this.history.length - 1]
    const before = this.history.slice(0, -1)
    this.controller = new AbortController()
    this.askedAt = Date.now()
    try {
      const reply = await this.gemini.stream(
        pick.model,
        this.opened(this.system(), before),
        this.controller.signal,
        onChunk,
        () => onChunk("\n\n*(Cut short: the answer ran too long.)*"),
        pick.maxTokens ?? GEMINI_ANSWER_TOKENS,
        pick.thinking ?? this.gemini.thinkingFor(pick.model, question),
        undefined, // asked as itself
        pick.firstWordsMs
      )
      // Reset while it was answering leaves nothing to replace.
      const at = this.history.lastIndexOf(answered)
      if (at >= 0) this.history[at] = { role: "assistant", content: reply }
      return reply
    } catch (error) {
      if (error instanceof GeminiError) throw new Error(`${pick.label} could not answer: ${error.message}. The earlier answer stands.`)
      throw error
    } finally {
      this.controller = null
    }
  }

  // Sends one user turn and calls onChunk with each piece of the reply as
  // the model writes it. Three things can go with the question: `context`
  // (the text read from a screenshot), `passages` (the search results for
  // this question) and `image` (the screenshot itself).
  //
  // The turn is remembered exactly as it was sent, context and passages
  // included. That matters for speed: the next request then begins with
  // this one word for word, and the model reads on from where it stopped.
  // The conversation is kept in bounds by trim() instead.
  //
  // `pick` is a model the user chose for this one question (a model button):
  // it is asked whatever kind of question this is.
  async send(
    text: string,
    image: string | undefined,
    onChunk: (piece: string) => void,
    extras: { passages?: string; context?: string; pick?: ModelPick } = {}
  ): Promise<string> {
    if (this.controller) {
      throw new Error("Still answering the last question.")
    }
    this.dropSettle()
    this.dropCheck()

    // At most one screenshot is ever sent as a picture, which keeps memory
    // use flat on a small machine. The newest one stays in view for
    // follow-up questions ("and what happened after 2022?") until another
    // picture takes its place or the conversation is cut back.
    if (image) for (const message of this.history) delete message.images

    // The figure a check showed under the last answer goes with a question
    // that picks that answer up (see picksUpEarlier). Written into the
    // answer instead, it made the model read the whole answer again, and the
    // question waited 3 s (3 Dec 2026).
    const printed = this.codeCheck && picksUpEarlier(text) ? this.history[this.history.length - 1]?.checked : undefined
    const check = printed === undefined ? undefined : CHECK_FOLLOW.replace("{answer}", () => printed)
    const before = [check, extras.context, extras.passages].filter(Boolean).join("\n\n")
    const turn: StoredMessage = { role: "user", content: before ? `${before}\n\nQuestion: ${text}` : text }
    if (before || image) turn.plain = text
    if (extras.context || image) turn.screen = true
    if (image) turn.images = [image]
    // Noted before the conversation is cut back, which may take every earlier turn.
    turn.followsOn = this.history.length > 0
    turn.afterScreen = this.history.some((m) => m.screen)
    // A question on the energy route gets ENERGY_ANSWER_FORM after the rest of
    // the prompt, for that question alone: the notes before it stay the same
    // from question to question, so Gemini can still reuse its reading of them.
    // Once a turn of this conversation has gone to the energy route, later
    // turns stay on it, with its model and rules, unless plainly about the
    // user (conversationKind, NEXT-13).
    const energy = isGemini(this.model) && conversationKind(text, this.energyTalk) === "energy"
    // The route stream() asks by, for this question alone.
    this.turnKind = isGemini(this.model) ? conversationKind(text, this.energyTalk) : undefined
    const system = energy ? `${this.system()}\n\n${ENERGY_ANSWER_FORM}` : this.system()
    this.trim(system.length + turn.content.length + (image ? IMAGE_CHARS : 0))
    this.history.push(turn)

    this.controller = new AbortController()
    this.askedAt = Date.now()
    try {
      // Very little chance in the choice of words: see ANSWER_TEMPERATURE.
      const reply = await this.stream(
        this.opened(system, this.history),
        ANSWER_TEMPERATURE,
        this.controller.signal,
        onChunk,
        // The model reached its limit part-way through. Say so under the
        // answer in the chat; the note is not kept as part of the answer,
        // and is not added in practice mode, where Reset would not help.
        () => onChunk("\n\n*(Cut short: the answer ran too long. Ask again, or press Reset first if this keeps happening.)*"),
        ANSWER_MAX_TOKENS,
        "chat",
        undefined, // the usual notice if the model on this Mac stands in
        true,
        extras.pick
      )
      this.history.push({ role: "assistant", content: reply })
      if (energy) this.energyTalk = true
      this.controller = null
      // Not worth a request for a short answer, which is read back in a
      // tenth of a second anyway.
      if (reply.length >= SETTLE_MIN_CHARS) this.settle(system)
      return reply
    } catch (error) {
      // Leave the conversation as it was before this turn.
      if (this.history[this.history.length - 1] === turn) this.history.pop()
      throw error
    } finally {
      this.controller = null
      this.turnKind = undefined
    }
  }

  // A chat request made for Gemini, as the model on this Mac standing in can
  // take it (15 Dec 2026): the pinned notes cut to its own cap, and, if the
  // whole is still more than it holds, only the question being asked, as
  // trim leaves it when nothing earlier fits. Anything else goes as it is.
  private forLocal(messages: WireMessage[]): WireMessage[] {
    if (this.fixed.pinnedLocal === undefined || messages[0]?.role !== "system" || messages[0].content !== this.system()) return messages
    const local: WireMessage[] = [{ role: "system", content: this.system(this.fixed, true) }, ...messages.slice(1)]
    const size = local.reduce((sum, m) => sum + m.content.length, 0)
    if (size <= (CONTEXT_TOKENS - ANSWER_TOKENS) * CHARS_PER_TOKEN || local.length <= 4) return local
    return [...local.slice(0, 3), local[local.length - 1]]
  }

  // Cuts the conversation back before a new turn, when it has grown past
  // HISTORY_MAX_EXCHANGES or would no longer fit in the model's memory
  // with the new turn (`incoming` is the size of the fixed text plus that
  // turn, in characters) and room for the answer. The cut is to the last
  // few exchanges in one step, or to nothing if even those do not fit:
  // see HISTORY_MAX_EXCHANGES in config.ts for why not one at a time.
  //
  // After a cut the model has to read the kept exchanges again, whatever
  // they hold. So they are slimmed at that moment, when it costs nothing:
  // each kept question loses the screen text, passages or picture that
  // went with it, and keeps its answer. Read again in full, two kept
  // screenshots added ten seconds to the next answer.
  private trim(incoming: number): void {
    const size = (messages: StoredMessage[]) =>
      messages.reduce((sum, m) => sum + m.content.length + (m.images ? IMAGE_CHARS : 0), 0)
    const room = ((isGemini(this.model) ? GEMINI_CONTEXT_TOKENS : CONTEXT_TOKENS) - ANSWER_TOKENS) * CHARS_PER_TOKEN - incoming
    if (this.history.length >= HISTORY_MAX_EXCHANGES * 2 || size(this.history) > room) {
      this.history = this.history
        .slice(-HISTORY_KEEP_EXCHANGES * 2)
        .map((m): StoredMessage => ({ role: m.role, content: m.plain ?? m.content, ...(m.screen ? { screen: true } : {}) }))
      if (size(this.history) > room) this.history = []
    }
  }

  // A one-off request with its own system prompt, used by practice mode.
  // It is not added to the conversation and does not see it. `onStandIn` is
  // told, in place of onNotice, if the model on this Mac answers for Gemini.
  // Without onChunk nothing is shown until the end, so a reply from Gemini
  // that fails part-way can still be given by the stand-in.
  async once(
    system: string,
    user: string,
    temperature: number,
    onChunk?: (piece: string) => void,
    onStandIn?: (why: string, model: string) => void
  ): Promise<string> {
    if (this.controller) throw new Error("Still answering the last question.")
    this.dropSettle()
    this.dropCheck()
    this.controller = new AbortController()
    try {
      return await this.stream(
        this.opened(system, [{ role: "user", content: user }]),
        temperature,
        this.controller.signal,
        onChunk ?? (() => {}),
        undefined,
        undefined,
        "once",
        onStandIn,
        onChunk !== undefined
      )
    } finally {
      this.controller = null
    }
  }

  // Sends the messages to the chosen model and returns the reply, calling
  // onChunk with each piece as it arrives, and onCutShort if the model ran
  // out of room, or reached `maxTokens`, before it had finished. `kind` is
  // a turn of the chat, a one-off request, or one for a program (see
  // program).
  //
  // A program is always written on this Mac, whichever model answers: the
  // check is a second look that costs nothing and sends nothing anywhere
  // (with the local model's programs under Gemini's answers, an estimated
  // 105 of the 115 kept-back maths questions end right, against 100 for
  // Gemini alone; 6 Dec 2026).
  //
  // When Gemini cannot answer, the stand-in on this Mac does, and onStandIn
  // is told why once it has begun. Not if some of Gemini's words are already
  // on screen: two models' halves of an answer do not make one. `shown` is
  // false when the caller shows nothing until the reply is complete.
  private async stream(
    messages: WireMessage[],
    temperature: number,
    signal: AbortSignal,
    onChunk: (piece: string) => void,
    onCutShort: () => void = () => {},
    maxTokens?: number,
    kind: "chat" | "once" | "check" = "chat",
    onStandIn: (why: string, model: string) => void = (why, model) =>
      this.onNotice(`${why}, so ${model} on this Mac is answering instead.`),
    shown = true,
    // A model the user picked for this one question (a model button).
    pick?: ModelPick
  ): Promise<string> {
    // With no model running on this Mac (an 8 GB Mac runs without Ollama),
    // Gemini writes the program instead: the check is still run here, and the
    // question has already gone to Gemini.
    const localCheck = kind === "check" && !(isGemini(this.model) && this.gemini && !(await this.isRunning()))
    if (!isGemini(this.model) || localCheck) {
      return this.askOllama(messages, temperature, signal, onChunk, onCutShort, maxTokens)
    }
    // Not a case for the stand-in: a test runner that forgot to pass Gemini
    // would measure the model on this Mac under Gemini's name.
    if (!this.gemini) throw new Error("Gemini is not set up")
    if (kind === "check") {
      // Thinking counts towards Gemini's room, so it gets the answer's room.
      return this.gemini.stream(this.model, messages, signal, onChunk, onCutShort, GEMINI_ANSWER_TOKENS, "low")
    }
    let begun = false
    let why: string
    // A question asked in the chat gets the thinking set for its kind (see
    // byQuestion in config.ts): the words after "Question: " in the last turn,
    // past any notes or screen text that go before them.
    let thinking: ThinkingLevel | undefined
    // ... and is asked of the model set for its kind (modelByQuestion), if any.
    let askAs: string | undefined
    // The chosen model's own thinking for this kind of question: what it
    // answers with if a model asked in its place fails.
    let usual: ThinkingLevel | undefined
    // ... with its own clock for first words, if its kind has one.
    let routeFirstMs: number | undefined
    if (kind === "chat") {
      const last = [...messages].reverse().find((m) => m.role === "user")?.content ?? ""
      const at = last.lastIndexOf("\n\nQuestion: ")
      const question = at < 0 ? last : last.slice(at + "\n\nQuestion: ".length)
      // The route send() set for this question (it knows the conversation),
      // or the question's own.
      const route = this.turnKind ?? thinkingKind(question)
      usual = this.gemini.thinkingFor(this.model, question, route)
      // A model the user picked is asked whatever kind of question this is,
      // at the pick's own thinking level if it has one.
      thinking = pick?.thinking ?? usual
      const routed = pick ? pick.model : this.gemini.modelFor(this.model, question, route)
      if (routed !== this.model) askAs = routed
      if (askAs && !pick) routeFirstMs = this.gemini.firstWordsFor(this.model, question, route)
    }
    // Gemini has its own room for an answer: any thinking counts towards it.
    // A picked model has its own room and its own clock for first words on
    // the first asking; the chosen model answering in its place has the usual.
    const ask = (as: string | undefined, first: boolean) =>
      this.gemini!.stream(
        this.model,
        messages,
        signal,
        (piece) => {
          if (shown) begun = true
          onChunk(piece)
        },
        onCutShort,
        (first && pick?.maxTokens) || GEMINI_ANSWER_TOKENS,
        first ? thinking : usual,
        as,
        first ? (pick?.firstWordsMs ?? routeFirstMs) : undefined
      )
    try {
      return await ask(askAs, true)
    } catch (error) {
      if (!(error instanceof GeminiError)) throw error // stopped, for one
      if (begun) throw new Error(`${error.message}, part-way through. Ask again.`)
      why = error.message
    }
    // The model set for this kind of question failed before its first words:
    // the chosen model answers instead, before the one on this Mac is tried.
    if (askAs) {
      this.onNotice(`${this.gemini.label(askAs)} did not answer (${why}), so ${this.gemini.label(this.model)} is answering instead.`)
      try {
        // Said under the answer in the window too (not kept in the conversation,
        // like the cut-short note), so an answer is never taken for the routed
        // model's (15 Dec 2026).
        const reply = await ask(undefined, false)
        const note = FALLBACK_NOTE.replace("{model}", this.gemini.label(this.model)).replace("{routed}", this.gemini.label(askAs))
        onChunk(note)
        return reply
      } catch (error) {
        if (!(error instanceof GeminiError)) throw error
        if (begun) throw new Error(`${error.message}, part-way through. Ask again.`)
        why = error.message
      }
    }
    const model = this.standIn
    // No model on this Mac to stand in (an 8 GB Mac runs without Ollama):
    // said plainly, at once, rather than as an Ollama error.
    if (!(await this.isRunning())) {
      if (signal.aborted) throw new Error("Cancelled.")
      throw new Error(`${why}. There is no model running on this Mac to answer instead, so ask again in a moment.`)
    }
    let said = false
    const say = () => {
      if (said) return
      said = true
      onStandIn(why, model)
    }
    try {
      const reply = await this.askOllama(
        this.forLocal(messages),
        temperature,
        signal,
        (piece) => {
          say()
          onChunk(piece)
        },
        onCutShort,
        maxTokens
      )
      say()
      return reply
    } catch (error) {
      if (signal.aborted) throw error
      const also = error instanceof Error ? error.message : String(error)
      throw new Error(`${why}, and ${model} on this Mac could not answer either: ${also}`)
    }
  }

  private async askOllama(
    messages: WireMessage[],
    temperature: number,
    signal: AbortSignal,
    onChunk: (piece: string) => void,
    onCutShort: () => void,
    maxTokens?: number
  ): Promise<string> {
    const extra = await this.extraOptions()
    let response: Response
    try {
      response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model: this.getLocalModel(),
          ...extra,
          stream: true,
          keep_alive: KEEP_ALIVE,
          options: { num_ctx: CONTEXT_TOKENS, temperature, ...(maxTokens ? { num_predict: maxTokens } : {}) },
          messages
        })
      })
    } catch (error) {
      if (signal.aborted) throw new Error("Cancelled.")
      throw new Error("Ollama is not running. Run `brew services start ollama` in a terminal, then try again.")
    }

    if (response.status === 404) {
      const model = this.getLocalModel()
      throw new Error(
        `The model "${model}" is not installed. Run \`ollama pull ${model}\` in a terminal, or pick another model under Models.`
      )
    }
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => "")
      throw new Error(`Ollama returned an error (${response.status}). ${detail}`)
    }

    // Ollama streams one JSON object per line.
    let reply = ""
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline: number
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (!line) continue
          const part = JSON.parse(line) as {
            message?: { content?: string }
            error?: string
            done_reason?: string
          }
          if (part.error) throw new Error(part.error)
          const piece = part.message?.content ?? ""
          if (piece) {
            reply += piece
            onChunk(piece)
          }
          if (part.done_reason === "length") onCutShort()
        }
      }
    } catch (error) {
      if (signal.aborted) throw new Error("Cancelled.")
      throw error
    }
    return reply
  }
}
