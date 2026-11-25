import { NOTES_PROMPT, OLLAMA_URL, SYSTEM_PROMPT, TRANSCRIBE_PROMPT } from "./config"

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
    notes: { pinned?: string; passages?: string } = {}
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
    let reply = ""
    try {
      const extra = await this.extraOptions()
      let response: Response
      try {
        response = await fetch(`${OLLAMA_URL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: this.controller.signal,
          body: JSON.stringify({
            model: this.model,
            ...extra,
            stream: true,
            // A low temperature keeps the model close to the notes.
            options: { num_ctx: 8192, temperature: 0.2 },
            messages: [
              {
                role: "system",
                content:
                  notes.pinned || notes.passages
                    ? `${NOTES_PROMPT}${notes.pinned ? "\n\n" + notes.pinned : ""}`
                    : SYSTEM_PROMPT
              },
              ...this.history.slice(0, -1),
              notes.passages ? { ...turn, content: `${notes.passages}\n\nQuestion: ${text}` } : turn
            ]
          })
        })
      } catch (error) {
        if (this.controller.signal.aborted) throw new Error("Cancelled.")
        throw new Error(
          "Ollama is not running. Run `brew services start ollama` in a terminal, then try again."
        )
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
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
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
}
