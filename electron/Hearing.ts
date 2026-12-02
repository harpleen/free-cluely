import { closingQuestion, lastQuestionIn, seemsUnfinished, sentences } from "./questions"

// Turns the stream of words heard on a call into questions to answer.
//
// The speech-to-text sends two kinds of text: "partial" text for what is
// being said right now, which it keeps revising, and "final" text once it
// has settled on a stretch of speech. It also says when the speaker has
// stopped, normally just after the final text for what they said, now and
// then just before it (and then says so again after it). This class keeps
// the text together as the current utterance and, at each stop, decides
// whether what the speaker ended on was a question that should be
// answered.
//
// It knows nothing about audio or about the model, and takes its clock
// and timers from outside, so it can be tested without either.

export interface HearingOptions {
  // The speech-to-text says when the speaker has stopped (see stopped()).
  // This is the fallback for when it does not: how long the words must
  // stop changing before the speaker is taken to have paused. It has to
  // be longer than the gap between two bursts of partial text, about a
  // second, or it would fire in the middle of a sentence.
  pauseMs: number
  // After this much silence the utterance is closed: the next speech
  // starts a fresh one, so an old lead-up is not attached to a new
  // question. The words stay on show until then.
  forgetMs: number
  // Called with the question when the speaker stops on one. Returning
  // false means it was not taken up (answering by itself is switched
  // off): the question then stays available to "answer now".
  onQuestion: (question: string) => boolean | void
  // Called whenever the words on show change: the tail of what was heard.
  onText: (text: string) => void
}

export interface Timers {
  set: (run: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
  now: () => number
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
  now: () => Date.now()
}

// How much of the utterance is kept and shown. An interviewer's question
// with its lead-up fits in this; anything earlier has been dealt with.
const KEEP_WORDS = 120
const SHOW_WORDS = 40

// A speaker who stops on "Tell me about a time" or "What would you do if"
// is probably drawing breath. Such a question is held this long for the
// rest; if nothing more is said, it is answered as it stands.
const UNFINISHED_WAIT_MS = 1500

// What the speaker says after a question has been passed on is read by
// how soon it comes. Within CONTINUE_MS they were still asking: the
// question is asked again in full, replacing the early one. After
// FRESH_MS they have moved on: it is a new utterance, and the question
// already answered is not sent along with the next one.
const CONTINUE_MS = 2500
const FRESH_MS = 4000

// For this long, the same question with a word or two changed is the
// speech-to-text revising itself, not the interviewer asking again.
const REVISION_MS = 6000

const tail = (text: string, count: number) => text.trim().split(/\s+/).filter(Boolean).slice(-count).join(" ")

// One line of text as the speech-to-text sent it, tidied: single spaces,
// and without the stray punctuation it sometimes puts at the start of a
// stretch of speech that follows a pause (",... And why did you...").
const tidy = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,.;:!?…·\-–—\s]+/, "")

export class Hearing {
  private settled = "" // final text of the current utterance
  private moving = "" // partial text after it, still being revised
  private closed = false // a long silence has ended the utterance; the next words start afresh

  private asked = "" // the last question passed on and taken up, so it is not sent twice
  private askedAt = 0
  // The last question offered, whether or not it was taken up (with
  // answering-by-itself switched off it is not). What is said next is
  // read by how long after this it comes.
  private offered = ""
  private offeredAt = 0
  private resumedAt: number | null = null // when speech first came back after that question

  private held = "" // a question the speaker stopped in the middle of, waiting for the rest
  private fresh = false // words have arrived since the last stop was looked at
  private pause: unknown = null
  private forget: unknown = null
  private unfinished: unknown = null

  constructor(
    private readonly options: HearingOptions,
    private readonly timers: Timers = realTimers
  ) {}

  // The words being said now. Replaces the previous partial text.
  partial(text: string): void {
    const next = tidy(text)
    if (next === this.moving) return
    // The same words with their punctuation put in is the speech-to-text
    // tidying up, not the speaker saying more.
    if (!sameWords(next, this.moving)) this.beforeNewWords()
    this.moving = next
    this.changed()
  }

  // A stretch of speech the speech-to-text has settled on. It takes the
  // place of the partial text that led up to it.
  final(text: string): void {
    const next = tidy(text)
    if (!next) {
      this.moving = ""
      return
    }
    // Settled text for words already on show as partial text is not the
    // speaker saying more either, even when it arrives after their
    // question has been passed on.
    if (this.moving === "") this.beforeNewWords()
    this.moving = ""
    this.settled = tail(`${this.settled} ${next}`, KEEP_WORDS)
    this.changed()
  }

  // The speech-to-text has heard the speaker stop and has sent its text
  // for what they said. This is the moment to look for a question; there
  // is no need to wait and see whether the words change again. (Now and
  // then the final text follows a moment later, and this is called again
  // after it.)
  stopped(): void {
    this.timers.clear(this.pause)
    this.pause = null
    this.paused()
  }

  // Everything heard in the current utterance.
  current(): string {
    return `${this.settled} ${this.moving}`.trim()
  }

  // For the "answer now" shortcut: what was last said, question or not.
  // `text` is empty when nothing has been heard; `alreadyAsked` is true
  // when it is the question that was last passed on, so that the caller
  // need not answer it twice at once.
  recent(): { text: string; alreadyAsked: boolean } {
    const text = this.current()
    if (!text) return { text: "", alreadyAsked: false }
    // A question nobody took up (answering by itself is off) and a remark
    // made while the user thinks ("Take your time.") go together: the
    // question is still the thing to answer.
    const untaken = this.offered !== "" && this.asked === "" && !text.includes(this.offered)
    const wanted = closingQuestion(text) ?? (untaken ? `${this.offered} ${text}` : text)
    if (this.asked && wanted === this.asked) return { text: wanted, alreadyAsked: true }
    this.pass(wanted, false)
    return { text: wanted, alreadyAsked: false }
  }

  // Forgets everything, for when listening stops.
  reset(): void {
    for (const timer of [this.pause, this.forget, this.unfinished]) this.timers.clear(timer)
    this.pause = this.forget = this.unfinished = null
    this.settled = this.moving = this.asked = this.offered = this.held = ""
    this.closed = this.fresh = false
    this.resumedAt = null
    this.options.onText("")
  }

  // Called before new words are added. Decides whether they carry on the
  // current utterance or start a new one.
  private beforeNewWords(): void {
    const now = this.timers.now()
    const movedOn = this.offered !== "" && this.resumedAt === null && now - this.offeredAt >= FRESH_MS
    if (this.closed || movedOn) {
      this.settled = this.moving = this.held = ""
      this.closed = false
    }
    if (this.offered !== "" && this.resumedAt === null) this.resumedAt = now
    // More is being said: whatever was held for it is no longer waiting on
    // a timer but on the next stop.
    this.timers.clear(this.unfinished)
    this.unfinished = null
  }

  private changed(): void {
    this.fresh = true
    this.options.onText(tail(this.current(), SHOW_WORDS))
    this.timers.clear(this.pause)
    this.timers.clear(this.forget)
    this.pause = this.timers.set(() => {
      this.pause = null
      this.paused()
    }, this.options.pauseMs)
    this.forget = this.timers.set(() => this.forgotten(), this.options.forgetMs)
  }

  // The speaker has stopped. Work out what, if anything, to answer.
  private paused(): void {
    // A stop with no words since the last one (a cough, a laugh, a sound
    // the Mac made) leaves nothing to decide. Without this, the question
    // of a minute ago, still on show, would be found and answered again.
    if (!this.fresh) return
    this.fresh = false

    const text = this.current()
    let question: string | null
    if (this.held && text.includes(this.held)) {
      // They had stopped part-way through a question and have now said
      // the rest. Whatever the rest looks like, it belongs to the
      // question: take everything from where the question began.
      question = tail(text.slice(text.indexOf(this.held)), 80)
    } else {
      this.held = ""
      question = closingQuestion(text)
    }
    if (!question) return
    if (this.alreadyAsked(question)) {
      // Nothing new was asked. If what came straight after the question
      // was taken for the speaker carrying on, it was not (a filler word):
      // the next words are read afresh by how long after the question they
      // come. Left as it was, a remark ten seconds later asked the question
      // again. A remark made later stays where it is, as the lead-up to
      // whatever is asked next.
      if (this.resumedAt !== null && this.resumedAt - this.askedAt <= CONTINUE_MS) this.resumedAt = null
      return
    }

    if (seemsUnfinished(question)) {
      // Probably a breath. Hold it for the rest; if no more comes, answer
      // it as it stands, since a few finished questions end this way too.
      // (The same words, only settled since they were first held: the wait
      // that is already running goes on.)
      const settledOnly = this.unfinished !== null && sameWords(question, this.held)
      this.held = question
      if (settledOnly) return
      this.timers.clear(this.unfinished)
      this.unfinished = this.timers.set(() => {
        this.unfinished = null
        const waiting = this.held
        this.held = ""
        if (waiting && !this.alreadyAsked(waiting)) this.pass(waiting)
      }, UNFINISHED_WAIT_MS)
      return
    }
    this.held = ""
    this.pass(question)
  }

  // True when this question has been passed on already and nothing new
  // has been asked since.
  private alreadyAsked(question: string): boolean {
    if (!this.asked) return false
    if (question === this.asked) return true
    // The same question with a word revised, heard again while its last
    // words settle. A question with more words is not that: the live text
    // had not caught up with the speaker when it was passed on ("...deal
    // with a difficult" for "...deal with a difficult supplier"), and the
    // whole question is asked again. A word said after it ("Please.") is
    // not more words in the question.
    const questionWords = (text: string) => plainWords(lastQuestionIn(text) ?? text).length
    if (
      this.timers.now() - this.askedAt <= REVISION_MS &&
      sameQuestion(question, this.asked) &&
      questionWords(question) <= questionWords(this.asked)
    ) {
      this.asked = question
      return true
    }
    // The question already passed on, with more after it. If the last
    // question in it is one already asked, the extra is either the rest
    // of that question (the speaker carried straight on), which is asked
    // again in full, or a remark made afterwards, which calls for no new
    // answer.
    if (question.includes(this.asked) && lastQuestionIn(question) === lastQuestionIn(this.asked)) {
      const carriedOn = this.resumedAt !== null && this.resumedAt - this.askedAt <= CONTINUE_MS
      return !carriedOn
    }
    return false
  }

  private pass(question: string, announce = true): void {
    this.asked = this.offered = question
    this.askedAt = this.offeredAt = this.timers.now()
    this.resumedAt = null
    this.held = ""
    this.timers.clear(this.unfinished)
    this.unfinished = null
    if (announce && this.options.onQuestion(question) === false) this.asked = ""
  }

  // A long silence. The words stay on show, and "answer now" can still
  // take them, but whatever is said next is a new utterance, and a
  // question like the last one is a new question.
  private forgotten(): void {
    this.forget = null
    this.closed = true
    this.asked = this.offered = ""
    this.resumedAt = null
  }
}

// The words of a text as they are compared: lower case, no punctuation.
const plainWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .split(/\s+/)
    .filter(Boolean)

// True when two texts are word for word the same, whatever their
// punctuation and capitals.
function sameWords(a: string, b: string): boolean {
  const x = plainWords(a)
  const y = plainWords(b)
  return x.length > 0 && x.length === y.length && x.every((word, index) => word === y[index])
}

// True when `text` has all the words of `part` in it, one after another,
// whatever the punctuation and capitals. When `part` is settled text,
// ending on its full stop or question mark, they have to end where a
// sentence of `text` ends: "And what did you do next?" does not hold
// "What did you do?".
function holds(text: string, part: string): boolean {
  const inside = plainWords(part).join(" ")
  if (inside === "") return false
  if (!/[.?!]["')\]]?\s*$/.test(part)) return ` ${plainWords(text).join(" ")} `.includes(` ${inside} `)
  const pieces = sentences(text).map((sentence) => plainWords(sentence).join(" "))
  return pieces.some((_, at) => {
    const upTo = pieces.slice(0, at + 1).join(" ")
    return upTo === inside || upTo.endsWith(` ${inside}`)
  })
}

// A question, and the one that follows it before it has been answered, as
// one question. The later one often is the earlier one, said on or revised:
// then it stands alone. And the earlier one may itself be two put together,
// with the later one carrying on the second of them.
export function together(earlier: string, later: string): string {
  if (holds(later, earlier) || sameQuestion(earlier, later)) return later
  const last = lastQuestionIn(earlier)
  if (last && (holds(later, last) || sameQuestion(last, later))) {
    return `${earlier.slice(0, earlier.lastIndexOf(last))}${later}`
  }
  return `${earlier} ${later}`
}

// True when two questions are the same but for small revisions: one is
// the other with a few words changed, added at the end or dropped from
// the start.
export function sameQuestion(a: string, b: string): boolean {
  const x = plainWords(a)
  const y = plainWords(b)
  if (x.length === 0 || y.length === 0) return false
  // A question that carries on past where the other stopped is a longer
  // question, and is asked again in full.
  if (Math.abs(x.length - y.length) > 2) return false
  const set = new Set(y)
  const shared = x.filter((word) => set.has(word)).length
  return shared / Math.max(x.length, y.length) >= 0.85
}
