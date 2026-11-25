// The functions electron/preload.ts exposes to the page as window.api.

export interface ChatMessage {
  id: string
  role: "user" | "assistant" | "notice"
  text: string
  preview?: string
  pending?: boolean
  failed?: boolean
}

export interface ModelState {
  running: boolean
  installed: string[]
  current: string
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
      resizeWindow: (size: { width: number; height: number }) => Promise<void>
      getShortcuts: () => Promise<Shortcuts>
      quit: () => Promise<void>

      onMessage: (cb: (message: ChatMessage) => void) => Unsubscribe
      onChunk: (cb: (chunk: { id: string; piece: string }) => void) => Unsubscribe
      onDone: (cb: (done: { id: string }) => void) => Unsubscribe
      onError: (cb: (failure: { id: string; error: string }) => void) => Unsubscribe
      onNotice: (cb: (text: string) => void) => Unsubscribe
      onReset: (cb: () => void) => Unsubscribe
    }
  }
}
