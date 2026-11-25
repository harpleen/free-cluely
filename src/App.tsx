import { useEffect, useRef, useState } from "react"
import Markdown from "react-markdown"
import type { ChatMessage, ModelState, NotesState, Shortcuts, Source } from "./api"
import Practice from "./Practice"

// "Career/My CV.docx" -> "My CV"
const fileTitle = (file: string) => file.split("/").pop()!.replace(/\.[^.]+$/, "")

// One line per note used: "My CV (whole file)", "Interview stories: Leading".
function sourceLabel(source: Source): string {
  if (source.pinned) return `${fileTitle(source.file)} (whole file)`
  const heading = source.heading.split(" > ").pop()
  return heading ? `${fileTitle(source.file)}: ${heading}` : fileTitle(source.file)
}

// "Control+Alt+S" -> "⌃⌥S", the way macOS writes shortcuts.
function keys(shortcut: string | undefined): string {
  if (!shortcut) return ""
  return shortcut
    .replace("Control+", "⌃")
    .replace("Alt+", "⌥")
    .replace("Shift+", "⇧")
    .replace("Command+", "⌘")
}

const barButton =
  "bg-white/10 hover:bg-white/20 transition-colors rounded-md px-2 py-1 text-[11px] leading-none text-white/80"

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState("")
  const [shortcuts, setShortcuts] = useState<Shortcuts>()
  const [models, setModels] = useState<ModelState>()
  const [showModels, setShowModels] = useState(false)
  const [notes, setNotes] = useState<NotesState>()
  const [showNotes, setShowNotes] = useState(false)
  const [progress, setProgress] = useState("")
  const [practising, setPractising] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const busy = messages.some((m) => m.pending)

  const refreshModels = () => window.api.getModels().then(setModels)
  const refreshNotes = () => window.api.getNotes().then(setNotes)

  // Load the shortcuts, models and notes once, and listen for events.
  useEffect(() => {
    window.api.getShortcuts().then(setShortcuts)
    refreshModels()
    refreshNotes()

    const update = (id: string, change: (m: ChatMessage) => ChatMessage) =>
      setMessages((all) => all.map((m) => (m.id === id ? change(m) : m)))

    const stop = [
      window.api.onMessage((message) => setMessages((all) => [...all, message])),
      window.api.onChunk(({ id, piece }) => update(id, (m) => ({ ...m, text: m.text + piece }))),
      window.api.onDone(({ id }) => update(id, (m) => ({ ...m, pending: false }))),
      window.api.onError(({ id, error }) =>
        update(id, (m) => ({ ...m, pending: false, failed: true, text: error }))
      ),
      window.api.onNotice((text) =>
        setMessages((all) => [...all, { id: crypto.randomUUID(), role: "notice", text }])
      ),
      window.api.onReset(() => {
        setMessages([])
        refreshModels()
      }),
      window.api.onUpdate(({ id, text }) => update(id, (m) => ({ ...m, text }))),
      window.api.onSources(({ id, sources }) => update(id, (m) => ({ ...m, sources }))),
      window.api.onNotesProgress(({ done, total, file }) =>
        setProgress(done < total ? `Indexing ${done + 1} of ${total}: ${fileTitle(file)}` : "")
      ),
      window.api.onNotesChanged(() => {
        setProgress("")
        refreshNotes()
      })
    ]
    return () => stop.forEach((off) => off())
  }, [])

  // The window is frameless and sized to its content, so tell the main
  // process whenever the content's height changes.
  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const report = () =>
      window.api.resizeWindow({ width: element.scrollWidth, height: element.scrollHeight })
    const observer = new ResizeObserver(report)
    observer.observe(element)
    report()
    return () => observer.disconnect()
  }, [])

  // Keep the newest text in view while a reply streams in.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages])

  const send = () => {
    const text = input.trim()
    if (!text || busy) return
    setInput("")
    window.api.sendChat(text)
    inputRef.current?.focus()
  }

  const chooseModel = async (name: string) => {
    const result = await window.api.setModel(name)
    if (!result.ok && result.error) {
      setMessages((all) => [...all, { id: crypto.randomUUID(), role: "notice", text: result.error! }])
    }
    refreshModels()
  }

  return (
    <div ref={containerRef} className="select-none px-2 py-1">
      {/* Bar */}
      <div className="text-xs text-white/90 liquid-glass-bar py-1 px-3 flex items-center gap-3 draggable-area">
        <span className="text-[11px] leading-none whitespace-nowrap">
          Show/Hide <span className="text-white/60">{keys(shortcuts?.toggleWindow)}</span>
        </span>
        <span className="text-[11px] leading-none whitespace-nowrap">
          Screenshot <span className="text-white/60">{keys(shortcuts?.screenshot)}</span>
        </span>
        <span className="flex-1" />
        <button
          className={`${barButton} ${practising ? "bg-white/30 text-white" : ""}`}
          type="button"
          title="A mock interview: questions one at a time, your answers checked against your notes"
          onClick={() => {
            // Leaving practice between sessions hands the model back to the chat.
            if (practising) window.api.closePractice()
            setPractising(!practising)
          }}
        >
          {practising ? "Chat" : "Practice"}
        </button>
        <button className={barButton} type="button" onClick={() => { setShowNotes(!showNotes); setShowModels(false); refreshNotes() }}>
          Notes
        </button>
        <button className={barButton} type="button" onClick={() => { setShowModels(!showModels); setShowNotes(false); refreshModels() }}>
          Models
        </button>
        <button className={barButton} type="button" title={keys(shortcuts?.resetChat)} onClick={() => window.api.resetChat()}>
          Reset
        </button>
        <button
          className={`${barButton} text-red-300 hover:text-red-200`}
          type="button"
          title={keys(shortcuts?.quit)}
          onClick={() => window.api.quit()}
        >
          Quit
        </button>
      </div>

      {/* Model picker */}
      {showModels && models && (
        <div className="mt-2 p-3 liquid-glass chat-container text-xs text-gray-800 space-y-2">
          {!models.running ? (
            <div>
              Ollama is not running. Open the Ollama app, or run <code>ollama serve</code> in a
              terminal, then press Models again.
            </div>
          ) : models.installed.length === 0 ? (
            <div>
              Ollama is running but has no models. Run <code>ollama pull {models.current}</code> in
              a terminal.
            </div>
          ) : (
            <>
              <div className="font-semibold">Model (local, through Ollama)</div>
              <select
                className="w-full px-2 py-1.5 bg-white/60 border border-white/60 rounded"
                value={models.installed.includes(models.current) ? models.current : ""}
                disabled={busy}
                onChange={(e) => chooseModel(e.target.value)}
              >
                {!models.installed.includes(models.current) && (
                  <option value="">{models.current} (not installed)</option>
                )}
                {models.installed.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <div className="text-gray-600">Changing the model starts a new chat.</div>
            </>
          )}
        </div>
      )}

      {/* Notes: which vault folders and files the answers may draw on */}
      {showNotes && notes && (
        <div className="mt-2 p-3 liquid-glass chat-container text-xs text-gray-800 space-y-2">
          <div className="flex items-center gap-2">
            <div className="font-semibold flex-1">
              Your notes: {notes.index.files} files, {notes.index.chunks} passages
            </div>
            <button
              type="button"
              className="px-2 py-1 rounded bg-gray-700/85 hover:bg-gray-800/85 text-white disabled:opacity-50"
              disabled={notes.working || !!progress}
              title="Throws the index away and builds it again from the files"
              onClick={() => window.api.reindexNotes(true)}
            >
              Rebuild index
            </button>
          </div>
          <div className="text-gray-600 h-4 truncate">
            {progress ||
              (notes.index.updated
                ? `Read-only. Last indexed ${new Date(notes.index.updated).toLocaleString()}.`
                : "Not indexed yet.")}
          </div>

          <div className="font-semibold">Files in the ticked folders</div>
          <div className="max-h-40 overflow-y-auto rounded bg-white/50 border border-white/60 p-1 space-y-0.5">
            {notes.files.length === 0 && <div className="text-gray-600 p-1">No folder is ticked.</div>}
            {notes.files.map((f) => (
              <div key={f.path} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={f.included}
                  title="Include this file"
                  onChange={(e) => window.api.setNoteFile({ path: f.path, included: e.target.checked }).then(refreshNotes)}
                />
                <span className={`flex-1 truncate ${f.included ? "" : "text-gray-500 line-through"}`} title={f.path}>
                  {fileTitle(f.path)}
                </span>
                {f.included && <span className="text-gray-500">{f.passages}</span>}
                <button
                  type="button"
                  disabled={!f.included}
                  title="Always include: send this whole file with every question"
                  className={`px-1.5 rounded border disabled:opacity-30 ${
                    f.pinned ? "bg-amber-300 border-amber-400 text-amber-900" : "bg-white/60 border-white/60 text-gray-600"
                  }`}
                  onClick={() => window.api.setNoteFile({ path: f.path, pinned: !f.pinned }).then(refreshNotes)}
                >
                  {f.pinned ? "Always" : "Pin"}
                </button>
                <button
                  type="button"
                  disabled={!f.included}
                  title="Voice: a note on how you speak. Answers about you are worded by its rules; it is not used for facts"
                  className={`px-1.5 rounded border disabled:opacity-30 ${
                    f.voice ? "bg-sky-300 border-sky-400 text-sky-900" : "bg-white/60 border-white/60 text-gray-600"
                  }`}
                  onClick={() => window.api.setNoteFile({ path: f.path, voice: !f.voice }).then(refreshNotes)}
                >
                  Voice
                </button>
              </div>
            ))}
          </div>

          <div className="font-semibold">Vault folders</div>
          <div className="max-h-32 overflow-y-auto rounded bg-white/50 border border-white/60 p-1 space-y-0.5">
            {notes.folders.map((f) => (
              <label key={f.path} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={f.selected}
                  onChange={(e) => window.api.setNoteFolder({ path: f.path, selected: e.target.checked }).then(refreshNotes)}
                />
                <span className="flex-1 truncate" title={f.path}>
                  {f.path || "(top level)"}
                </span>
                <span className="text-gray-500">{f.files}</span>
              </label>
            ))}
          </div>
          <div className="text-gray-600">
            A folder means the files directly in it, not its subfolders. Word and Markdown files are read; PDFs are not.
          </div>
        </div>
      )}

      {practising && <Practice />}

      {/* Chat */}
      <div className={`mt-2 liquid-glass chat-container p-3 flex-col ${practising ? "hidden" : "flex"}`}>
        <div
          ref={listRef}
          className="overflow-y-auto mb-2 p-2 rounded-lg bg-white/10 max-h-96 min-h-[96px] glass-content border border-white/20 select-text"
        >
          {messages.length === 0 ? (
            <div className="text-xs text-gray-700 text-center mt-6">
              Type a question, or press {keys(shortcuts?.screenshot)} to screenshot one.
              <br />
              <span className="text-gray-600">
                Model: {models?.current ?? "..."}
                {models && !models.running ? " (Ollama is not running)" : ""}
              </span>
            </div>
          ) : (
            messages.map((m) =>
              m.role === "notice" ? (
                <div key={m.id} className="text-[11px] text-amber-900 bg-amber-100/80 rounded px-2 py-1 mb-2">
                  {m.text}
                </div>
              ) : (
                <div key={m.id} className={`flex mb-2 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[88%] px-3 py-1.5 rounded-xl text-xs border ${
                      m.role === "user"
                        ? "bg-gray-700/85 text-gray-100 border-gray-600/40"
                        : m.failed
                          ? "bg-red-100/90 text-red-900 border-red-200"
                          : "bg-white/90 text-gray-800 border-gray-200/50"
                    }`}
                    style={{ wordBreak: "break-word", lineHeight: 1.45 }}
                  >
                    {m.preview && <img src={m.preview} alt="Screenshot" className="rounded mb-1 max-h-32" />}
                    {m.role === "assistant" && !m.failed ? (
                      m.text ? (
                        <div className="md">
                          <Markdown>{m.text}</Markdown>
                        </div>
                      ) : (
                        <span className="animate-pulse text-gray-500">Thinking...</span>
                      )
                    ) : (
                      m.text
                    )}
                    {m.role === "assistant" && m.sources && m.sources.length > 0 && (
                      <div className="mt-1.5 pt-1 border-t border-gray-300/70 text-[10px] text-gray-500">
                        From your notes: {m.sources.map(sourceLabel).join(" · ")}
                      </div>
                    )}
                  </div>
                </div>
              )
            )
          )}
        </div>
        <form
          className="flex gap-2 items-center glass-content"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <input
            ref={inputRef}
            className="flex-1 rounded-lg px-3 py-2 bg-white/40 text-gray-800 placeholder-gray-600 text-xs focus:outline-none focus:ring-1 focus:ring-gray-400/60 border border-white/40"
            placeholder={busy ? "Answering..." : "Type your question..."}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
          />
          <button
            type="submit"
            className="px-3 py-2 rounded-lg bg-gray-700/85 hover:bg-gray-800/85 text-white text-xs disabled:opacity-50"
            disabled={busy || !input.trim()}
          >
            Send
          </button>
        </form>
      </div>
    </div>
  )
}
