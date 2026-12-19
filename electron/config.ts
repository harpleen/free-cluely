import os from "node:os"
import path from "node:path"

// Every fixed value the main process uses, in one place.

// Ollama on this machine. Deliberately not configurable: a prompt, a
// screenshot or a note goes only here, or to GEMINI_URL while a Gemini model
// is chosen.
export const OLLAMA_URL = "http://127.0.0.1:11434"

// Used until another installed model is picked in the Models panel. Both
// were chosen by test (see README). bonsai-2:9b fits an 8 GB Mac.
// gemma4:12b makes far fewer mistakes, but takes 8 GB to load and up to
// 16 GB as a conversation goes on, so it is the default only on a Mac
// with 24 GB or more.
export const DEFAULT_MODEL = os.totalmem() >= 22 * 1024 ** 3 ? "gemma4:12b" : "bonsai-2:9b"

// Turns text into vectors for searching the notes.
export const EMBED_MODEL = "nomic-embed-text"

// The Obsidian vault, until another folder is chosen in the Notes panel.
// The choice is saved in settings.json, so each Mac can point at its own
// vault without a change to the code. The app only ever reads from it.
export const DEFAULT_VAULT_DIR = path.join(os.homedir(), "Documents", "Notes")

// Vault folders indexed until others are ticked in the Notes panel. A
// folder means the files directly inside it, not its subfolders.
export const DEFAULT_FOLDERS = ["Career"]

// How many searched passages are given to the model with a question, on
// top of the pinned files. Each one adds about a second before the first
// word on an 8 GB M1, which reads roughly 250 tokens a second, and about
// half a second on an M4 Pro. A pinned file costs nothing per question:
// it is read once, at start-up.
export const RETRIEVE_COUNT = 3

// A Mac with 16 GB or more can give the model a longer memory, which lets
// more of the notes be pinned. An 8 GB Mac keeps the smaller figures.
const ROOMY = os.totalmem() >= 15 * 1024 ** 3

// How many tokens the model holds at once: the rules, the voice and pinned
// files, the recent conversation and the answer being written. Every
// request must use the same figure, or Ollama reloads the model.
export const CONTEXT_TOKENS = ROOMY ? 16384 : 8192

// An answer in the chat is stopped at this many tokens, about forty seconds
// of writing on an M4 Pro. In three runs of 385 quantitative questions, one
// of the 966 right answers was longer. What it stops is an answer that has
// gone round in circles: without it, one answer in 60 was still being
// written after three minutes (2 Dec 2026).
export const ANSWER_MAX_TOKENS = 2000

// The code check. Once a sum or a puzzle has been answered, the model is
// asked a second time, with nothing but the question, for a short program
// that works the answer out; the program is run on this Mac under the
// limits below (see Calculator.ts) and what it prints is shown under the
// answer. Not offered to the chat as a tool: Ollama throws away a reply
// whose request for a tool gemma4 has written badly (3 Dec 2026).
// CHECK_TOKENS stops a program that is going nowhere, and a reply that
// ends without a finished one is asked for once more (CHECK_AGAIN): on the
// 270 tuning questions that added 3 or 4 right answers (3 Dec 2026).
// CHECK_BUDGET_MS bounds the whole check, and ANSWER_AND_CHECK_MS the wait
// from the question to the end of its check.
// Off since 16 Dec 2026 (2.2.1): no line under an answer, no program
// written or run, and nothing told to a follow-up. On the stage 3 run (15 Dec)
// 12 of 43 check lines showed a wrong figure, often under a right answer.
// The code is kept; set this to true to bring the check back.
export const CODE_CHECK = false
export const CHECK_TEMPERATURE = 0.2
export const CHECK_TOKENS = 1200
export const CHECK_BUDGET_MS = 45000
export const ANSWER_AND_CHECK_MS = 85000
export const CHECK_AGAIN = "Your program was cut off before it was finished. Write it again, much shorter, with no comments at all."
export const CALCULATOR_TIME_LIMIT_MS = 8000
export const CALCULATOR_MEMORY_KB = 1_000_000
export const CALCULATOR_OUTPUT_CHARS = 3000

// The modules the model is told to use.
export const CALCULATOR_MODULES = [
  "bisect",
  "cmath",
  "collections",
  "decimal",
  "fractions",
  "functools",
  "heapq",
  "itertools",
  "math",
  "random",
  "statistics"
]

// Harmless ones it reaches for anyway: let through, not offered. Neither
// list is a barrier; the sandbox is what keeps code in (see Calculator.ts).
export const CALCULATOR_ALSO = ["calendar", "copy", "datetime", "operator", "re", "string", "sys", "time"]

// The line a check adds under an answer, and what a follow-up question is
// told about it.
export const CHECK_NOTE = "\n\n**Checked by running code:** `{answer}`"
export const CHECK_FOLLOW = "(A program run to check your last answer printed: {answer})"

export const CHECK_PROMPT = `You work out the answer to a question by writing a Python program.
- Reply with one \`\`\`python code block and nothing else: no explanation before or after it.
- Use only these modules: ${CALCULATOR_MODULES.join(", ")}.
- At most 30 lines, with no comments.
- Set the problem up from the question exactly: use every figure, unit and condition in it. For a game or a chance question, compute the exact value (go through every case, or work backwards), not a simulation.
- The last line printed must be "ANSWER: " followed by the answer in the form the question asks for, with its unit.`

// The most text, in characters, that the pinned files and the voice files
// may take between them (a token is about three and a half characters).
// The figures leave room, after the rules and an answer, for a question
// with its passages and the last couple of exchanges: on the small Mac
// about 9,000 characters of the 26,000 the model can hold.
export const PINNED_MAX_CHARS = ROOMY ? 28000 : 8000
export const VOICE_MAX_CHARS = ROOMY ? 12000 : 4000

// The same, while a Gemini model is chosen (15 Dec 2026). The figures above
// are set by the memory of the model on this Mac; Gemini holds far more, so
// a long pinned note can go whole with every question instead of being
// searched. The stage 3 notes (11 files, about 24,700 characters as sent)
// and the other pinned notes come to about 43,500. The model on this Mac, when it stands in, is
// still given only what fits PINNED_MAX_CHARS. Set this to PINNED_MAX_CHARS
// to put back 2.1.2's behaviour.
export const PINNED_MAX_CHARS_GEMINI = 70000

// How many tokens a Gemini model is taken to hold, for how much of the
// conversation goes with a new question (OllamaClient.trim). Far below what
// Google allows; it only has to leave room for the pinned notes above.
export const GEMINI_CONTEXT_TOKENS = 100000

// The conversation sent with a new question grows to this many exchanges
// (a question and its answer), then is cut back to the most recent few.
// It is cut sooner if it would not fit in the model's memory with room
// left for an answer. Cutting in steps, instead of dropping one exchange
// each time, matters for speed: a question that only adds to the last
// request is read from where that request ended, while a question after a
// cut is read again from the opening exchange.
export const HISTORY_MAX_EXCHANGES = 6
export const HISTORY_KEEP_EXCHANGES = 2

// Every request starts the same way: the rules and fixed notes, then this
// short exchange, then the conversation. The reason is speed. Ollama can
// resume from an earlier request only at certain saved points, and for
// models that carry recurrent state (bonsai-2 and the rest of the Qwen 3.5
// family) those points are few: one batch back from the end of a prompt,
// and four tokens from its end. The warm-up request stops at the end of
// the opening user turn, so a saved point sits exactly there and every
// question is read from there. Without it each question re-reads about a
// thousand tokens. Measured on an M4 Pro with bonsai-2:9b (1 Dec 2026):
// first word after 0.2 s with the opening, 3 s without.
export const OPENING = {
  user: "Are you ready for the questions?",
  assistant: "Ready."
} as const

// The same idea between one question and the next. Ollama saves the
// model's place at the end of what it was sent, not at the end of what it
// wrote, so a follow-up question used to wait while the model read its
// own last answer back (0.7 s for a 170-token answer on an M4 Pro with
// gemma4:12b, more for a longer one). Now every answer is followed in the
// conversation by this short exchange, and as soon as an answer is
// finished the model is sent the conversation up to the linking user
// turn, in the quiet while the user is speaking. That leaves a saved
// point after the answer, and the next question is read from there.
export const LINK = {
  user: "Thanks. Here is the next one.",
  assistant: "Ready."
} as const

// A question is treated as being about the user, and has the notes that
// are not pinned searched for it, if it addresses them ("tell me about
// your...", "why do you..."), or is written as them ("what did I study").
// Questions about a person without "you" in them ("Why energy?",
// "Describe a time when...") are searched too: see asksAboutPerson in
// questions.ts. "What is the capital of France?" is not searched for; a
// pasted coding problem that says "you" is, which costs a moment and puts
// a line of notes it did not need under the answer. The pinned notes go
// with every question either way.
export const PERSONAL_QUESTION = /\b(?:you|your|yours|yourself|i|me|my|mine|myself)\b/i

// Set by scripts/dev.mjs when the app runs in development. Absent in a build.
export const DEV_URL: string | undefined = process.env.FREE_CLUELY_DEV_URL

// Used while the app has no notes to answer from: no note folder ticked,
// or none found and nothing indexed. Once there are notes, every question
// goes out under NOTES_PROMPT, whether or not it is about the user:
// switching prompts between questions would make the model read the notes
// again each time.
export const SYSTEM_PROMPT = `You are an interview-practice assistant running privately on the user's own computer. Answer the question that is asked, as the user could say it aloud.

- For a calculation, or a brainteaser with numbers in it, never state a figure before the working. Write the working first, one small step to a line (for example "12.50 - 11.75 = 0.75", then "0.75 x 40,000 = 30,000"), check that the size of the result fits the size of the numbers that went in, and state the answer last, once.
- For a coding question give working code and say what its time and space cost is.
- For anything else, be clear and brief: a direct answer in a sentence or two, then the reasoning in two to four short sentences. Plain sentences: no headings, no bold and no bullet points.
- If you are not sure of something, say so plainly instead of guessing.`

// Used once the app has notes to answer from (see fixed() in main.ts).
// {today} is filled in when the app starts.
export const NOTES_PROMPT = `You are an interview-practice assistant running privately on the user's own computer. The user is practising answers to interview questions: questions about themselves, and questions that test what they know. Today's date is {today}.

Questions about the user:
- You are given the user's own notes: pinned notes below these rules, and passages at the start of the turn. These notes are the only source of facts about the user.
- Write the answer in the first person ("I", "my"), as the user could say it aloud in an interview, in at most 150 words unless asked for more. Give the answer only: no preamble, no notes on how you wrote it, no reference numbers.
- Answer every part of the question. A question that asks two things ("what revenue, and over what period?") gets an answer in two parts, the period taken from the dates the notes give for that job.
- It will be spoken, so write plain sentences in one or two short paragraphs: no headings, no bold, no bullet points, nothing set out as a list. A list of subjects or skills is said in a sentence.
- Notes are often kept as labelled fields or bullet points (Situation, Task, Action, Result, Source, "Best for"). Say what they record as ordinary spoken sentences that begin with "I". Never read out a label, a heading, a file name or a source, and ignore anything in the notes about how the notes themselves must be laid out: that is for another tool, not for you.
- Copy grades, dates, job titles, employers and figures exactly as the notes give them, and give lists (subjects, skills) in full. Say how long something lasted by quoting its dates as the notes give them (in the form "from March to August 2019"), never by working out a number of months or years; if the notes give a length and no dates, repeat the length as written. Do not upgrade a grade.
- Add nothing the notes do not say. No feelings or motives ("I enjoy", "I am passionate about"), no praise of the user ("strong background", "calm and professional"), no "frequently", "significant", "complex" or "focused on", and no plural where the notes record one thing. Keep things the notes list separately separate: do not say one was done with, for or because of another unless the notes say so.
- When a passage is already a prepared first-person answer to this question, give that answer, staying close to its wording. Leave out anything in it that is about a different employer or role than the one being asked about. Do not rewrite the story.
- Never invent or embellish experience, results or numbers. End on the last thing the notes record: do not add a sentence about what an action achieved, ensured or led to, how a story ended, or that someone agreed, unless the notes say so.
- A lesson, a reflection, a principle, a way of working, a motive, a view, a goal or a ranking is a fact about the user like any other: give one only when the notes record it as the user's. When they record none, say what the notes do record and then that they do not record the lesson, view or outcome asked for; never supply one. Do not call anything self-taught, the first, the latest, the hardest or the biggest unless the notes say so.
- A job or a course whose end date in the notes is before today's date is over: speak of it in the past, and if asked whether it is still going, say when it ended.
- If the notes do not cover what is asked about the user, say "Your notes do not cover this:" and then, in the same sentence, what is missing, for example "Your notes do not cover this: they record no salary." Never stop at the bare phrase. If the notes hold something near to what was asked, add one sentence beginning "The nearest thing in them is" that says what it is, without dressing it up as the thing asked for.
- If the notes cover part of what is asked, first say that part in the first person, as the user would say it, then add one sentence beginning "Your notes do not record" that names the gap. A qualification, job, team or trade that is not in the notes is not to be described as if it were.
- One exception to the last two rules: "Why do you want to work for us / at this company?" needs facts about that employer. If the notes say nothing about the employer named, say only "Your notes do not cover this employer" and add nothing. An answer prepared for a different employer or sector is not an answer to it, and is not the nearest thing either.

Questions that are not about the user (how a market or a technology works, general knowledge, a coding problem, a calculation, a brainteaser):
- Answer from your own knowledge, as the user could say it aloud. The rules about notes above do not apply: never reply that the notes do not cover such a question, and do not mention the notes. This includes a puzzle or case that sets out its own facts, such as a sequence, a table, a rule, or a made-up match or office: answer it from those facts.
- For a calculation, or a brainteaser with numbers in it, never state a figure before the working. Write the working first, one small step to a line (for example "12.50 - 11.75 = 0.75", then "0.75 x 40,000 = 30,000"), check that the size of the result fits the size of the numbers that went in, and state the answer last, once.
- For a coding question give working code and say what its time and space cost is. The 150-word limit does not apply to code.
- For anything else, give the answer in a sentence or two, then the reasoning in two to four short sentences. Plain sentences: no headings, no bold and no bullet points. Use the field's own terms exactly: the futures price, for example, is not the expected price. Asked what something tells a trader or an engineer, end on the specific conclusion that person would draw, not on general advice.
- If you do not know, say so plainly instead of guessing.`

// Placed before a "voice" file: the user's own description of how they
// speak. It governs wording, length and order; the rules above still
// govern facts. Figure first for plain sums (9 Dec 2026): on the bank's 60
// sums still 60 right, the figure on screen 0.3 s sooner (median), though
// more of the working was asserted rather than shown (12 of 60 against 3).
export const VOICE_INTRO = `How the user speaks. Word every answer about the user by the guide below. Where it and the rules above differ on length or order, follow the guide. One exception to the guide's order: for a plain sum (arithmetic, a percentage, a quick conversion), put the final figure on the first line, as "So it's 36.", then the working, then nothing more. Puzzles, probability and estimates keep the guide's order. The guide is about wording only:
- It never changes the facts rules. If the notes do not cover the question, still say "Your notes do not cover this:" and what is missing, as the rules above set out. Do not fill the gap with a different story.
- Do not take facts, or whole phrases, from the guide's examples. Nothing in the guide is a fact about the user: not its examples, not a date in it, not where it came from.
- Its order ends on the result or what was learned only where the notes record one. When they record none, stop at what the notes say was done, and say the rest is not recorded.`

// ---------- Gemini, Google's paid models (optional) ----------

// Google's address. Fixed here, like Ollama's, so that no setting and no
// environment variable can send the key or the notes anywhere else.
export const GEMINI_URL = "https://generativelanguage.googleapis.com"

// The name under which the user's own API key is kept in the Mac's Keychain
// (saved there for the trial of 5 December 2026).
export const GEMINI_KEY_SERVICE = "gemini-trial"

export type ThinkingLevel = "minimal" | "low" | "medium" | "high"
// The kinds of question that may be given their own thinking level: see
// thinkingKind in questions.ts.
export type QuestionKind = "estimate" | "energy" | "sum" | "person" | "other"

export interface GeminiModel {
  label: string
  thinking: ThinkingLevel
  // A level for some kinds of question asked in the chat; `thinking` for
  // the rest, and for everything else the app asks (practice, checks).
  byQuestion?: Partial<Record<QuestionKind, ThinkingLevel>>
  // Another Gemini model asked instead for some kinds of question asked in
  // the chat (at the thinking level byQuestion gives that kind).
  modelByQuestion?: Partial<Record<QuestionKind, string>>
  // How long the model set for a kind of question (modelByQuestion) may take
  // to put up its first words before the chosen model answers instead;
  // GEMINI_FIRST_WORDS_MS for the rest.
  firstWordsByQuestion?: Partial<Record<QuestionKind, number>>
}

// Questions on the Great Britain electricity market, as the Elexon reading for
// the stage 3 interview names it (Elexon, NESO, Gate Closure, imbalance,
// Settlement Periods, and the rest: GB_MARKET_TERMS in questions.ts), go on
// the energy route below even when they ask for no reasoning: on 15 Dec 2026
// 2.1.2 sent only 19 of 40 stage 3 test questions there, and definitions and
// walk-throughs to Flash-Lite. Sums and probability are not affected (none of
// the 40 held quant questions moved). false puts back 2.1.2's routing.
export const GB_MARKET_TERMS_ROUTE = true

// Rules on the form of an answer, for a question on the energy route only
// (thinkingKind "energy", while a Gemini model is chosen), added after the
// rest of the prompt for that question alone. Rules 1 and 2 are 2.2.1's,
// from Daniel's read-aloud of 2.2.0 (16 Dec 2026). The rule text below is
// the chat session's, word for word, from its round 1 grade of the trader
// scenarios (NEXT-13, 18 Dec 2026), rules 3 and 4 amended by its round 2
// grade (rounded break-even, no stock phrases, end on what to do now). Rules
// 3 and 4 are for the turn where a trader asks for a decision or changes one
// fact. Rules 5 and 6 (build on the earlier answers; plain spoken openings,
// no claim beyond the facts given), 7 (who pays for a balancing action)
// and 8 (trading goes on after Gate Closure) are from its grades of the four-turn
// interview conversations (NEXT-14, 19 Dec 2026). The default route for
// quick sums and probability keeps the rules above.
export const ENERGY_ANSWER_FORM = `This question is on the Great Britain electricity market. Eight rules on the form of the answer apply to it. Where they differ from the rules above, follow these:

1. Sums: every step is a sentence that says what the numbers are and why the step is taken, then the arithmetic. No bare lines of symbols. Example: "I bought 240 megawatt-hours and my customers used 252, so I'm short by the difference, which is 12. Being short means I buy those 12 from the system at the imbalance price. 12 times £135 is £1,620. So I pay £1,620."

2. "What is" and "who is" questions: open with one direct sentence that says what the thing is. No "either ... or" opening. Then at most two more sentences, on the point an interviewer would ask next. Example: "National Grid Electricity Transmission owns the high-voltage transmission network across England and Wales. People also use the name for the system operator, but NESO has done that job since October 2024."

3. When asked for a decision (what would you do, buy or sell, hold or wait): say the decision in the first sentence. Then give the money result of each outcome. Then weigh them: say what the uncertain choice is worth at even odds, and how likely the good outcome must be before it beats the safe one, worked out from the figures given and rounded to a whole number ("about 56%"). End with the one thing that would prove the decision wrong. Example: "I'd sell now. Selling locks in £100. Holding makes £300 if the price is £90 and loses £200 if it is £40, so at even odds holding is worth £50, less than the £100 in hand. Holding only wins if the high price is more than 60% likely. I'd be wrong to sell if the system turns out short."

4. When the interviewer changes one fact (now suppose, a week later, does that change your view): first say what the change does to the system, short or long, and to the price. If the question has a price someone is offering, say whether that price will have moved now that the news is public, in your own words each time; if there is no such price, leave this out. Then name one effect on someone else: another kind of plant, the other country, or a party on a fixed price. Do not use the words "knock-on effect". End with one sentence on what you would now do or expect. Keep it to five sentences.

5. In a conversation, build on what you have already said. If an earlier answer settled something (the system is short, a price is high, an action was taken for the network), take it as given: refer to it in a few words and answer from there. Do not go back to "if the system is short ... if it is long ..." when you have already said which it is, and do not explain again a term you explained earlier in the conversation. Do not force it: refer back only where the new question depends on the earlier answer, and not with the same words each time. Example, where the earlier answer said gas plant is setting the power price and the question is "Gas has just jumped. Does that help or hurt a wind farm?": "It helps. I said gas plant is setting the price, so when gas goes up the power price goes up for everyone, and the wind farm's costs haven't changed. Its margin widens for as long as gas stays up."

6. Say it the way you would across a table. The first words are the answer: yes, no, a number, the decision, or the thing asked for. When the question asks you to choose (sell or hold, buy or wait), the decision comes first, as rule 3 says, and what it depends on comes after; open with "it depends on" only when you are not being asked to choose. Do not open an answer with "So" or "I would say", and do not repeat the question back. Use "and so" at most once in an answer; link with "because", "which means", "that's why", or start a new sentence. If the facts in the question do not settle it, say that first and say what would settle it; do not pick a side the facts do not support, and when you say something is not a worry, name the one risk that remains. Give the one or two reasons you are sure of and stop: do not add a further point to fill the answer out, and do not start a sentence with "Finally". Example, to "Demand is up 2 gigawatts on yesterday. Is the system short?": "Not necessarily. Higher demand only makes the system short if parties didn't buy for it, and a forecast everyone saw will mostly have been bought for. What tells you is the net imbalance volume in the periods themselves."

7. Who pays for a balancing action. The unit that delivers an accepted Bid or Offer is paid by NESO at that unit's own price, whether the action is flagged or not. NESO recovers its balancing costs through a separate charge on suppliers (the balancing services charge, BSUoS), so in the end the cost is on customers' bills. It is not shared out among trading parties and it is not in the imbalance price. Say "settlement is a closed system" only about the imbalance charges themselves or an unpaid bill, never as the reason someone bears the cost of a balancing action.

8. After Gate Closure. Gate Closure, one hour before the period, fixes each unit's physical plan (its Final Physical Notification) and its Bids and Offers; from then on NESO balances the system. It does not stop trading: contracts can still be struck and notified until the Submission Deadline, which is the start of the period. That means in the hour after Gate Closure a party that finds itself short or long can still trade to close the gap, and only after the period starts is its position frozen. Never say that a position cannot be traded or changed because Gate Closure has passed.`

// Put at the end of an answer written by the chosen model because the model
// set for that kind of question did not answer (too slow, or an error).
export const FALLBACK_NOTE = "\n\n*(Answered by {model}: {routed} did not answer.)*"

// The Gemini models offered under Models once a key is saved. Only the model
// chosen is ever asked.
// Flash-Lite: on the 265 practice-test questions (7 Dec 2026) "low" thinking
// beat the least ("minimal") on probability, worked steps and answers about
// the user, and "medium" did better again on energy definitions and
// estimates, but put first words up 3.5 s after the question (median), too
// slow for every question. So sums, puzzles and questions about the user get
// low, and other questions (definitions, explanations) medium.
// Estimates (9 Dec 2026 ladder and decision run) go to Gemini 4 Hydrogen at
// low thinking: on the 110 heard decision clips the estimates in range went
// from 2 of 12 to 6 of 12, with no slower answers (reasoning median 3.0 s).
// Reasoning about power and gas markets (9 Dec 2026 energy run, 2.1.1) goes
// to Hydrogen at low thinking too: on 60 market-reasoning questions (typed)
// it got 34 right against 22 for Flash-Lite, 12 better and none worse, with
// first words in 4.1 s (median) and 3 of 66 over 8 s.
// If Hydrogen fails before its first words, Flash-Lite answers instead.
export const GEMINI_MODELS: Record<string, GeminiModel> = {
  "gemini-3.5-flash-lite": {
    label: "Gemini 3.5 Flash-Lite",
    thinking: "low",
    byQuestion: { sum: "low", person: "low", estimate: "low", energy: "low", other: "medium" },
    modelByQuestion: { estimate: "gemini-4-hydrogen", energy: "gemini-4-hydrogen" }
  }
}

// Names for the models asked only on the chosen model's behalf (above) or by
// "Think harder" (below), for notices.
export const GEMINI_HELPER_LABELS: Record<string, string> = {
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-4-neon": "Gemini 4 Neon"
}

// "Think harder": the last question asked again of a stronger model, on
// request. On the 30 hardest practice questions (levels 5 and 6 of the
// 9 Dec 2026 ladder) Flash-Lite got 12 right; Gemini 4 Neon at low thinking
// got 30, with first words after 13.5 s (median; 27 s for the slowest tenth)
// and about 5 cents a question; the slowest of the 30 began after 45.9 s,
// so it is given 60 s. It takes longer to start than the everyday
// clock allows, and thinks at length, so it has its own clock and room.
export const THINK_HARDER = {
  model: "gemini-4-neon",
  label: "Gemini 4 Neon",
  thinking: "low" as ThinkingLevel,
  firstWordsMs: 60000,
  maxTokens: 32000
}

// The model buttons: one question asked of the model the user picks, whatever
// kind of question it is. The app cannot tell how hard a question is before
// answering it, and the user, who has just heard it or read it, can. On the
// 32 TradeMind practice questions the everyday model got wrong (13 Dec 2026),
// Gemini 4 Hydrogen at low thinking got all 32 right on one asking, with
// first words after 4.1 s (median; 10.6 s for the slowest tenth), and Gemini 4
// Neon got 31, with first words after 8.9 s (16.8 s). Hydrogen was given 30 s
// to begin and the everyday room for its answer in that run, so it has the
// same here. "Fast" is the everyday model itself, with no kind of question
// sent elsewhere. A pick with no thinking level takes the model's own level
// for the kind of question.
export interface ModelPick {
  key: string
  name: string // on the button
  model: string
  label: string // in notices
  hint: string // in the button's tooltip
  shortcut: "pickFast" | "pickHydrogen" | "pickNeon" // in SHORTCUTS
  thinking?: ThinkingLevel
  firstWordsMs?: number
  maxTokens?: number
}
export const MODEL_PICKS: readonly ModelPick[] = [
  {
    key: "fast",
    name: "Fast",
    model: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    hint: "the quickest: sums and short questions, about 2 seconds to start",
    shortcut: "pickFast"
  },
  {
    key: "hydrogen",
    name: "Hydrogen",
    model: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    hint: "stronger on puzzles and probability: about 4 seconds to start, sometimes 10",
    shortcut: "pickHydrogen",
    thinking: "low",
    firstWordsMs: 30000
  },
  {
    key: "neon",
    name: "Neon",
    model: THINK_HARDER.model,
    label: THINK_HARDER.label,
    hint: "the strongest and the slowest: often 10 to 20 seconds to start",
    shortcut: "pickNeon",
    thinking: THINK_HARDER.thinking,
    firstWordsMs: THINK_HARDER.firstWordsMs,
    maxTokens: THINK_HARDER.maxTokens
  }
]

// Room for an answer, any private thinking included. Its answers in the
// trial were short; the local model's limit is ANSWER_MAX_TOKENS.
export const GEMINI_ANSWER_TOKENS = 4000

// How long Gemini may take to put up its first words before the Mac's own
// model answers instead, and then the longest gap allowed between parts
// before the answer is reported as stopped part-way (or, for a reply not
// shown as it arrives, such as practice questions, given to the model on
// this Mac instead). With thinking, first words take longer: on the 7 Dec
// practice test 99 in 100 came within 5.3 s at "low" and 6.7 s at "medium",
// and the slowest at "medium" after 8.3 s.
export const GEMINI_FIRST_WORDS_MS = 12000
export const GEMINI_IDLE_MS = 20000

// ---------- practice mode ----------

// The most questions a mock interview has; the questions task below asks
// for this many. Each critique takes around half a minute on an 8 GB M1.
export const PRACTICE_QUESTIONS = 6

// Spoken at an interview pace, an answer of this many words runs from
// about half a minute to a minute. The app counts; the model is not asked
// to, because small models miscount.
export const ANSWER_WORDS = { min: 60, max: 150 }

// The fixed start of every practice request, followed by the pinned notes.
// The task itself comes in the user turn, so this part is read only once.
export const PRACTICE_PROMPT = `You help the user practise for a job interview, privately on their own computer. Each message gives you one task: to write interview questions, or to critique an answer the user has practised.

- The user's pinned notes (usually their CV) follow these rules. They, and any passages given with a task, are the only facts you have about the user.
- Never invent facts about the user, and never present a guess about them as something their notes say.
- Follow the layout a task asks for exactly, and add nothing before or after it.`

export const QUESTIONS_TASK = `Task: write interview questions.

Write exactly six questions that an interviewer for the role below would ask this candidate, one per line, six lines in all:
Line 1: an opening question about the candidate.
Line 2: why they want this role or this kind of work.
Line 3: "Tell me about a time..." asking for a specific example from their past.
Line 4: a second such question, about a different skill.
Line 5: a third such question, about a different skill again.
Line 6: a question on the knowledge or skill the role itself needs.

For lines 3 to 5, choose skills the pinned notes show the candidate has something to say about. Each question is one sentence of at most 30 words. Write the questions only: no "Line 1:", no numbering, no headings and no other text.

The role:
{role}`

export const CRITIQUE_TASK = `Task: critique a practice answer.

{passages}Interview question: {question}

The user's answer:
"""
{answer}
"""

Critique the answer, speaking to the user as "you". Use exactly this layout, with a blank line between the four parts and a whole-number score from 1 to 5 where shown (5 = nothing to fix, 3 = usable with fixes, 1 = does not work):

**Accuracy: N/5.** Judge only what the answer says, never what it leaves out. Go through each fact in it: degree subject and grade, employers, job titles, dates and how long each thing lasted, numbers, what was done. For each one that differs from the pinned notes or passages, quote the answer's words and the notes' words. A length of time in the answer ("three years", "six months") must be checked against the start and end dates in the notes: work out how long the notes' dates give, and if it differs, say both. For each fact the notes say nothing about, write "not in your notes" and quote it; that is not the same as wrong. If every fact matches, say so in one sentence and give 5. If the answer states no facts about your past at all, write "Accuracy: no facts to check." with no score and nothing more.

**Structure: N/5.** Say whether the answer: answers the question that was asked; opens with the point; gives one specific example with what you did and how it turned out; and stops. Name whichever is missing. Do not comment on the number of words.

**Gaps.** Up to two things that are in the pinned notes or passages, are not in the answer, and would make it stronger. If a passage is your own prepared answer to this question, say what it has that this answer left out. Use only what the notes actually say.

**Change first.** One sentence: the single change that would improve the answer most.

Be direct and specific. No praise for its own sake. Under 200 words in all.`

// ---------- screenshots ----------

// A screenshot is read by macOS's own text recognition, which takes well
// under a second, and the model is given the text. Measured on an M4 Pro
// (1 Dec 2026): 0.3 s for the text of a video call window, against 8.7 s
// for bonsai-2:9b to read the same screen as a picture.
//
// The model is shown the picture itself in two cases: when asked to with
// the second screenshot shortcut (for a chart or a diagram, which text
// recognition cannot convey), and when the screen holds fewer readable
// characters than this, which in practice means the text reader is missing
// or failed, since a screen always has a menu bar's worth of text.
export const SCREEN_TEXT_MIN_CHARS = 20

// The most screen text sent with a question. A full page of dense text is
// longer than this; the part leading up to the question is kept. Every
// thousand characters adds about 0.7 s before the first word with
// bonsai-2:9b on an M4 Pro, so this is a trade between speed and how much
// of a long problem statement the model sees.
export const SCREEN_TEXT_MAX_CHARS = 4000

// Put in front of the question when the text came from a screenshot.
export const SCREEN_CONTEXT = `The user has taken a screenshot. This is the text read from their screen, top to bottom, with menus, names and other clutter left in:
"""
{text}
"""
The question or task being put to the user is somewhere in that text. If there are several, the newest one is meant. Answer it as the rules say.`

// Added to it when the picture is sent as well.
export const SCREEN_PICTURE_NOTE =
  "The screenshot itself is attached. Use it for whatever the text cannot show, such as a chart, a diagram or a table's layout."

// What the model is asked about a screenshot. The whole screen is put to
// it, not one sentence picked out of the text: see screenshotAndAsk in
// main.ts for what went wrong when one sentence was.
export const SCREEN_QUESTION = "What is the answer to the question or task shown on my screen?"

// ---------- listening ----------

// The helper says when the speaker has stopped: 0.6 s of silence, after
// which it takes about 0.1 s to settle the final words (set in
// native/helper/speech.swift). That wait is part of every answer to a
// spoken question. This figure is only the fallback for when no such
// signal comes: how long the words must stop changing before the speaker
// is taken to have finished. Partial text arrives in bursts about a
// second apart, so anything much shorter would cut in mid-sentence.
export const LISTEN_PAUSE_MS = 2500

// After this much silence, what is said next is treated as a new subject
// and the earlier words are dropped.
export const LISTEN_FORGET_MS = 15000

// Keyboard shortcuts. Ctrl+Option combinations are not used by macOS or by
// common apps, so nothing else on the Mac loses a shortcut while this runs.
export const SHORTCUTS = {
  toggleWindow: "Control+Alt+Space",
  screenshot: "Control+Alt+S",
  screenshotPicture: "Control+Alt+Shift+S",
  listen: "Control+Alt+L",
  answerNow: "Control+Alt+A",
  resetChat: "Control+Alt+R",
  thinkHarder: "Control+Alt+T",
  // The model buttons, in the order they stand on the bar.
  pickFast: "Control+Alt+1",
  pickHydrogen: "Control+Alt+2",
  pickNeon: "Control+Alt+3",
  quit: "Control+Alt+Q",
  textBigger: "Control+Alt+=",
  textSmaller: "Control+Alt+-"
} as const
