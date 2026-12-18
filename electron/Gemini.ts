// Answers from Gemini, Google's paid models, used only while a Gemini model
// is chosen under Models. Each request then sends Google what the local
// model would have been given: the rules, how the user speaks, their pinned
// notes, the recent chat, the question, anything read from a screenshot (or
// the picture itself) and the passages found in the notes. The sum check's
// program is still written on this Mac (see OllamaClient.check).
//
// Plain HTTPS to Google's Interactions API, streamed: no library is needed.
// The key is the user's own, kept in the Mac's Keychain. It is read when
// the Models panel asks whether one is saved, or a question first needs it,
// held in memory, sent only in the header of a request to GEMINI_URL, and
// never written to a file, a log or a message.
import { execFile } from "node:child_process"

import {
  GEMINI_FIRST_WORDS_MS,
  GEMINI_HELPER_LABELS,
  GEMINI_IDLE_MS,
  GEMINI_KEY_SERVICE,
  GEMINI_MODELS,
  GEMINI_URL,
  MODEL_PICKS,
  THINK_HARDER,
  type GeminiModel,
  type QuestionKind,
  type ThinkingLevel
} from "./config"
import { thinkingKind } from "./questions"

export interface GeminiMessage {
  role: "system" | "user" | "assistant"
  content: string
  images?: string[] // base64 PNG, as the local model takes them
}

// What one request used, as Google counts it.
export interface GeminiUsage {
  model: string
  input: number
  cached: number
  output: number
  thought: number
  status: string | null // "completed", "incomplete" (cut at the limit), or null if dropped
}

// Gemini could not answer. The message says why, in words for the user.
export class GeminiError extends Error {}

// A code or status from Google, shown only if it looks like one: free text
// could repeat what was sent.
const label = (value: unknown): string =>
  (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) && /^[\w.-]{1,40}$/.test(String(value))
    ? String(value)
    : "unknown"

export const isGemini = (model: string): boolean => Object.prototype.hasOwnProperty.call(GEMINI_MODELS, model)

// Apple's own tool reads the key, so no part of the key passes through any
// file of the app's. Null if none is saved; throws if the Keychain could not
// be read (locked, or too slow), so that is not taken for "no key".
export function keyFromKeychain(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", GEMINI_KEY_SERVICE, "-w"],
      { timeout: 5000 },
      (error, stdout) => {
        // 44 is the tool's "item not found".
        if (error) (error as { code?: unknown }).code === 44 ? resolve(null) : reject(error)
        else resolve(stdout.trim() || null)
      }
    )
  })
}

export interface GeminiOptions {
  readKey?: () => Promise<string | null>
  baseURL?: string // for the tests only: the app never passes it
  onUsage?: (usage: GeminiUsage) => void
  models?: Record<string, GeminiModel> // settings to try in a test
  firstWordsMs?: number
  idleMs?: number
}

type Part = { type: "text"; text: string } | { type: "image"; data: string; mime_type: "image/png" }
type Step = { type: "user_input" | "model_output"; content: Part[] }

// A turn as the Interactions API takes it: a step of the user's, or one of
// the model's. (Checked against the service on 6 Dec 2026: a list of turns
// with roles is refused.)
const step = ({ role, content, images }: GeminiMessage): Step => {
  // An empty turn is not worth the risk of a refusal.
  const text = content.trim() ? content : "(nothing)"
  if (role === "assistant") return { type: "model_output", content: [{ type: "text", text }] }
  return {
    type: "user_input",
    content: [...(images ?? []).map((data): Part => ({ type: "image", data, mime_type: "image/png" })), { type: "text", text }]
  }
}

export class Gemini {
  private key: string | null = null
  // The last look found no key. Questions then go to the model on this Mac
  // without asking the Keychain each time; only the next look (hasKey)
  // finds a key saved since.
  private none = false

  constructor(private readonly options: GeminiOptions = {}) {}

  private readKey(): Promise<string | null> {
    return (this.options.readKey ?? keyFromKeychain)()
  }

  // Read afresh each time (the Models panel asks whenever it opens, and on
  // every reset), so a key removed from the Keychain or replaced there is
  // dropped or taken up without quitting the app; the next question then
  // finds it in memory.
  // A read that failed changes nothing: the key in memory, if any, stays.
  async hasKey(): Promise<boolean> {
    try {
      this.key = await this.readKey()
      this.none = this.key === null
    } catch {
      // Keep what was known.
    }
    return this.key !== null
  }

  private async theKey(): Promise<string> {
    if (!this.key && !this.none) {
      try {
        this.key = await this.readKey()
      } catch {
        throw new GeminiError("The Keychain could not be read")
      }
      this.none = this.key === null
    }
    if (!this.key) throw new GeminiError("No Gemini key is saved (the README says how)")
    return this.key
  }

  private settings(model: string): GeminiModel {
    // A model the user may pick for one question (the model buttons).
    const pick = MODEL_PICKS.find((p) => p.model === model && p.thinking !== undefined)
    const found =
      this.options.models?.[model] ??
      GEMINI_MODELS[model] ??
      (model === THINK_HARDER.model ? { label: THINK_HARDER.label, thinking: THINK_HARDER.thinking } : undefined) ??
      (pick?.thinking ? { label: pick.label, thinking: pick.thinking } : undefined)
    if (!found) throw new GeminiError(`"${model}" is not a Gemini model the app knows`)
    return found
  }

  // A model's name for a notice.
  label(model: string): string {
    return this.options.models?.[model]?.label ?? GEMINI_MODELS[model]?.label ?? GEMINI_HELPER_LABELS[model] ?? model
  }

  // The thinking level for a question asked in the chat: the model's level
  // for that kind of question (byQuestion), or its usual one.
  thinkingFor(model: string, question: string, kind: QuestionKind = thinkingKind(question)): ThinkingLevel {
    const spec = this.settings(model)
    return spec.byQuestion?.[kind] ?? spec.thinking
  }

  // The model actually asked for a question asked in the chat: another one
  // set for that kind of question (modelByQuestion), or the chosen one.
  modelFor(model: string, question: string, kind: QuestionKind = thinkingKind(question)): string {
    return this.settings(model).modelByQuestion?.[kind] ?? model
  }

  // How long the model set for this kind of question may take to put up its
  // first words (firstWordsByQuestion), if it has a limit of its own.
  firstWordsFor(model: string, question: string, kind: QuestionKind = thinkingKind(question)): number | undefined {
    return this.settings(model).firstWordsByQuestion?.[kind]
  }

  // The request for a conversation laid out as the local model takes it:
  // the system prompt first, then the turns. Nothing is stored at Google
  // (store: false). No temperature: Google advises leaving Gemini 3 models
  // at their default, and the trial was measured without one.
  request(model: string, messages: GeminiMessage[], maxTokens: number, thinking?: ThinkingLevel, askAs?: string): Record<string, unknown> {
    const spec = this.settings(model)
    const system = messages[0]?.role === "system" ? messages[0].content : ""
    return {
      model: askAs ?? model,
      ...(system ? { system_instruction: system } : {}),
      input: messages.filter((m) => m.role !== "system").map(step),
      generation_config: { thinking_level: thinking ?? spec.thinking, thinking_summaries: "none", max_output_tokens: maxTokens },
      store: false,
      stream: true
    }
  }

  // Sends the conversation and returns the reply, calling onChunk with each
  // piece of its words as it arrives and onCutShort if it ran out of room.
  // Throws GeminiError when Gemini cannot answer, "Cancelled." when stopped.
  async stream(
    model: string,
    messages: GeminiMessage[],
    signal: AbortSignal,
    onChunk: (piece: string) => void,
    onCutShort: () => void,
    maxTokens: number,
    thinking?: ThinkingLevel,
    askAs?: string,
    firstWordsMs?: number // "Think harder" waits longer for first words
  ): Promise<string> {
    const key = await this.theKey()
    const body = JSON.stringify(this.request(model, messages, maxTokens, thinking, askAs))
    const quiet = new AbortController()
    const within = (ms: number) => setTimeout(() => quiet.abort(), ms)
    // Until the first words, the clock is the first-words one; after them,
    // the gap allowed between parts.
    let timer = within(firstWordsMs ?? this.options.firstWordsMs ?? GEMINI_FIRST_WORDS_MS)
    const usage: GeminiUsage = { model: askAs ?? model, input: 0, cached: 0, output: 0, thought: 0, status: null }
    let reply = ""
    let lastText: number | null = null
    let begun = false
    const kinds = new Map<number, string>()
    const say = (index: number, raw: unknown) => {
      if (typeof raw !== "string") return
      // Space before the first word is not a word: until there is one, the
      // first-words clock runs and nothing is passed on.
      const text = reply ? raw : raw.trimStart()
      if (!text) return
      // Two separate parts of the answer are kept apart, as Google sends them.
      const piece = reply && lastText !== index ? `\n\n${text}` : text
      lastText = index
      reply += piece
      if (!begun) {
        begun = true
        clearTimeout(timer)
        timer = within(this.options.idleMs ?? GEMINI_IDLE_MS)
      }
      onChunk(piece)
    }
    let failed: string | null = null
    try {
      const response = await fetch(`${this.options.baseURL ?? GEMINI_URL}/v1beta/interactions`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.any([signal, quiet.signal])
      })
      if (!response.ok) throw this.refused(response.status, await response.text().catch(() => ""))
      if (!response.body) throw new GeminiError("Gemini sent no reply")
      const decoder = new TextDecoder()
      let buffer = ""
      const take = (data: string) => {
        let event: {
          event_type?: string
          index?: number
          step?: { type?: string; content?: { type?: string; text?: string }[] }
          delta?: { type?: string; text?: string }
          interaction?: { status?: string; usage?: Record<string, number> }
          error?: { code?: string; message?: string }
        }
        try {
          event = JSON.parse(data)
        } catch {
          return
        }
        const index = event.index ?? -1
        if (begun) {
          clearTimeout(timer)
          timer = within(this.options.idleMs ?? GEMINI_IDLE_MS)
        }
        if (event.event_type === "step.start") {
          kinds.set(index, event.step?.type ?? "")
          if (event.step?.type === "model_output") for (const part of event.step.content ?? []) if (part.type === "text") say(index, part.text)
        } else if (event.event_type === "step.delta") {
          // Only the answer's own words: never a summary of its thinking.
          if (event.delta?.type === "text" && (kinds.get(index) ?? "model_output") === "model_output") say(index, event.delta.text)
        } else if (event.event_type === "interaction.completed") {
          const u = event.interaction?.usage ?? {}
          usage.status = event.interaction?.status ?? null
          usage.input = u.total_input_tokens ?? 0
          usage.cached = u.total_cached_tokens ?? 0
          usage.output = u.total_output_tokens ?? 0
          usage.thought = u.total_thought_tokens ?? 0
        } else if (event.event_type === "error") {
          failed = `Gemini stopped with an error (${label(event.error?.code)})`
        }
      }
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ""
        for (const line of lines) if (line.startsWith("data:")) take(line.slice(5).trim())
      }
      if (buffer.startsWith("data:")) take(buffer.slice(5).trim())
      // A stopped stream can simply end, without an error.
      if (signal.aborted) throw new Error("Cancelled.")
      if (quiet.signal.aborted) throw new GeminiError("Gemini took too long to reply")
      if (failed) throw new GeminiError(failed)
      if (usage.status === null) throw new GeminiError("Gemini's reply stopped before the end")
    } catch (error) {
      if (signal.aborted) throw new Error("Cancelled.")
      if (quiet.signal.aborted) throw new GeminiError(begun ? "Gemini stopped sending" : "Gemini took too long to reply")
      if (error instanceof GeminiError) throw error
      throw new GeminiError("Gemini could not be reached")
    } finally {
      clearTimeout(timer)
      if (usage.input > 0) this.options.onUsage?.(usage)
    }
    if (usage.status !== "completed" && usage.status !== "incomplete") {
      throw new GeminiError(`Gemini ended the reply as ${label(usage.status)}`)
    }
    // Finished without a word of answer (an answer withheld, say): not an
    // answer to show, so the caller can have the model on this Mac give one.
    if (!reply) throw new GeminiError("Gemini sent no answer")
    if (usage.status === "incomplete") onCutShort()
    return reply
  }

  // Google keeps what it has recently read by itself, so there is nothing
  // to send ahead of a question (and each request would be charged).
  async warm(): Promise<void> {}

  // Words for the user from a refused request. Google's own message is
  // left out: it can repeat what was sent.
  private refused(status: number, detail: string): GeminiError {
    if (status === 400 && /api key|API_KEY/i.test(detail)) {
      this.key = null // read the key again next time, in case it was replaced
      return new GeminiError("Google did not accept the saved Gemini key")
    }
    if (status === 401 || status === 403) {
      this.key = null
      return new GeminiError("Google did not accept the saved Gemini key")
    }
    if (status === 429) {
      return /quota|billing|spend/i.test(detail)
        ? new GeminiError("The spending limit or quota at Google has been reached")
        : new GeminiError("Google's limit on requests was reached")
    }
    return new GeminiError(`Google returned an error (${status})`)
  }
}
