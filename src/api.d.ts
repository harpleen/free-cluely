// The functions electron/preload.ts exposes to the page as window.api.

export interface Source {
  file: string // path relative to the vault
  heading: string
  pinned: boolean
}

export interface ChatMessage {
  id: string
  role: "user" | "assistant" | "notice"
  text: string
  preview?: string
  pending?: boolean
  failed?: boolean
  error?: string // why an answer failed part-way; what it had written stays
  stopped?: boolean // an answer cut short because a newer question came in
  sources?: Source[]
  heard?: boolean // a question heard on the call, not typed
  forHeard?: boolean // an answer to such a question; typing a question of your own stops it
  checking?: boolean // a program is being written and run to check the answer
}

// Listening to the sound this Mac is playing, such as a video call.
export interface ListenState {
  on: boolean
  starting: boolean
  auto: boolean // answer each question as soon as it has been asked
  heard: string // the last words heard
  error: string | null
}

export interface ModelState {
  running: boolean
  installed: string[] // the models on this Mac
  gemini: { name: string; label: string }[] // Gemini's, listed once a key is saved
  current: string
  local: string // the one on this Mac: the current model, or Gemini's stand-in
}

export interface NotesState {
  vault: string // the notes folder, an absolute path
  // Whether the folder can be read: macOS keeps Documents, Desktop and
  // Downloads closed to an app until the user says yes to its question.
  access: "checking" | "ok" | "not-allowed" | "missing"
  index: { dir: string; files: number; chunks: number; updated: string | null }
  working: boolean
  // `missing` is true for a ticked folder, or a file marked Pin or Voice,
  // that is no longer there. It is listed so that its mark can be taken off.
  folders: { path: string; files: number; selected: boolean; missing: boolean }[]
  files: {
    path: string
    passages: number
    included: boolean
    pinned: boolean
    voice: boolean
    tooLong: boolean // marked Pin or Voice but too long to send whole
    overSize: boolean // over 2 MB, so never read; listed so that it can be left out
    missing: boolean
  }[]
}

export interface PracticeTurn {
  question: string
  answer: string // "" when skipped
  critique: string
  sources: string[]
  standIn?: string // said when the model on this Mac wrote the critique for Gemini
  model?: string // the model chosen when it was critiqued
}

export interface PracticeState {
  stage: "idle" | "preparing" | "question" | "critiquing" | "reviewed" | "finished"
  role: string
  questions: string[]
  index: number
  turns: PracticeTurn[]
  file: string | null
  error: string | null
  standIn: string | null // the same, for the questions
}

// A model button: one question asked of the model picked.
export interface ModelPickInfo {
  key: string
  name: string // on the button
  label: string // the model's full name
  hint: string
  shortcut: "pickFast" | "pickHydrogen" | "pickNeon"
}

export interface Shortcuts {
  toggleWindow: string
  screenshot: string
  screenshotPicture: string
  listen: string
  answerNow: string
  resetChat: string
  thinkHarder: string
  pickFast: string
  pickHydrogen: string
  pickNeon: string
  quit: string
  textBigger: string
  textSmaller: string
}

type Unsubscribe = () => void

declare global {
  interface Window {
    api: {
      sendChat: (text: string) => Promise<void>
      resetChat: () => Promise<void>
      thinkHarder: () => Promise<void>
      // A model button: asks `typed` if given, else what was just heard, else
      // the question being answered or the last one answered, of that model.
      askWith: (key: string, typed?: string) => Promise<void>
      getPicks: () => Promise<ModelPickInfo[]>
      // A model button's shortcut was pressed.
      onPick: (cb: (key: string) => void) => Unsubscribe
      getModels: () => Promise<ModelState>
      setModel: (name: string) => Promise<{ ok: boolean; error?: string }>
      getNotes: () => Promise<NotesState>
      setNoteFolder: (change: { path: string; selected: boolean }) => Promise<void>
      setNoteFile: (change: { path: string; included?: boolean; pinned?: boolean; voice?: boolean }) => Promise<void>
      reindexNotes: (full: boolean) => Promise<void>
      // Opens a folder picker. Resolves true when a new vault was chosen,
      // after which the app restarts.
      chooseVault: () => Promise<boolean>
      // An edge of the window dragged: where the pointer is on the screen.
      dragEdge: (drag: {
        phase: "start" | "move" | "end"
        edge: "left" | "right" | "bottom" | "bottom-left" | "bottom-right"
        x: number
        y: number
      }) => Promise<void>
      // Text size, as a percentage of the normal size.
      getTextSize: () => Promise<number>
      stepTextSize: (step: 1 | -1) => Promise<number>
      onTextSize: (cb: (size: number) => void) => Unsubscribe
      getPractice: () => Promise<PracticeState>
      startPractice: (role: string) => Promise<string | null>
      answerPractice: (text: string) => Promise<string | null>
      skipPractice: () => Promise<void>
      nextPractice: () => Promise<void>
      endPractice: () => Promise<void>
      closePractice: () => Promise<void>
      revealPractice: () => Promise<void>
      onPractice: (cb: (state: PracticeState) => void) => Unsubscribe
      getListening: () => Promise<ListenState>
      toggleListening: () => Promise<void>
      setListenAuto: (on: boolean) => Promise<void>
      answerNow: () => Promise<void>
      onListening: (cb: (state: ListenState) => void) => Unsubscribe
      getShortcuts: () => Promise<Shortcuts>
      ready: () => Promise<void> // the page is listening: send any notices held back for it
      quit: () => Promise<void>

      onMessage: (cb: (message: ChatMessage) => void) => Unsubscribe
      onChunk: (cb: (chunk: { id: string; piece: string }) => void) => Unsubscribe
      onDone: (cb: (done: { id: string; stopped?: boolean }) => void) => Unsubscribe
      onError: (cb: (failure: { id: string; error: string }) => void) => Unsubscribe
      onNotice: (cb: (text: string) => void) => Unsubscribe
      onReset: (cb: () => void) => Unsubscribe
      onSources: (cb: (found: { id: string; sources: Source[] }) => void) => Unsubscribe
      onCheck: (cb: (check: { id: string; running: boolean; note?: string | null }) => void) => Unsubscribe
      onNotesProgress: (cb: (progress: { done: number; total: number; file: string }) => void) => Unsubscribe
      onNotesChanged: (cb: () => void) => Unsubscribe
    }
  }
}
