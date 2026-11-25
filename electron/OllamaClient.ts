import { OLLAMA_URL, SYSTEM_PROMPT } from "./config"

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

  // Sends one user turn (text, optionally with a screenshot) and calls
  // onChunk with each piece of the reply as the model writes it.
  async send(
    text: string,
    image: string | undefined,
    onChunk: (piece: string) => void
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
      let response: Response
      try {
        response = await fetch(`${OLLAMA_URL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: this.controller.signal,
          body: JSON.stringify({
            model: this.model,
            stream: true,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              ...this.history
            ]
          })
        })
      } catch (error) {
        if (this.controller.signal.aborted) throw new Error("Cancelled.")
        throw new Error(
          "Ollama is not running. Open the Ollama app, or run `ollama serve` in a terminal, then try again."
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
