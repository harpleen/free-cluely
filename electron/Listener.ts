import { spawn, type ChildProcess } from "node:child_process"

import { LISTEN_FORGET_MS, LISTEN_PAUSE_MS } from "./config"
import { Hearing } from "./Hearing"
import { helperPath } from "./Helper"

// Listening to a call: starts the native helper, which captures the sound
// this Mac is playing (the other person's voice) and turns it into text on
// the Mac, and hands the questions it hears to the app.
//
// Only the Mac's own sound output is captured, never a microphone, so the
// user's own voice is not heard. Nothing is recorded: no audio or text is
// written to disk, and no audio leaves the Mac; the words of a question go
// to the chosen model, which is Google's while Gemini is chosen. While
// listening, the last 120 words heard are held in memory, and dropped when
// listening stops; a question passed on stays in the chat until it is reset.

export interface ListenState {
  on: boolean // hearing the Mac's sound now
  starting: boolean // asked to start, not yet hearing
  auto: boolean // answer a question as soon as it has been asked
  heard: string // the last words heard, for the strip under the bar
  error: string | null
}

// What the helper prints, one JSON object per line.
type HelperEvent =
  | { type: "ready" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  // The speaker has stopped. Normally the final text for what they said
  // is out; now and then it follows, with another "pause" after it.
  | { type: "pause" }
  | { type: "error"; code?: string; message: string }

// The helper's exit code when it could not carry on by itself (the
// capture could not be rebuilt in place after the Mac's sound moved to
// another output, or the speech recogniser stopped): it has to be started
// again.
const EXIT_RESTART = 75

// Its exit code when macOS has not allowed it to hear the Mac's sound.
const EXIT_NO_PERMISSION = 77

// The first time Listen is pressed, macOS puts its question on screen and
// the helper waits inside macOS for the answer: click Allow and listening
// starts, with nothing more to press.
//
// A refusal is never tried again by the app itself, and listening is
// never started when nobody has asked for it. Measured the hard way on
// macOS 26.6: while that question waits unanswered (the screen locked,
// nobody there), a second request from the app leaves the Mac's audio
// service unable to serve any program until the question is answered. So
// the helper is started again by itself only once it has been hearing.
const NO_PERMISSION =
  "macOS has not allowed this app to hear the Mac's sound. Open System Settings > Privacy & Security > Screen & System Audio Recording, switch on Free Cluely under System Audio Recording Only (when run from source: the program you started it from), then press Listen again. If it still says this, quit and reopen the app."

// Said when Listen was switched off before the helper had begun to hear,
// and is pressed again: that too would be a second request. Pressing once
// more goes ahead.
const MAYBE_ASKING =
  "macOS may still be asking whether Free Cluely may record this computer's audio. Answer that first, then press Listen again."

export interface ListenerOptions {
  // The program to run instead of the native helper, and extra arguments
  // for it. Only the tests set these.
  helper?: string
  helperArguments?: string[]
}

export class Listener {
  private child: ChildProcess | null = null
  private readonly hearing: Hearing
  private state: ListenState
  private restarts: number[] = [] // when the helper was last started again by itself
  private allowed = false // a helper has begun to hear since the app was opened: macOS has said yes
  private cutShort = false // one was switched off before it had begun to hear

  constructor(
    private readonly handlers: {
      onQuestion: (question: string) => void
      onState: (state: ListenState) => void
    },
    auto: boolean,
    private readonly options: ListenerOptions = {}
  ) {
    this.state = { on: false, starting: false, auto, heard: "", error: null }
    this.hearing = new Hearing({
      pauseMs: LISTEN_PAUSE_MS,
      forgetMs: LISTEN_FORGET_MS,
      onQuestion: (question) => {
        // With Auto off the question is left for the "answer now" shortcut.
        if (!this.state.auto) return false
        this.handlers.onQuestion(question)
        return true
      },
      onText: (heard) => this.set({ heard })
    })
  }

  private helper(): string | null {
    return this.options.helper ?? helperPath()
  }

  getState(): ListenState {
    return this.state
  }

  setAuto(auto: boolean): void {
    this.set({ auto })
  }

  // What was last said, for the "answer now" shortcut. `alreadyAsked`
  // means it is the question already being answered.
  recent(): { text: string; alreadyAsked: boolean } {
    return this.hearing.recent()
  }

  // Forgets what has been heard so far and carries on listening: after
  // Reset the next question starts from nothing. Kept, the last words
  // before Reset (a second voice starting an answer) were taken as the
  // lead-up of the next question ("There are 8 of them. What is 12% of
  // 350?", 6 Dec 2026).
  forget(): void {
    this.hearing.reset()
  }

  start(): void {
    if (this.child) return
    const helper = this.helper()
    if (!helper) {
      this.set({ error: "The listening helper is missing. Run `npm run build:native`, then start the app again." })
      return
    }
    this.cutShort = false
    this.set({ on: false, starting: true, error: null, heard: "" })

    // The helper's standard input is a pipe that is never written to and
    // never closed. It is the helper's lifeline: the helper stops when
    // the pipe closes, which happens by itself if this app goes away,
    // however it goes. ("ignore" here would hand the helper an input that
    // has already ended, and it would stop the moment it started.)
    const child = spawn(helper, ["listen", ...(this.options.helperArguments ?? [])], { stdio: ["pipe", "pipe", "pipe"] })
    child.stdin.on("error", () => {}) // the helper leaving first is not an error
    this.child = child
    let buffer = ""
    let complaints = ""

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      // Lines still arriving from a helper that has been stopped or
      // replaced are not for this session.
      if (this.child !== child) return
      buffer += chunk
      let newline: number
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        try {
          this.handle(JSON.parse(line) as HelperEvent)
        } catch {
          // Not a line of ours: ignore it.
        }
      }
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      complaints = (complaints + chunk).slice(-600)
    })
    child.on("error", (error) => {
      if (this.child !== child) return
      this.child = null
      this.hearing.reset()
      this.set({ on: false, starting: false, error: `Listening could not start: ${error.message}` })
    })
    // "close" comes after the helper has ended and everything it printed
    // has been read, so its last message (the reason it stopped) is in.
    child.on("close", (code) => {
      if (this.child !== child) return // stopped on purpose
      this.child = null
      this.hearing.reset()
      // Only a helper that had been hearing is started again (see
      // NO_PERMISSION): one that never got that far may have left macOS's
      // question on screen.
      if (code === EXIT_RESTART && this.state.on && this.mayRestart()) {
        this.start()
        return
      }
      if (code === EXIT_NO_PERMISSION) {
        this.set({ on: false, starting: false, error: NO_PERMISSION })
        return
      }
      this.set({
        on: false,
        starting: false,
        error: this.state.error ?? `Listening stopped by itself (code ${code}). ${complaints.trim().split("\n").pop() ?? ""}`.trim()
      })
    })
  }

  stop(): void {
    const child = this.child
    this.child = null
    child?.kill()
    if (child && !this.allowed) this.cutShort = true
    this.hearing.reset()
    this.set({ on: false, starting: false, heard: "", error: null })
  }

  toggle(): void {
    if (this.child) {
      this.stop()
    } else if (this.cutShort) {
      this.cutShort = false
      this.set({ error: MAYBE_ASKING })
    } else {
      this.start()
    }
  }

  // A helper that keeps asking to be started again is not going to get
  // better: allow three restarts in a minute, then stop and say so.
  private mayRestart(): boolean {
    const now = Date.now()
    this.restarts = this.restarts.filter((at) => now - at < 60000)
    if (this.restarts.length >= 3) return false
    this.restarts.push(now)
    return true
  }

  private handle(event: HelperEvent): void {
    if (event.type === "ready") {
      this.allowed = true
      this.set({ on: true, starting: false, error: null })
    } else if (event.type === "partial" && typeof event.text === "string") {
      this.heardSomething()
      this.hearing.partial(event.text)
    } else if (event.type === "final" && typeof event.text === "string") {
      this.heardSomething()
      this.hearing.final(event.text)
    } else if (event.type === "pause") {
      this.hearing.stopped()
    } else if (event.type === "error" && event.code !== "permission") {
      // A refusal by macOS has a message of its own, shown when the helper
      // has gone (see EXIT_NO_PERMISSION).
      this.set({ error: String(event.message || "Listening failed.") })
    }
  }

  // Should the helper report a fault and then carry on all the same,
  // words arriving again show that it has: take the message down, so the
  // strip goes back to showing what is heard. (The faults it reports
  // today all end it; this is for any that do not.)
  private heardSomething(): void {
    if (this.state.error && this.state.on) this.set({ error: null })
  }

  private set(change: Partial<ListenState>): void {
    this.state = { ...this.state, ...change }
    this.handlers.onState(this.state)
  }
}
