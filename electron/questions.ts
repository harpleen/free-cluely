// Spots a question in running text: in what was heard on a call, or in
// the text read off a screenshot. Plain rules, no model: the check runs on
// every pause in speech and has to cost nothing.
//
// The speech-to-text puts a question mark on most questions, and a
// sentence that ends in one is taken at its word. The rules for sentences
// without one are deliberately narrow, because a statement mistaken for a
// question starts an answer nobody asked for.

import { GB_MARKET_TERMS_ROUTE, PERSONAL_QUESTION, type QuestionKind } from "./config"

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

// A short remark with no figure that closes what came before: "Thanks for
// that.", "Great answer.", "OK, next one.", "How are you?". The set-up of
// a question does not reach back past one. ("So, power is 85." has a
// figure and is set-up.)
function closesEarlier(sentence: string): boolean {
  const core = stripLeadIn(sentence)
  if (!/[a-z0-9]/i.test(core)) return true
  if (SMALL_TALK.some((pattern) => pattern.test(core))) return true
  return LEAD_IN.test(sentence.trim()) && words(sentence) <= 4 && figuresIn(sentence) === 0
}

// The question an utterance ends on, or null when it does not end on one.
//
// Three things travel with the question. A remark or two after it, since
// an interviewer who says "Tell me about a time you failed. It can be
// from work or from university." has stopped and is waiting. Earlier
// questions asked in the same breath ("Why energy? And why us?"). And the
// lead-up, because "You launched a division. What was hardest about it?"
// cannot be answered from its second sentence alone, nor "A family has two
// children. I tell you at least one is a boy. What is the probability both
// are boys?" from its last two.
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

  // A sentence that ends on a question mark goes with the question after
  // it, even when it is too short to be one by itself: "What is the value
  // of the world's oil production in a year? In dollars? Give me a range."
  const asking = (index: number) => looksLikeQuestion(all[index]) || /\?\s*["')\]]?$/.test(all[index])
  let start = at
  while (start > 0 && asking(start - 1)) start--
  // The set-up the question is built on, however many sentences it takes:
  // "Power is 90 euros a megawatt-hour. Gas is 36. The plant is 50%
  // efficient. What's the spark spread?" With only the sentence before
  // the question kept, heard questions lost their opening figures and
  // were answered without them (12 of 80 heard on 7 Dec 2026). It reaches
  // back to an earlier question, or to a remark that closes what came
  // before ("Thanks for that.", "Great, next one."), and never past the
  // word limit below.
  const top = start
  while (start > 0 && !asking(start - 1) && !closesEarlier(all[start - 1])) start--
  // As before, one sentence of lead-up whatever it is.
  if (start === top && start > 0) start--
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
// "Give an exact answer.", "Give 3 significant figures.": the form the
// answer should take. Short, and opening with "give", but about no one.
// Only words about the form may come between: "Give the teamwork answer."
// asks for a prepared one.
const ANSWER_FORM =
  /^give\s+(?:(?:it\s+)?(?:as|in|to)\s+)?(?:(?:an?|the|its|your)\s+)?(?:(?:exact|final|numerical|numeric|approximate|expected|simplified|\d+|(?:one|two|three|four|five|six)(?=\s+(?:significant|decimal)))\s+){0,2}(?:answers?|values?|decimal|fraction|significant figures|decimal places|lowest terms)\b/i

// True when a sentence of the text asks about the person, though it does
// not say "you": the notes are searched for such a question.
export function asksAboutPerson(text: string): boolean {
  return sentences(text).some((sentence) => {
    const core = stripLeadIn(sentence)
    if (!PERSON_OPENING.test(core) || ASKS_HOW_THINGS_ARE.test(core)) return false
    return STORY.test(core) || (words(core) <= 5 && !ANSWER_FORM.test(core))
  })
}

// Whether a question is a sum or a puzzle that a short program could work
// out (see the code check in OllamaClient.ts): it has figures to work from,
// asks nothing about the person and is not a request to write a program. Of
// the 270 tuning questions 259 pass (the installed app already got the other
// 11 right in all three runs), and of the 25 questions about the CV only the
// two sums. Its line is also shown only under an answer that works something
// out (see check in OllamaClient.ts).
const WRITE_CODE = /\b(?:write|implement|code|design)\b[^.?!]{0,60}\b(?:function|program|script|class|method|query|algorithm|code)\b|\btime complexity\b/i
const ABOUT_THEM =
  /\b(?:your (?:\w+ ){0,2}(?:experience|degree|roles?|jobs?|cv|background|strengths?|weakness(?:es)?|salary|career|interests?|motivations?|studies|grades?|achievements?|internships?)|(?:of|about) your (?:\w+ )?projects?|tell (?:me|us) about|yourself|have you (?:ever|managed|led)|(?:internships?|people|jobs|roles) (?:have|did) you|how much experience|did you|were you|why this (?:firm|company|bank|fund|desk|team|role|job)|why do you want|where do you (?:see|want|hope))\b/i
// Their record asked for without "you" in the forms above, or in their own
// words: "What was your GPA?", "What was my average?", "... on the CV?".
const THEIR_RECORD =
  /\b(?:my|mine|myself)\b|\b(?:was|were) your\b|\b(?:did|was|have|had|am) i\b|\b(?:CV|internships?|placement|dissertations?|GPA)\b/i
// Something they did, asked after in the past tense: "the project you led",
// "how much did ... you saved". "Worked" only of a place or a thing, since
// "you worked 8 hours at ..." is a sum.
const THEIR_PAST =
  /\byou(?:'ve| have)? (?:led|ran|managed|saved|built|launched|delivered|achieved|improved|developed|studied|worked (?:on|at|with|in|for))\b/i
// A request for a story from their past, in whichever sentence.
const THEIR_STORY =
  /\b(?:a|an|one)\s+(?:time|situation|occasion|instance|example)\s+(?:of\s+)?(?:when|where|that|you|in which)\b|\bexamples?\s+of\s+(?:when|where|how you|a time|times)\b|\btimes when you\b/i
const NUMBER =
  /\d+(?:[.,]\d+)*|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half|twice|double|triple|dozen|quarter|third)\b/gi
const IN_DIGITS = /\d+(?:[.,]\d+)*/g
// Numbers that are no figures to work from: how long the answer should be,
// a rating scale, the name of a bond, the year something happened.
const NOT_FIGURES =
  /\bin (?:(?:one|two|three|a few|\d+)(?: or (?:two|three|four))? )?(?:short )?(?:sentences?|words|bullet points|paragraphs?)\b|\b(?:give|name)(?: me| us)? (?:one|two|three|\d+)(?: or (?:two|three))? (?:examples?|reasons?|things)\b|\bon a scale (?:of|from) \w+ to \w+\b|\b\d+-(?:year|month)\b|\b(?:in|since|during|between)\s+(?:19|20)\d\d(?:\s+(?:and|to|or)\s+(?:19|20)\d\d)?\b/gi
const figuresIn = (text: string, pattern = NUMBER) => text.replace(NOT_FIGURES, " ").match(pattern)?.length ?? 0
const MATHS =
  /\b(?:probability|odds|expected|average|mean|median|percent|per cent|ratio|equation|solve|integral|integrate|differentiate|derivative|matrix|determinant|vector|roots?|dice|die|coins?|cards?|how many|how much|how long|how far|how fast)\b|[=^√∫π%]/i
// A puzzle with no figure in it, as against "What is a probability density?"
// or "What is the biggest determinant of power prices?".
const FIGURELESS = (text: string) =>
  /\bprobability (?:that|of)\b/i.test(text) || (/\b(?:integral|determinant)\b/i.test(text) && /[=^√∫[]|\bd?x\b/i.test(text))

export function wantsCheck(text: string): boolean {
  if (WRITE_CODE.test(text) || ABOUT_THEM.test(text) || THEIR_RECORD.test(text) || THEIR_PAST.test(text)) return false
  if (THEIR_STORY.test(text) || asksAboutPerson(text)) return false
  // Put to or by someone ("Give me one strength and one weakness."), a
  // number in words is as often a count of what is asked for as a figure to
  // work from, so only figures in digits count.
  const figures = figuresIn(text, PERSONAL_QUESTION.test(text) ? IN_DIGITS : NUMBER)
  return figures >= 2 || (figures === 1 && MATHS.test(text)) || FIGURELESS(text)
}

// A request for an estimate built up from assumptions: a range, a rough
// figure, a ballpark, or "how many ... in a year / in Britain".
const ESTIMATE =
  /\b(?:estimate|ballpark|order of magnitude|back[- ]of[- ](?:the[- ])?envelope|(?:give|gimme)(?: me| us)? a range|a range(?:,| is fine| please|\.|\?|$)|roughly how (?:many|much|big|long)|about how (?:many|much|big|long)|how (?:many|much)\b[^.?!]*\b(?:in a (?:year|day|week)|a year|per year|each year|every year|in (?:the world|britain|the uk|london|europe))\b)/i
// A whole sum written out, two figures and what to do with them ("250 times
// 36", "17% of 4,300", "1,000 divided by 8"): worded as an estimate ("About
// how much is 250 times 36?"), it is still a sum, and stays with the fast
// model rather than going to the one set for estimates (9 Dec 2026).
const SUM_WRITTEN_OUT =
  /\d[\d.,]*\s*(?:%|percent|per cent)?\s*(?:times|plus|minus|divided by|multiplied by|[x×*+/])\s*\d|\d[\d.,]*\s*(?:%|percent|per cent)\s*of\s*\d/i

// Reasoning about power and gas markets (energy run, 9 Dec 2026): words of
// the market (units of energy, the markets and contracts, plants, spreads,
// the curve) together with figures to work from or a scenario or a decision
// ("suppose", "what happens", "would you hold", "why does"). A bare
// definition ("What is the spark spread?") is not counted, and nor is a
// question about the person ("your experience of power markets", "a time
// you"). A short "... and why?" is not taken as about the person here, as
// it is for the notes: "Do you hold, and why?" asks for market reasoning.
// Units alone are not enough: "You buy 200 megawatt hours at £55 and sell
// at £46. What is your profit or loss?" is a plain sum and stays one; with
// units, a scenario or a judgement must be asked ("what happens", "would
// you", "why does"), not only a trade to add up.
const ENERGY_UNITS = /\b(?:[kmgt]wh|mw|gw|(?:kilo|mega|giga|tera)[- ]?watt(?:s|[- ]hours?)?)\b/i
const ENERGY_JUDGEMENT =
  /\b(?:suppose|what happens|what (?:do|would|should) you|would you|should|do you|expect|hold|hedge|run|running|worth|quote|why (?:does|do|would|is|are)|how (?:would|does|do|will)|explain why|walk (?:me|us) through)\b/i
const ENERGY_MARKET =
  /\b(?:day[- ]ahead|intraday|base[- ]?load|peak[- ]?load|(?:clean )?(?:spark|dark) spreads?|merit order|contango|backwardation|forward curve|ttf|nbp|eex|epex|euas?|carbon (?:prices?|permits?|allowances?)|imbalance prices?|capacity factors?|interconnectors?|wind (?:farms?|output|generation|forecasts?)|solar (?:farms?|output|generation)|(?:gas|coal|lignite|nuclear|power)[- ](?:fired )?(?:plants?|stations?|generators?)|ccgts?|heat rates?|(?:power|electricity|gas) (?:prices?|markets?|demand|storage))\b/i
const ENERGY_REASONING =
  /\b(?:suppose|if|what happens|what (?:do|would|should) you|would you|should|do you|expect|hold|buy|sell|hedge|run|running|worth|quote|why (?:does|do|would|is|are)|how (?:would|does|do|will|much)|explain why|walk (?:me|us) through)\b/i
export function asksEnergyReasoning(text: string): boolean {
  const market = ENERGY_MARKET.test(text)
  if (!market && !ENERGY_UNITS.test(text)) return false
  if (WRITE_CODE.test(text) || ABOUT_THEM.test(text) || THEIR_RECORD.test(text) || THEIR_PAST.test(text)) return false
  if (THEIR_STORY.test(text)) return false
  if (!market) return ENERGY_JUDGEMENT.test(text)
  return figuresIn(text) >= 1 || ENERGY_REASONING.test(text)
}

// The terms of the Great Britain trading and settlement arrangements, as the
// Elexon reading names them (see GB_MARKET_TERMS_ROUTE in config.ts). Market
// terms only: no units, and not "bid" or "offer" on their own, which a quote
// in a market-making sum also has; "cash out" only as a price, since a game
// in a puzzle may be cashed out.
const GB_MARKET_TERMS =
  /\b(?:elexon|neso|national grid|system operator|balancing (?:mechanism|services?|and settlement code)|bsc|bsad|stor|short term operating reserve|gate closure|submission deadline|settlement (?:periods?|runs?|period)|imbalance(?: prices?| volumes?| settlement)?|net imbalance volume|niv(?: tagging)?|cash[- ]out prices?|electricity (?:is |gets )?traded|(?:electricity|power) trading|trad(?:e|es|ed|ing) electricity|system (?:is|was|turns out|ends up) (?:short|long)|prices? (?:go|goes|going|went|turn|turns) negative|the half[- ]hour (?:ends|starts|begins)|(?:final )?physical notifications?|fpns?|bid[- ]offer (?:acceptances?|pairs?)|bm units?|balancing actions?|credit cover|bmrs|cva|sva|profile (?:class(?:es)?|coefficients?)|profiling|gsp(?: group)?|grid supply points?|correction factor|reconciliation runs?|non[- ]physical traders?|interconnectors?|embedded generation|transmission (?:system|network)|distribution networks?|value of lost load|loss of load probability|reserve scarcity price|replacement price|price adjuster|(?:buy|sell) price adjuster|capacity market|negative (?:power )?prices?|wholesale (?:power |electricity )?market|power exchange|baseload and shape|over the counter|merit order|spark spreads?|day[- ]ahead (?:auction|market|price)s?|intraday (?:market|trading))\b/i
// A question that names the GB market and is not about the person.
export function namesGbMarket(text: string): boolean {
  if (!GB_MARKET_TERMS.test(text)) return false
  return !(WRITE_CODE.test(text) || ABOUT_THEM.test(text) || THEIR_RECORD.test(text) || THEIR_PAST.test(text) || THEIR_STORY.test(text))
}

// What kind of question it is, for the thinking a Gemini model is given (see
// byQuestion in config.ts): an estimate; reasoning about power and gas
// markets (asksEnergyReasoning); a sum or puzzle with figures to work from
// (wantsCheck); one about the person (as the notes search takes it); or
// anything else, such as a definition or an explanation.
export function thinkingKind(text: string): QuestionKind {
  if (ESTIMATE.test(text) && !SUM_WRITTEN_OUT.test(text)) return "estimate"
  if (asksEnergyReasoning(text)) return "energy"
  if (GB_MARKET_TERMS_ROUTE && namesGbMarket(text)) return "energy"
  if (wantsCheck(text)) return "sum"
  if (PERSONAL_QUESTION.test(text) || asksAboutPerson(text)) return "person"
  return "other"
}

// A question plainly about the user: their CV, their experience, their
// motives ("Tell me about yourself.", "Why do you want this role?", "What
// did you study?"). Narrower than the person route above, which takes any
// "you": "Does that change what you'd do?" asks about the market.
const ABOUT_THE_USER =
  /\b(?:yourself|tell me about you|(?:your|my) (?:(?:biggest|greatest|main|key|best|own|recent|most recent) )?(?:cv|résumé|resume|experience|background|degree|studies|course|modules?|dissertation|thesis|internships?|placements?|previous (?:job|role)|last (?:job|role)|current (?:job|role)|career|strengths?|weakness(?:es)?|motivations?|interests|hobbies|goals|ambitions?|achievements?)|why (?:do|did|would) you (?:want|apply|choose|pick|like|enjoy)|why (?:this (?:role|job|firm|company)|cobblestone|trading|energy)\W*$|what (?:made|makes|drew|draws|attracted|attracts) you|where do you see yourself|have you (?:ever )?(?:worked|done|had|led|studied|used|traded)|did you (?:study|work|do|learn|enjoy|lead)|(?:at|in) your (?:last|previous|current) (?:job|role|team|company))/i
// "Describe a time when...", "Give me an example of a situation where...":
// a story from the user's own past. (Not asksAboutPerson, which also takes
// any short "Walk me through it.")
const A_TIME_WHEN = /\b(?:describe|tell me about|give (?:me )?an example of|talk me through|walk me through) (?:a|an|one) (?:time|situation|occasion|moment|instance)\b/i
export function asksAboutTheUser(text: string): boolean {
  const plain = straightened(text)
  return ABOUT_THE_USER.test(plain) || A_TIME_WHEN.test(plain)
}

// The route of a question asked in the chat, given whether an earlier turn
// of the same conversation went to the energy route (NEXT-13, 18 Dec 2026):
// once a conversation is on the energy route, later turns stay on it, with
// the same model and rules, unless the new question is plainly about the
// user. "Does that change what you'd do?" after a market scenario went to
// the person route and Flash-Lite, and gave the lowest mark of round 1.
export function conversationKind(text: string, energyBefore: boolean): QuestionKind {
  if (energyBefore && !asksAboutTheUser(text)) return "energy"
  return thinkingKind(text)
}

// A question that only makes sense after the one before it ("And with three
// dice?", "What is half of that?", "Good. So how much after three years?").
// A program given those words alone would work out something else, so when
// in doubt it is not checked: a missed check costs far less than a figure
// worked from guesses.
const REFERS_BACK =
  /\b(?:instead|as before|the same (?:question|numbers?|thing)|previous (?:answer|question|one|number|figure|result|case)|that (?:answer|number|figure|case)|by another|do the same (?:with|for)|(?:add|subtract|take|multiply|divide|double|halve|square) (?:your|the)(?: last)? (?:answer|result|total)|(?:to|from) (?:your|the) (?:answer|result)|of the (?:answer|result))\b|\bpart \(?(?:[b-h]|[2-9])(?![\w'])/i
// "Half of that", "15% off that": in the opening sentence there is nothing
// yet for "that" to mean.
const OF_THAT = /\b(?:times|of|off|to|from|by|on) that\b/i
// Words an interviewer puts in front of a question without changing it. Not
// "and", "but", "now" or "then", which say that it carries on.
const APPROVING =
  /^(?:(?:so|ok|okay|right|alright|well|great|good|nice|lovely|perfect|brilliant|excellent|fine|thanks|thank you|cool|sure|yes|yeah|yep|um|uh|er|erm)\b[\s,.!-]*)+/i
const CARRIES_ON = /^(?:and|but|or|also|then|now|what if|how about|what about|same|again)\b/i
// ... unless a whole sum ends it: "But first, what is 45 times 12?"
const WHOLE_SUM =
  /\bwhat(?:'s| is) \d[\d.,]*\s*(?:(?:%|percent|per cent)\s*)?(?:of\b|times\b|plus\b|minus\b|divided by\b|multiplied by\b|[x×*+/])\s*\d[\d.,]*(?:\s*%)?\s*\??$/i
// "Good answer, and with ...": a remark in front of the word that carries on.
const REMARK_FIRST = /^(?:[a-z']+\s+){0,2}[a-z']+,\s*(?=(?:and|but|now|then|what if|how about)\b)/i
// "Make it 5 red and 3 blue.", "Suppose the rate is 6%": the same question
// again with new figures.
const REDOES = /^(?:make (?:it|that)|redo|try|say|suppose|for|with|if there (?:were|was|are|is))\b/i

// "Talk me through how you got that.", "Are you sure?", "Show the working.":
// a short question with next to no figures that points at something.
const POINTS_AT =
  /\b(?:that|those|them|it)\b|\byour (?:answer|working|figure|calculation)\b|\bis this (?:right|correct)\b|\b(?:the|your) (?:calculation|reasoning|working|maths|result|answer)\b(?! of\b)|\b(?:double[- ]?check|check the (?:maths|sums?))\b|^(?:round|express)\b|\bare you sure\b|\bhow did you get\b|^(?:why|how so)\W*$/i
// "The probability that a die shows 6": this "that" points nowhere.
const JOINING = /\b(probability|chance|odds|likelihood) that\b|\bhow likely is it that\b/gi
const straightened = (text: string) => text.replace(/[’‘ʼ]/g, "'").trim()

// The sentence a question opens with, past a short remark on what came
// before ("Great answer.", "Thanks for that.").
function opening(asked: string): string {
  const first = sentences(asked)
    .map((sentence) => sentence.replace(APPROVING, "").trim())
    .find(
      (sentence, i, all) =>
        /[a-z0-9]/i.test(sentence) &&
        (i === all.length - 1 || /\?\s*$/.test(sentence) || words(sentence) > 3 || /\d/.test(sentence))
    )
  return first?.replace(REMARK_FIRST, "") ?? ""
}

// True when the words themselves say a question carries on from one before:
// "And with three dice?", "What is half of that?".
export function opensAsFollowUp(text: string): boolean {
  const asked = straightened(text)
  if (REFERS_BACK.test(asked)) return true
  const first = opening(asked)
  return OF_THAT.test(first) || (CARRIES_ON.test(first) && !WHOLE_SUM.test(asked))
}

// True when a question plainly picks up the one before it. Only then is it
// told what a check printed: told with every next question, the figure
// coloured answers that had nothing to do with it (3 Dec 2026).
export function picksUpEarlier(text: string): boolean {
  const asked = straightened(text)
  if (REFERS_BACK.test(asked)) return true
  // "Now, tell me about yourself." moves on to the person.
  if ((ABOUT_THEM.test(asked) || asksAboutPerson(asked)) && !POINTS_AT.test(asked)) return false
  if (opensAsFollowUp(asked)) return true
  return words(asked) <= 12 && figuresIn(asked) < 2 && POINTS_AT.test(asked.replace(JOINING, "$1"))
}

// True when a question asked after another may well need it, so that its
// own words are not enough to work from: with one figure or none, the rest
// of the set-up is most likely in the earlier question.
export function leansOnEarlier(text: string): boolean {
  const asked = straightened(text)
  return picksUpEarlier(asked) || figuresIn(asked) < 2 || REDOES.test(asked.replace(APPROVING, ""))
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
