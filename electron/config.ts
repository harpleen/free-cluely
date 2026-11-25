// Every fixed value the main process uses, in one place.

// Ollama on this machine. Deliberately not configurable: the app must never
// send a prompt or a screenshot anywhere else.
export const OLLAMA_URL = "http://127.0.0.1:11434"

// Used until another installed model is picked in the Models panel.
export const DEFAULT_MODEL = "gemma3:4b"

// Set by scripts/dev.mjs when the app runs in development. Absent in a build.
export const DEV_URL: string | undefined = process.env.FREE_CLUELY_DEV_URL

export const SYSTEM_PROMPT = `You are an interview-practice assistant running privately on the user's own computer.

- Answer the question that is asked or shown. If it arrives as a screenshot, restate the question in one line first, then answer it.
- Be clear and brief: a direct answer, then the reasoning in a few short points.
- For coding questions, give working code and say what its time and space cost is.
- If you cannot read the screenshot or are not sure of something, say so plainly instead of guessing.
- Never invent facts about the user's own background or experience.`

// Keyboard shortcuts. Ctrl+Option combinations are not used by macOS or by
// common apps, so nothing else on the Mac loses a shortcut while this runs.
export const SHORTCUTS = {
  toggleWindow: "Control+Alt+Space",
  screenshot: "Control+Alt+S",
  resetChat: "Control+Alt+R",
  quit: "Control+Alt+Q"
} as const
