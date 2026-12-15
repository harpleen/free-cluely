import path from "node:path"

import { PERSONAL_QUESTION, PINNED_MAX_CHARS, RETRIEVE_COUNT, VOICE_MAX_CHARS } from "./config"
import type { NotesIndex } from "./NotesIndex"
import type { FixedNotes } from "./OllamaClient"
import { asksAboutPerson } from "./questions"

// What the model is given from the user's own files. Kept apart from the
// main process so that scripts/bench.mjs times exactly what the app sends.

export interface Source {
  file: string
  heading: string
  pinned: boolean
}

// The files the user marked in the Notes panel, as vault-relative paths.
export interface NoteFiles {
  pinned: string[] // sent in full with every request
  voice: string[] // how the user speaks: rules for wording, never facts
  // The most the pinned files may take: PINNED_MAX_CHARS unless a Gemini model
  // is chosen (PINNED_MAX_CHARS_GEMINI). Set by main.noteFiles.
  cap?: number
}

// What one question adds to the fixed notes: the passages found for it,
// and the list of notes the answer rests on, shown under the answer.
export interface Gathered {
  passages?: string
  sources: Source[]
}

const title = (file: string) => path.basename(file, path.extname(file))

// A section of a voice file that is a worked example ("Example: an answer
// about himself, in his voice"), known by the last part of its heading.
// It is never sent. Told not to take facts from it, Gemini 3.5 Flash-Lite
// still gave the example's facts as the user's own, nearly word for word,
// in at least 9 of the 48 answers about the user found inventing something
// in the practice-test baseline (7 Dec 2026). A voice file is for wording,
// and its rules carry that without an example answer.
export function isExampleHeading(heading: string): boolean {
  return /\bexamples?\b/i.test(heading.split(" > ").pop() ?? "")
}

// A field in the notes that holds no fact about the user yet: a space left
// for them to fill in ("Reflection: To be written by you.") or a line
// suggested for them to confirm ("Reflection: Suggested, confirm in your
// own words: ..."). The model gave both as the user's own lessons (6 of
// those 48), so the suggestion is never sent: the field says instead that
// nothing is recorded, which is what the answer has to say.
const FIELD = /^(\s*(?:[-*]\s+)?(?:\*\*[^*\n]{1,60}:\*\*|\*\*[^*\n]{1,60}\*\*:|[A-Z][\w ()/&'-]{0,60}:))[ \t]*(.+)$/
const SUGGESTED = /^(?:suggested|suggestion|draft|proposed)\s*[,:;.(-].*\bconfirm/i
const UNWRITTEN = /^(?:to be (?:written|confirmed|added|filled in|decided)|tbc\b|tbd\b|todo\b|\[(?:to do|todo|tbc)\])/i

export function withoutDrafts(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const field = FIELD.exec(line)
      if (!field) return line
      const value = field[2].trim()
      if (SUGGESTED.test(value)) return `${field[1]} Not recorded: the notes hold only a suggestion the user has not confirmed.`
      if (UNWRITTEN.test(value)) return `${field[1]} Not recorded: the user has not written it.`
      return line
    })
    .join("\n")
}

// The pinned files that are sent whole with every request. A pinned file
// too long to fit with the others is not among them; it is searched
// instead.
export function pinnedSent(notes: NotesIndex, files: NoteFiles): string[] {
  return notes.pinnedText(files.pinned, files.cap ?? PINNED_MAX_CHARS).map((p) => p.file)
}

// Pinned and voice files that are too long to send whole, for telling the
// user.
export function leftOut(notes: NotesIndex, files: NoteFiles): { pinned: string[]; voice: string[] } {
  return {
    pinned: notes.tooLong(files.pinned, files.cap ?? PINNED_MAX_CHARS),
    voice: notes.tooLong(files.voice, VOICE_MAX_CHARS, isExampleHeading)
  }
}

// The parts of the notes that go with every request: the voice file(s),
// without their worked examples, and the pinned file(s), with the fields
// that record nothing yet said to record nothing.
export function fixedNotes(notes: NotesIndex, files: NoteFiles): FixedNotes {
  const whole = notes.pinnedText(files.pinned, files.cap ?? PINNED_MAX_CHARS)
  const style = notes.pinnedText(files.voice, VOICE_MAX_CHARS, isExampleHeading)
  const block = (parts: { file: string; text: string }[]) =>
    parts.length
      ? "The user's pinned notes:\n\n" + parts.map((p) => `--- ${title(p.file)} ---\n${withoutDrafts(p.text)}`).join("\n\n")
      : undefined
  // With Gemini's larger cap, the model on this Mac still gets only what fits
  // its own (used when it stands in, and to read the notes ahead).
  const local = files.cap !== undefined && files.cap > PINNED_MAX_CHARS ? notes.pinnedText(files.pinned, PINNED_MAX_CHARS) : null
  return {
    voice: style.length ? style.map((s) => s.text).join("\n\n") : undefined,
    pinned: block(whole),
    ...(local ? { pinnedLocal: block(local) ?? "" } : {}),
    // A Voice or pinned file kept as text only (not searchable) still counts.
    any: notes.stats().chunks > 0 || whole.length > 0 || style.length > 0
  }
}

// What a question about the user is answered from, beyond the fixed
// notes: the best-matching passages from the files that are not sent
// whole. Null when the question is not about the user, or when there are
// no notes for it. A voice file is rules for wording, not facts: it is
// never searched and never listed as a source.
export async function gatherNotes(notes: NotesIndex, files: NoteFiles, question: string): Promise<Gathered | null> {
  if (!PERSONAL_QUESTION.test(question) && !asksAboutPerson(question)) return null
  const sent = pinnedSent(notes, files)
  const hits = await notes.search(question, RETRIEVE_COUNT, [...sent, ...files.voice])
  if (sent.length === 0 && hits.length === 0) return null

  const sources: Source[] = [
    ...sent.map((file) => ({ file, heading: "", pinned: true })),
    ...hits.map((h) => ({ file: h.file, heading: h.heading, pinned: false }))
  ]
  const passages = hits.length
    ? "Passages from the user's notes that may be relevant:\n\n" +
      hits.map((h) => `--- ${title(h.file)}${h.heading ? " - " + h.heading : ""} ---\n${withoutDrafts(h.text)}`).join("\n\n")
    : undefined
  return { passages, sources }
}
