// Spots a question in running text: in what was heard on a call, or in
// the text read off a screenshot. Plain rules, no model: the check runs on
// every pause in speech and has to cost nothing.
//
// The speech-to-text puts a question mark on most questions, and a
// sentence that ends in one is taken at its word. The rules for sentences
// without one are deliberately narrow, because a statement mistaken for a
// question starts an answer nobody asked for.

// Words an interviewer puts in front of a question without changing it:
// "So, ...", "Great, thanks. And ...", "OK, next, ...", "Hi, ...".
const FILLER =
  "so|and|but|ok|okay|right|alright|well|now|great|good|lovely|perfect|brilliant|excellent|fine|thanks|thank you|cool|sure|yes|yeah|yep|first|firstly|secondly|next|finally|lastly|also|then|um|uh|er|erm|hi|hello|hey|sorry|good morning|good afternoon|good evening|to start with|to start off|to start|to begin with|moving on|one more thing|one more question"
const LEAD_IN = new RegExp(`^(?:(?:${FILLER})\\b[\\s,.!-]*)+`, "i")

const WH = "what|why|how|when|where|who|whom|whose|which"

// "What ...", "Why ...", "How ...": enough when the sentence ends in a
// question mark.
const ASKS = new RegExp(`^(?:${WH})\\b`, "i")

// "Like what?", "Since when?", "With whom?" ("Guess what?" is not one.)
const ENDS_ASKING = new RegExp(`^(?:like|since|with|for|from|to|by|until|in|on|at|about|meaning)\\s+(?:${WH})\\W*$`, "i")

// Without a question mark the word after it must make it a question:
// "What did you...", "How would you...", "What makes you...", "What
// about...". "What we do here is trade power" and "When I joined, the
// desk had ten people" open with the same words and are not questions.
// The short forms are narrower still: "What's your notice period" asks;
// "What's more", "What's important to us is..." and "What's the main
// thing for us is attitude" do not.
const ASKS_PLAINLY = new RegExp(
  `^(?:${WH})(?:\\s+(?:do|does|did|is|are|was|were|would|will|can|could|should|shall|have|has|had|might|may|about|if|makes?|made|motivates?|interests?|drives?|attracts?|brought|excites?|kind|sort|type|else|much|many|long|often|well|far|soon|come|exactly)\\b|'(?:s|re)\\s+(?:your|the|it|one|an?)\\b(?![^?]*\\bis\\b)|'(?:d|ve|ll)\\s+(?:you|your|they|we|he|she|it)\\b)`,
  "i"
)

// "Can you ...", "Did you ...", "Is there ...": a verb before its subject.
// With a question mark any of these will do.
const INVERTED =
  /^(?:can|could|would|will|do|does|did|have|has|had|are|is|was|were|should|may|might|shall)(?:n't| not)?\s+(?:you|we|i|it|there|that|this|they|he|she|your|the|any|anyone|someone)\b/i

// Without one, "Are the big utilities." is half a sentence cut at a
// breath, so "is/are/was/were" must be followed by a person or "there".
const INVERTED_PLAINLY =
  /^(?:(?:can|could|would|will|do|does|did|have|has|had|should|may|might|shall)(?:n't| not)?\s+(?:you|we|i|they|he|she|anyone|someone|your)|(?:are|is|was|were)(?:n't| not)?\s+(?:you|there|your|they|he|she|we|anyone|someone))\b/i

// What an interviewer says they want, after "I'd like to" and "I want to".
// Half of these words also announce what the speaker is about to do ("I'd
// like to start with a few words about the firm", "Let's go through the
// agenda", "I'd like to come back to that later"), and count only when
// the next few words are about the listener ("...with your CV").
const ABOUT_YOU = "(?=\\s+(?:\\S+\\s+){0,2}you(?:r|rs|rself)?\\b)"
const A_FEW_QUESTIONS = "(?: you)? (?:a few|some|a couple(?: of)?|several|two|three|four|five) (?:\\w+ )?questions"
const WANTED = `(?:hear|know|understand|learn|find out|dig into|ask(?!${A_FEW_QUESTIONS})|(?:talk about|start with|begin with|go through|move on to|focus on|discuss|come back to)${ABOUT_YOU})`
// "I want you to ..." is a request only with these: "I want you to take
// your time" and "...share your screen" are not.
const YOU_TO =
  "you to (?:tell|talk|walk|describe|explain|outline|summari[sz]e|give|name|list|think|imagine|consider|compare|estimate|pick|choose|(?:take|run) (?:me|us) through|go (?:through|over)|start by|work (?:out|through)|put yourself|share(?! (?:your|the|my|a) screen))"
// "I'm curious ..." asks only when what follows does: "I'm curious, why
// ...", "I'd be interested to hear ...", not "I'd be keen to get you in".
const CURIOUS =
  "i(?:'m| am|'d be| would be) (?:(?:just|really|also|very) )?(?:curious|interested|keen)(?:,|\\s+(?:to (?:hear|know|understand|learn|find out)|in (?:hearing|knowing|learning|understanding|your|you|how|what|why)|about|how|why|what|whether|if)\\b)"

// Requests that are questions in everything but grammar.
const REQUESTS = new RegExp(
  `^(?:please\\s+)?(?:${[
    "tell (?:me|us)",
    "talk to (?:me|us) about",
    "(?:talk|walk|take|run) (?:me|us) through",
    "describe|explain|share|outline|summari[sz]e|imagine|suppose",
    "give (?:me|us)",
    "help (?:me|us) understand",
    "start by (?:telling|talking|walking|describing|explaining)",
    "think (?:of|about)",
    `let's (?:talk about|hear about|discuss|(?:start with|begin with|move on to|go through)${ABOUT_YOU})`,
    `i(?:'d| would) (?:(?:just|really|also|first|now) )?(?:like|love) (?:${YOU_TO}|to ${WANTED})`,
    `i (?:(?:just|really|also) )?(?:want|wanted) (?:${YOU_TO}|to ${WANTED})`,
    CURIOUS,
    "if you (?:could|were|had)",
    "say you"
  ].join("|")})\\b`,
  "i"
)

// Housekeeping on a call that is never meant to be answered from notes.
// Each pattern has to fit the whole sentence, so "How are you with Excel?"
// and "Shall we start with your CV?" are still questions.
const END = "[?.!\\s]*$"

// "Give me a second", "bear with me a couple of minutes", and what
// usually comes after: anything after a comma ("..., sorry", "..., my
// screen froze"), or "to find your CV", "and I'll share my screen". With
// no comma it has to be one of these words, because "Give me a second
// example" and "Give me two minutes on your degree" are requests.
const A_MOMENT =
  "(?:just )?(?:(?:an?|one|two|three|another|half a|a few|a couple(?: of)?|a quick|a little) )?(?:second|sec|moment|minute|min|tick)s?(?: or (?:two|so))?"
const WAIT = `(?:give (?:me|us) ${A_MOMENT}|bear with (?:me|us)(?: (?:for )?${A_MOMENT})?)`
const AND_THEN =
  "(?:[,;].*|\\s(?:here|now|please|to|while|and|so|as|because|then|if|i|i'm|i'll|i've|we|we're|we'll|let|let's)\\b.*)?"

const SMALL_TALK = [
  `^(?:can|could) you (?:all )?(?:hear|see) (?:me|us|my screen|that|this|it)(?: ok| okay| alright| all right| now| clearly| properly)*${END}`,
  `^(?:are|is) (?:you|that|everyone|everybody) (?:there|ready|ok|okay|good|alright|all right|well|with me|still there)(?: to (?:start|begin|go))?${END}`,
  `^how are you(?: doing| today| keeping| getting on)*${END}`,
  `^how(?:'s| is) (?:it going|everything|your day)(?: going| today)*${END}`,
  `^how are things${END}`,
  `^(?:are )?you (?:alright|all right|ok|okay)${END}`,
  `^(?:does|is|did) (?:that|this|it) (?:all )?(?:make sense|answer (?:your|the) question|work for you|sound (?:ok|okay|good|alright|all right))${END}`,
  `^(?:is|was) (?:that|this) (?:ok|okay|alright|all right|clear|fine)${END}`,
  `^shall we (?:start|begin|get started|crack on|make a start|kick off)${END}`,
  `^(?:(?:if you (?:could|can|would)|(?:can|could|would|will) you|please) )?(?:please )?(?:just )?${WAIT}${AND_THEN}${END}`,
  `^(?:ok|okay|right|ready|sorry|pardon|hello|yes|no)${END}`
].map((pattern) => new RegExp(pattern, "i"))

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

// True when the text opens the way a question does, whatever it ends on.
function opens(text: string): boolean {
  return ASKS.test(text) || INVERTED.test(text) || REQUESTS.test(text)
}

// A sentence without the words in front of the question: fillers, a
// greeting, and a name or short aside before a comma ("So Alex, tell
// me...", "Brilliant, to start with, walk me through...").
export function stripLeadIn(sentence: string): string {
  // The recogniser prints a straight apostrophe; this is for text from
  // elsewhere that has the curly kind.
  let core = sentence.replace(/[’‘ʼ]/g, "'").trim()
  for (let pass = 0; pass < 3; pass++) {
    const before = core
    core = core.replace(LEAD_IN, "").trim()
    const aside = /^([^,?.!]{1,30}),\s+(\S.*)$/.exec(core)
    if (aside && words(aside[1]) <= 3) {
      const rest = aside[2].replace(LEAD_IN, "").trim()
      if (opens(rest)) core = rest
    }
    if (core === before) break
  }
  return core
}

// True when one sentence asks something of the listener.
export function looksLikeQuestion(sentence: string): boolean {
  const core = stripLeadIn(sentence)
  if (!core) return false
  if (SMALL_TALK.some((pattern) => pattern.test(core))) return false
  const count = words(core)
  // With a question mark: three words, two when one of them asks ("Why
  // energy?", "How so?", "Like what?"), or "Why?" and "How?" by
  // themselves, which take the sentence before them along (see
  // closingQuestion). "Right?" and "OK?" are not interview questions.
  if (/\?\s*["')\]]?$/.test(core)) {
    return count >= 3 || (count === 2 && (ASKS.test(core) || ENDS_ASKING.test(core))) || /^(?:why|how)\W*$/i.test(core)
  }
  // Without one: a request from three words ("Tell me more."), anything
  // else from four, and only when it is plainly a question.
  if (REQUESTS.test(core)) return count >= 3
  return count >= 4 && (ASKS_PLAINLY.test(core) || INVERTED_PLAINLY.test(core))
}

// Words a finished question does not end on: "Tell me about the", "What
// would you do if", "Can you walk me through your".
const DANGLING =
  /\b(?:a|an|the|to|of|in|on|at|for|with|about|from|by|into|over|between|through|and|or|but|so|because|if|whether|than|as|while|when|where|that|which|who|your|my|our|their|his|her|its|is|are|was|were|be|do|does|did|can|could|would|will|should|have|has|had)$/i

// The openings of behavioural questions, which always go on: "Tell me
// about a time", "Give me an example", "Describe a situation".
const STEM =
  /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:tell (?:me|us)|describe|give (?:me|us)|share|talk (?:me|us) through|walk (?:me|us) through|think of)\s+(?:about\s+)?(?:a|an|the|one)\s+(?:time|example|situation|occasion|moment|instance|case|project|decision)$/i

// True when a speaker who has paused may well be in the middle of the
// question: it stops on a word few questions end on, or it is only the
// opening of a behavioural question. The caller waits a moment longer for
// such a question before answering it; it is never dropped, because
// "Tell me more about that." ends on one of these words too.
export function seemsUnfinished(question: string): boolean {
  const last = sentences(question).pop() ?? ""
  if (/\?\s*["')\]]?$/.test(last.trim())) return false // the speech-to-text heard it end as a question
  const core = stripLeadIn(last).replace(/[.!,;:…\s"')\]]+$/, "")
  if (!core) return true
  return DANGLING.test(core) || STEM.test(core)
}

// Splits text into sentences, keeping each one's closing mark. A sentence
// ends at a full stop, question mark or exclamation mark that is followed
// by a space and then a capital letter or a digit, so the stop inside
// "3.5" or "e.g. this" does not end one.
export function sentences(text: string): string[] {
  const flat = text.replace(/\s+/g, " ").trim()
  if (!flat) return []
  return flat
    .split(/(?<=[.!?]["')\]]?)\s+(?=["'(\[]?[A-Z0-9])/)
    .map((piece) => piece.trim())
    .filter(Boolean)
}

// The question an utterance ends on, or null when it does not end on one.
//
// Three things travel with the question. A remark or two after it, since
// an interviewer who says "Tell me about a time you failed. It can be
// from work or from university." has stopped and is waiting. Earlier
// questions asked in the same breath ("Why energy? And why us?"). And one
// sentence of lead-up, because "You launched a division. What was hardest
// about it?" cannot be answered from its second sentence alone.
//
// Someone who asks and then keeps talking for more than a remark or two
// is still talking, and gets null.
export function closingQuestion(utterance: string, maxWords = 80): string | null {
  const all = sentences(utterance)
  // A filler word trailing after the question ("... this role? So.",
  // "Right. Yeah.") is not part of it. Left on, it made the question look
  // like a new one, and it was answered a second time.
  while (all.length > 0 && !/[a-z0-9]/i.test(stripLeadIn(all[all.length - 1]))) all.pop()
  let at = all.length - 1
  let remarks = 0
  // A bare "Why?" or "How?" with more said after it is the speaker asking
  // it of themselves ("We moved into power. Why? Because..."), not of
  // the listener.
  const rhetorical = (index: number) => index < all.length - 1 && /^(?:why|how)\W*$/i.test(stripLeadIn(all[index]))
  while (at >= 0 && (!looksLikeQuestion(all[at]) || rhetorical(at))) {
    remarks += words(all[at])
    at--
    if (all.length - 1 - at > 2 || remarks > 30) return null
  }
  if (at < 0) return null

  let start = at
  while (start > 0 && looksLikeQuestion(all[start - 1])) start--
  if (start > 0) start--
  let picked = all.slice(start)
  // Too long: let the lead-up go first, but never the question itself.
  while (picked.length > all.length - at && words(picked.join(" ")) > maxWords) picked = picked.slice(1)
  return picked.join(" ")
}

// Questions about a person that need no "you" open with one of these words:
// "Why energy?", "Describe a time when...". Short ones, or ones that ask
// for a story; "Why do power prices go negative?" and "Describe how a heat
// pump works" are about the world.
const PERSON_OPENING = /^(?:why|describe|give|talk|walk|tell)\b/i
const ASKS_HOW_THINGS_ARE = /^why\s+(?:do|does|did|is|are|was|were|would|will|can|could|should|shall|has|have|had|might|must)\b/i
const STORY = /\b(?:a|an|one)\s+(?:time|example|situation|occasion|moment|instance)\b/i

// True when a sentence of the text asks about the person, though it does
// not say "you": the notes are searched for such a question.
export function asksAboutPerson(text: string): boolean {
  return sentences(text).some((sentence) => {
    const core = stripLeadIn(sentence)
    return PERSON_OPENING.test(core) && !ASKS_HOW_THINGS_ARE.test(core) && (words(core) <= 5 || STORY.test(core))
  })
}

// The last sentence in a piece of text that is itself a question.
export function lastQuestionIn(text: string): string | null {
  const all = sentences(text)
  for (let i = all.length - 1; i >= 0; i--) if (looksLikeQuestion(all[i])) return all[i]
  return null
}

// The most likely question in text read from a screen, where lines are in
// reading order. A question on a screen is usually wrapped over several
// lines and sits under lines that are not part of it (a name, a time, a
// window title), so lines are gathered up to each question mark and then
// the lines before the question's own opening are dropped. The last
// question found is returned, since in a chat the newest message is at
// the bottom. Only a hint: the model is still given all the text.
export function questionInLines(lines: string[]): string | null {
  return questionSpan(lines)?.question ?? null
}

// The same, with the place it was found: `last` is the index of the line
// the question ends on.
export function questionSpan(lines: string[]): { question: string; last: number } | null {
  let found: { question: string; last: number } | null = null
  let run: string[] = []
  lines.forEach((raw, index) => {
    const line = raw.replace(/\s+/g, " ").trim()
    if (!line) return
    run.push(line)
    if (!/[.!?]["')\]]?$/.test(line)) return
    if (/\?["')\]]?$/.test(line)) {
      // Start from the earliest line that opens like a question; failing
      // that, keep only the sentence the question mark closes.
      let question: string | undefined
      for (let i = 0; i < run.length; i++) {
        const candidate = run.slice(i).join(" ")
        if (opens(stripLeadIn(candidate))) {
          question = candidate
          break
        }
      }
      question ??= sentences(run.join(" ")).pop()
      if (question && words(question) >= 5 && words(question) <= 120 && looksLikeQuestion(question)) {
        found = { question, last: index }
      }
    }
    run = []
  })
  return found
}

// Cuts the text read from a screen down to `maxChars`, keeping whole
// lines. With a question found (`around` is the line it ends on), the
// lines kept are the ones leading up to it and a few after; without one,
// the lines from the top.
export function clipLines(lines: string[], maxChars: number, around?: number): string[] {
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0)
  if (total <= maxChars) return lines
  if (around === undefined || around < 0 || around >= lines.length) {
    const kept: string[] = []
    let room = maxChars
    for (const line of lines) {
      if (line.length + 1 > room) break
      kept.push(line)
      room -= line.length + 1
    }
    return kept
  }
  // A fifth of the room for what follows the question, the rest for what
  // comes before it.
  let from = around
  let to = around
  let room = maxChars - lines[around].length - 1
  let after = Math.floor(maxChars / 5)
  while (to + 1 < lines.length && lines[to + 1].length + 1 <= Math.min(after, room)) {
    to++
    after -= lines[to].length + 1
    room -= lines[to].length + 1
  }
  while (from > 0 && lines[from - 1].length + 1 <= room) {
    from--
    room -= lines[from].length + 1
  }
  return lines.slice(from, to + 1)
}
