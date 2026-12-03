import { spawn } from "node:child_process"

import {
  ANSWER_MAX_TOKENS,
  CONTEXT_TOKENS,
  HISTORY_KEEP_EXCHANGES,
  HISTORY_MAX_EXCHANGES,
  LINK,
  NOTES_PROMPT,
  OLLAMA_URL,
  OPENING,
  SYSTEM_PROMPT,
  VOICE_INTRO
} from "./config"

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
// conversation is cut back (see trim). It is never sent.
type StoredMessage = ChatMessage & { plain?: string }

type WireMessage = ChatMessage | { role: "system"; content: string }

// The part of the user's notes that goes with every request: how they
// speak, and their pinned files. `any` is true when questions are to be
// answered under the rules for notes: something is indexed, pinned or
// not, or a notes folder is in use (see fixed() in main.ts).
export interface FixedNotes {
  voice?: string
  pinned?: string
  any: boolean
}

// Talks to Ollama on this machine and nothing else. Holds the conversation
// so each question is answered with the earlier ones in view.
//
// Speed rests on one rule: every request starts with the same text (the
// rules, the fixed notes and the opening exchange), so the model reads
// that text once, at start-up, and each question costs only its own
// words. A request that started differently would make the model read the
// notes again, for that request and for the one after it. See OPENING in
// config.ts.
export class OllamaClient {
  private history: StoredMessage[] = []
  private controller: AbortController | null = null
  private fixed: FixedNotes = { any: false }

  constructor(private model: string) {}

  getModel(): string {
    return this.model
  }

  setModel(name: string): void {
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
          body: JSON.stringify({ model: this.model }),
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
  }

  cancel(): void {
    this.controller?.abort()
    this.controller = null
    this.dropSettle()
  }

  // After an answer, the model is asked to read that answer back, in the
  // quiet that follows it, so that the next question does not wait for
  // it (see LINK in config.ts). The request carries the conversation up
  // to the linking user turn and asks for a single token, which is
  // thrown away. It is dropped the moment anything else needs the model.
  private settling: AbortController | null = null

  private settle(system: string): void {
    this.dropSettle()
    const controller = new AbortController()
    this.settling = controller
    const messages = [...this.opened(system, this.history), { role: "user", content: LINK.user }]
    void (async () => {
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
  private system(): string {
    if (!this.fixed.any) return SYSTEM_PROMPT
    return [
      NOTES_PROMPT.replace("{today}", this.today),
      this.fixed.voice ? `${VOICE_INTRO}\n\n${this.fixed.voice}` : "",
      this.fixed.pinned ?? ""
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
    await this.warmSystem(this.system())
  }

  // The same, for any fixed system prompt (practice mode has its own). The
  // request stops at the end of the opening user turn, which leaves Ollama
  // a point to resume from that every later request shares.
  async warmSystem(system: string): Promise<void> {
    if (this.controller) return
    this.dropSettle()
    try {
      const extra = await this.extraOptions()
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(120000),
        body: JSON.stringify({
          model: this.model,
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
  // does, and "unknown" when Ollama cannot be reached.
  async stayLoaded(): Promise<"loaded" | "absent" | "unknown"> {
    if (this.controller) return "loaded"
    try {
      const response = await fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(3000) })
      if (!response.ok) return "unknown"
      const data = (await response.json()) as { models?: { name?: string; model?: string }[] }
      const held = (data.models ?? []).some((m) => m.name === this.model || m.model === this.model)
      if (!held) return "absent"
      // A request with no messages only resets Ollama's clock for the
      // model. The context size must match every other request, or Ollama
      // would start the model again and lose what it has read.
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ model: this.model, messages: [], keep_alive: KEEP_ALIVE, options: { num_ctx: CONTEXT_TOKENS } })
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
          JSON.stringify({ model: this.model, messages: [], keep_alive: 0 }),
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
    try {
      await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(1500),
        body: JSON.stringify({ model: this.model, messages: [], keep_alive: 0 })
      })
    } catch {
      // Ollama lets go by itself after KEEP_ALIVE anyway.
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
  async send(
    text: string,
    image: string | undefined,
    onChunk: (piece: string) => void,
    extras: { passages?: string; context?: string } = {}
  ): Promise<string> {
    if (this.controller) {
      throw new Error("Still answering the last question.")
    }
    this.dropSettle()

    // At most one screenshot is ever sent as a picture, which keeps memory
    // use flat on a small machine. The newest one stays in view for
    // follow-up questions ("and what happened after 2022?") until another
    // picture takes its place or the conversation is cut back.
    if (image) for (const message of this.history) delete message.images

    const before = [extras.context, extras.passages].filter(Boolean).join("\n\n")
    const turn: StoredMessage = { role: "user", content: before ? `${before}\n\nQuestion: ${text}` : text }
    if (before || image) turn.plain = text
    if (image) turn.images = [image]
    const system = this.system()
    this.trim(system.length + turn.content.length + (image ? IMAGE_CHARS : 0))
    this.history.push(turn)

    this.controller = new AbortController()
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
        ANSWER_MAX_TOKENS
      )
      this.history.push({ role: "assistant", content: reply })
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
    }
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
    const room = (CONTEXT_TOKENS - ANSWER_TOKENS) * CHARS_PER_TOKEN - incoming
    if (this.history.length >= HISTORY_MAX_EXCHANGES * 2 || size(this.history) > room) {
      this.history = this.history
        .slice(-HISTORY_KEEP_EXCHANGES * 2)
        .map((m): StoredMessage => ({ role: m.role, content: m.plain ?? m.content }))
      if (size(this.history) > room) this.history = []
    }
  }

  // A one-off request with its own system prompt, used by practice mode.
  // It is not added to the conversation and does not see it.
  async once(
    system: string,
    user: string,
    temperature: number,
    onChunk: (piece: string) => void = () => {}
  ): Promise<string> {
    if (this.controller) throw new Error("Still answering the last question.")
    this.dropSettle()
    this.controller = new AbortController()
    try {
      return await this.stream(
        this.opened(system, [{ role: "user", content: user }]),
        temperature,
        this.controller.signal,
        onChunk
      )
    } finally {
      this.controller = null
    }
  }

  // Sends the messages and returns the reply, calling onChunk with each
  // piece as it arrives, and onCutShort if the model ran out of room, or
  // reached `maxTokens`, before it had finished.
  private async stream(
    messages: WireMessage[],
    temperature: number,
    signal: AbortSignal,
    onChunk: (piece: string) => void,
    onCutShort: () => void = () => {},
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
          model: this.model,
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
      throw new Error(
        `The model "${this.model}" is not installed. Run \`ollama pull ${this.model}\` in a terminal, or pick another model under Models.`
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
