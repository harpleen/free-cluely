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
  sources?: Source[]
}

export interface ModelState {
  running: boolean
  installed: string[]
  current: string
}

export interface NotesState {
  vault: string
  index: { dir: string; files: number; chunks: number; updated: string | null }
  working: boolean
  folders: { path: string; files: number; selected: boolean }[]
  files: { path: string; passages: number; included: boolean; pinned: boolean; voice: boolean }[]
}

export interface PracticeTurn {
  question: string
  answer: string // "" when skipped
  critique: string
  sources: string[]
}

export interface PracticeState {
  stage: "idle" | "preparing" | "question" | "critiquing" | "reviewed" | "finished"
  role: string
  questions: string[]
  index: number
  turns: PracticeTurn[]
  file: string | null
  error: string | null
}

export interface Shortcuts {
  toggleWindow: string
  screenshot: string
  resetChat: string
  quit: string
}

type Unsubscribe = () => void

declare global {
  interface Window {
    api: {
      sendChat: (text: string) => Promise<void>
      resetChat: () => Promise<void>
      getModels: () => Promise<ModelState>
      setModel: (name: string) => Promise<{ ok: boolean; error?: string }>
      getNotes: () => Promise<NotesState>
      setNoteFolder: (change: { path: string; selected: boolean }) => Promise<void>
      setNoteFile: (change: { path: string; included?: boolean; pinned?: boolean; voice?: boolean }) => Promise<void>
      reindexNotes: (full: boolean) => Promise<void>
      resizeWindow: (size: { width: number; height: number }) => Promise<void>
      getPractice: () => Promise<PracticeState>
      startPractice: (role: string) => Promise<string | null>
      answerPractice: (text: string) => Promise<string | null>
      skipPractice: () => Promise<void>
      nextPractice: () => Promise<void>
      endPractice: () => Promise<void>
      closePractice: () => Promise<void>
      revealPractice: () => Promise<void>
      onPractice: (cb: (state: PracticeState) => void) => Unsubscribe
      getShortcuts: () => Promise<Shortcuts>
      quit: () => Promise<void>

      onMessage: (cb: (message: ChatMessage) => void) => Unsubscribe
      onChunk: (cb: (chunk: { id: string; piece: string }) => void) => Unsubscribe
      onDone: (cb: (done: { id: string }) => void) => Unsubscribe
      onError: (cb: (failure: { id: string; error: string }) => void) => Unsubscribe
      onNotice: (cb: (text: string) => void) => Unsubscribe
      onReset: (cb: () => void) => Unsubscribe
      onUpdate: (cb: (update: { id: string; text: string }) => void) => Unsubscribe
      onSources: (cb: (found: { id: string; sources: Source[] }) => void) => Unsubscribe
      onNotesProgress: (cb: (progress: { done: number; total: number; file: string }) => void) => Unsubscribe
      onNotesChanged: (cb: () => void) => Unsubscribe
    }
  }
}
