import os from "node:os"
import path from "node:path"

// Every fixed value the main process uses, in one place.

// Ollama on this machine. Deliberately not configurable: the app must never
// send a prompt, a screenshot or a note anywhere else.
export const OLLAMA_URL = "http://127.0.0.1:11434"

// Used until another installed model is picked in the Models panel. Chosen
// by test on an 8 GB M1: on ten questions about the user it made no errors
// against the notes, where gemma3:4b made several. See README.
export const DEFAULT_MODEL = "bonsai-2:9b"

// Turns text into vectors for searching the notes.
export const EMBED_MODEL = "nomic-embed-text"

// The Obsidian vault. The app only ever reads from it.
export const VAULT_DIR = path.join(os.homedir(), "Documents", "Notes")

// Vault folders indexed until others are ticked in the Notes panel. A
// folder means the files directly inside it, not its subfolders.
export const DEFAULT_FOLDERS = ["Career"]

// How many searched passages are given to the model with a question, on
// top of the pinned files. Each one adds about a second before the first
// word on an 8 GB M1, which reads roughly 250 tokens a second.
export const RETRIEVE_COUNT = 3

// A question is treated as being about the user, and gets their notes, only
// if it addresses them ("tell me about your...", "why do you...") or is
// written as them ("what did I study"). "What is the capital of France?"
// and a pasted coding problem get no notes.
export const PERSONAL_QUESTION = /\b(you|your|yours|yourself|i|me|my|mine|myself)\b/i

// Set by scripts/dev.mjs when the app runs in development. Absent in a build.
export const DEV_URL: string | undefined = process.env.FREE_CLUELY_DEV_URL

// Used when a question comes with no notes: general knowledge, coding.
export const SYSTEM_PROMPT = `You are an interview-practice assistant running privately on the user's own computer.

- Answer the question that is asked. Be clear and brief: a direct answer, then the reasoning in a few short points.
- For coding questions, give working code and say what its time and space cost is.
- If you are not sure of something, say so plainly instead of guessing.`

// Used instead when the user's notes are sent with the question.
export const NOTES_PROMPT = `You are an interview-practice assistant running privately on the user's own computer. The user is practising answers about themselves.

- You are given the user's own notes: pinned notes below these rules, and passages at the start of the turn. These notes are the only source of facts about the user.
- Write the answer in the first person, as the user could say it aloud in an interview, in at most 150 words unless asked for more. Give the answer only: no preamble, no notes on how you wrote it, no reference numbers.
- Copy grades, dates, job titles, employers and figures exactly as the notes give them, and give lists (subjects, skills) in full. Say how long something lasted only by quoting its dates, for example "from June to September 2026". Do not upgrade a grade or add adjectives the notes do not use.
- When a passage is already a prepared first-person answer to this question, give that answer, staying close to its wording. Leave out anything in it that is about a different employer or role than the one being asked about. Do not rewrite the story.
- Never invent or embellish experience, results or numbers. In particular, do not state how a story ended, or that someone agreed, unless the notes say so; end at the last thing the notes do say.
- If the notes do not cover what is asked, say "Your notes do not cover this" and name what is missing. If they cover part of it, answer that part and name the gap.
- "Why do you want to work for us / at this company?" needs facts about that employer. If the notes say nothing about the employer named, say "Your notes do not cover this employer" and stop. An answer prepared for a different employer or sector is not an answer to it.
- If the question turns out not to be about the user (a coding problem, general knowledge), just answer it and do not mention the notes.`

// Placed before a "voice" file: the user's own description of how they
// speak. It governs wording, length and order; the rules above still
// govern facts.
export const VOICE_INTRO = `How the user speaks. Word every answer about the user by the guide below. Where it and the rules above differ on length or order, follow the guide. The guide is about wording only:
- It never changes the facts rules. If the notes do not cover the question, still say "Your notes do not cover this" and name what is missing, in one plain sentence. Do not fill the gap with a different story.
- Do not take facts, or whole phrases, from the guide's examples.`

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

// Used to read the question out of a screenshot before searching the notes.
export const TRANSCRIBE_PROMPT =
  "Copy out the question shown in this screenshot, with any code or details needed to answer it. Reply with that text only, no commentary. If there is no question, describe in one sentence what the screenshot shows."

// Keyboard shortcuts. Ctrl+Option combinations are not used by macOS or by
// common apps, so nothing else on the Mac loses a shortcut while this runs.
export const SHORTCUTS = {
  toggleWindow: "Control+Alt+Space",
  screenshot: "Control+Alt+S",
  resetChat: "Control+Alt+R",
  quit: "Control+Alt+Q"
} as const
