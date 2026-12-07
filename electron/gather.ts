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
}

// What one question adds to the fixed notes: the passages found for it,
// and the list of notes the answer rests on, shown under the answer.
export interface Gathered {
  passages?: string
  sources: Source[]
}

const title = (file: string) => path.basename(file, path.extname(file))

// The pinned files that are sent whole with every request. A pinned file
// too long to fit with the others is not among them; it is searched
// instead.
export function pinnedSent(notes: NotesIndex, files: NoteFiles): string[] {
  return notes.pinnedText(files.pinned, PINNED_MAX_CHARS).map((p) => p.file)
}

// Pinned and voice files that are too long to send whole, for telling the
// user.
export function leftOut(notes: NotesIndex, files: NoteFiles): { pinned: string[]; voice: string[] } {
  return { pinned: notes.tooLong(files.pinned, PINNED_MAX_CHARS), voice: notes.tooLong(files.voice, VOICE_MAX_CHARS) }
}

// The parts of the notes that go with every request: the voice file(s)
// and the pinned file(s), as text.
export function fixedNotes(notes: NotesIndex, files: NoteFiles): FixedNotes {
  const whole = notes.pinnedText(files.pinned, PINNED_MAX_CHARS)
  const style = notes.pinnedText(files.voice, VOICE_MAX_CHARS)
  return {
    voice: style.length ? style.map((s) => s.text).join("\n\n") : undefined,
    pinned: whole.length
      ? "The user's pinned notes:\n\n" + whole.map((p) => `--- ${title(p.file)} ---\n${p.text}`).join("\n\n")
      : undefined,
    any: notes.stats().chunks > 0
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
      hits.map((h) => `--- ${title(h.file)}${h.heading ? " - " + h.heading : ""} ---\n${h.text}`).join("\n\n")
    : undefined
  return { passages, sources }
}
