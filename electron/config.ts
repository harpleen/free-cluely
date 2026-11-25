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
