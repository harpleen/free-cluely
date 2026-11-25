import { NOTES_PROMPT, OLLAMA_URL, SYSTEM_PROMPT, TRANSCRIBE_PROMPT, VOICE_INTRO } from "./config"

// How long Ollama keeps the model in memory after a request. Its default
// is five minutes; a practice session has longer pauses than that, and a
// reload costs the model everything it had read.
const KEEP_ALIVE = "30m"

interface ChatMessage {
  role: "user" | "assistant"
  content: string
  images?: string[] // base64, no data: prefix
}

// Talks to Ollama on this machine and nothing else. Holds the conversation
// so each question is answered with the earlier ones in view.
export class OllamaClient {
  private history: ChatMessage[] = []
  private controller: AbortController | null = null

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
        const data = (await response.json()) as { capabilities?: string[] }
        this.thinking = (data.capabilities ?? []).includes("thinking")
      } catch {
        return {} // Ollama unreachable: the request itself will report it.
      }
    }
    return this.thinking ? { think: false } : {}
  }

  isBusy(): boolean {
    return this.controller !== null
  }

  reset(): void {
    this.cancel()
    this.history = []
  }

  cancel(): void {
    this.controller?.abort()
    this.controller = null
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

  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${OLLAMA_URL}/api/tags`, {
        signal: AbortSignal.timeout(3000)
      })
      if (!response.ok) return []
      const data = (await response.json()) as { models?: { name: string }[] }
      return (data.models ?? []).map((m) => m.name).sort()
    } catch {
      return []
    }
  }

  // The fixed start of every prompt about the user: rules, then how the
  // user speaks, then their pinned notes. It is the same for every
  // question, so the model can reuse its reading of it.
  private systemFor(notes: { voice?: string; pinned?: string; passages?: string }): string {
    if (!notes.pinned && !notes.passages) return SYSTEM_PROMPT
    return [NOTES_PROMPT, notes.voice ? `${VOICE_INTRO}\n\n${notes.voice}` : "", notes.pinned ?? ""]
      .filter(Boolean)
      .join("\n\n")
  }

  // Has the model read the fixed start of the prompt before the first
  // question arrives. Reading it takes around 20 seconds on an 8 GB M1;
  // done here, at start-up, that wait is not added to an answer. It also
  // leaves the model with a saved point inside the fixed text to resume
  // from, whatever passages the next question brings.
  async warm(notes: { voice?: string; pinned?: string }): Promise<void> {
    if (!notes.pinned) return
    await this.warmSystem(this.systemFor(notes))
  }

  // The same, for any fixed system prompt (practice mode has its own).
  async warmSystem(system: string): Promise<void> {
    if (this.controller) return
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
          options: { num_ctx: 8192, temperature: 0.2, num_predict: 1 },
          messages: [
            { role: "system", content: system },
            { role: "user", content: "Ready?" }
          ]
        })
      })
    } catch {
      // Warming is an optimisation. If Ollama is down, the first real
      // question reports it.
    }
  }

  // Reads the question out of a screenshot. A one-off request: it is not
  // added to the conversation.
  async transcribe(image: string): Promise<string> {
    if (this.controller) throw new Error("Still answering the last question.")
    this.controller = new AbortController()
    try {
      const extra = await this.extraOptions()
      const response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: this.controller.signal,
        body: JSON.stringify({
          model: this.model,
          ...extra,
          stream: false,
          keep_alive: KEEP_ALIVE,
          // Same context size as send(): a different one would make Ollama
          // reload the model between reading a screenshot and answering.
          options: { num_ctx: 8192, temperature: 0 },
          messages: [{ role: "user", content: TRANSCRIBE_PROMPT, images: [image] }]
        })
      })
      if (response.status === 404) {
        throw new Error(`The model "${this.model}" is not installed. Run \`ollama pull ${this.model}\` in a terminal.`)
      }
      if (!response.ok) throw new Error(`Ollama returned an error (${response.status}).`)
      const data = (await response.json()) as { message?: { content?: string } }
      return (data.message?.content ?? "").trim()
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error("Ollama is not running. Run `brew services start ollama` in a terminal, then try again.")
      }
      throw error
    } finally {
      this.controller = null
    }
  }

  // Sends one user turn and calls onChunk with each piece of the reply as
  // the model writes it. Notes from the user's own files come in two parts:
  // - `pinned` (for example a CV) is added to the system prompt. It is the
  //   same for every question, so Ollama can reuse its work on it.
  // - `passages` (the search results for this question) go with this turn
  //   only and are not kept in the conversation, so the context does not
  //   fill up with old passages.
  async send(
    text: string,
    image: string | undefined,
    onChunk: (piece: string) => void,
    notes: { voice?: string; pinned?: string; passages?: string } = {}
  ): Promise<string> {
    if (this.controller) {
      throw new Error("Still answering the last question.")
    }

    // Only the newest screenshot is sent as an image; older ones stay in the
    // conversation as text. This keeps memory use flat on a small machine.
    for (const message of this.history) delete message.images

    const turn: ChatMessage = { role: "user", content: text }
    if (image) turn.images = [image]
    this.history.push(turn)

    this.controller = new AbortController()
    try {
      // A low temperature keeps the model close to the notes.
      const reply = await this.stream(
        [
          { role: "system", content: this.systemFor(notes) },
          ...this.history.slice(0, -1),
          notes.passages ? { ...turn, content: `${notes.passages}\n\nQuestion: ${text}` } : turn
        ],
        0.2,
        this.controller.signal,
        onChunk
      )
      this.history.push({ role: "assistant", content: reply })
      return reply
    } catch (error) {
      // Leave the conversation as it was before this turn.
      if (this.history[this.history.length - 1] === turn) this.history.pop()
      throw error
    } finally {
      this.controller = null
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
    this.controller = new AbortController()
    try {
      return await this.stream(
        [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        temperature,
        this.controller.signal,
        onChunk
      )
    } finally {
      this.controller = null
    }
  }

  // Sends the messages and returns the reply, calling onChunk with each
  // piece as it arrives.
  private async stream(
    messages: (ChatMessage | { role: "system"; content: string })[],
    temperature: number,
    signal: AbortSignal,
    onChunk: (piece: string) => void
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
          options: { num_ctx: 8192, temperature },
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
          }
          if (part.error) throw new Error(part.error)
          const piece = part.message?.content ?? ""
          if (piece) {
            reply += piece
            onChunk(piece)
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw new Error("Cancelled.")
      throw error
    }
    return reply
  }
}
