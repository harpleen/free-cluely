import React, { useEffect, useRef, useState } from "react"
import Markdown from "react-markdown"
import { plainMaths } from "../electron/plainMaths"
import type { ChatMessage, ListenState, ModelPickInfo, ModelState, NotesState, Shortcuts, Source } from "./api"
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
  "shrink-0 bg-white/10 hover:bg-white/20 transition-colors rounded-md px-2 py-1 text-[11px] leading-none text-white/80"

// The window's edges, which can be dragged to resize it (the window has no
// frame of its own). The top edge is the bar, which moves the window. Each
// sits in the window's margin, outside every panel, so it covers no text.
type Edge = "left" | "right" | "bottom" | "bottom-left" | "bottom-right"
const EDGE_HANDLES: { edge: Edge; className: string }[] = [
  { edge: "left", className: "left-0 top-10 bottom-2.5 w-1.5 cursor-ew-resize" },
  { edge: "right", className: "right-0 top-10 bottom-2.5 w-1.5 cursor-ew-resize" },
  { edge: "bottom", className: "left-2.5 right-2.5 bottom-0 h-1.5 cursor-ns-resize" },
  { edge: "bottom-left", className: "left-0 bottom-0 w-2.5 h-2.5 cursor-nesw-resize" },
  { edge: "bottom-right", className: "right-0 bottom-0 w-2.5 h-2.5 cursor-nwse-resize" }
]

function EdgeHandle({ edge, className }: { edge: Edge; className: string }) {
  const drag = (phase: "start" | "move" | "end", e: React.PointerEvent<HTMLDivElement>) =>
    window.api.dragEdge({ phase, edge, x: e.screenX, y: e.screenY })
  return (
    <div
      data-edge={edge}
      className={`fixed z-50 ${className}`}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag("start", e)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) drag("move", e)
      }}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        e.currentTarget.releasePointerCapture(e.pointerId)
        drag("end", e)
      }}
    />
  )
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState("")
  const [shortcuts, setShortcuts] = useState<Shortcuts>()
  const [picks, setPicks] = useState<ModelPickInfo[]>([])
  const [models, setModels] = useState<ModelState>()
  const [showModels, setShowModels] = useState(false)
  const [notes, setNotes] = useState<NotesState>()
  const [showNotes, setShowNotes] = useState(false)
  const [progress, setProgress] = useState("")
  const [practising, setPractising] = useState(false)
  const [listening, setListening] = useState<ListenState>()
  // Text size, as a percentage of the normal size: everything under the bar.
  const [textSize, setTextSize] = useState(100)

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const busy = messages.some((m) => m.pending)
  // An answer to something heard on the call does not hold up the user's
  // own question: typing one stops it and takes its place.
  const typingBlocked = messages.some((m) => m.pending && !m.forHeard)
  // The chosen model is one of Gemini's when the one on this Mac differs. It
  // is in use only while a key is saved (its models are listed only then);
  // without one, the model on this Mac answers.
  const geminiChosen = models !== undefined && models.current !== models.local
  const usingGemini = geminiChosen && models.gemini.some((m) => m.name === models.current)
  const modelName = (name: string) => models?.gemini.find((m) => m.name === name)?.label ?? name
  const listed = models ? [...models.installed, ...models.gemini.map((m) => m.name)] : []

  // A model button, or its shortcut: a question typed and not yet sent goes
  // to that model; with none, the main process finds the question (what was
  // just heard, the one being answered, or the last one answered). Read from
  // the box itself, since a shortcut arrives outside any render.
  const pickModel = (key: string) => {
    const box = inputRef.current
    const typed = box && !box.disabled ? box.value.trim() : ""
    if (typed) setInput("")
    window.api.askWith(key, typed || undefined)
  }

  const refreshModels = () => window.api.getModels().then(setModels)
  const refreshNotes = () => window.api.getNotes().then(setNotes)

  // Load the shortcuts, models and notes once, and listen for events.
  useEffect(() => {
    window.api.getShortcuts().then(setShortcuts)
    window.api.getPicks().then(setPicks)
    window.api.getListening().then(setListening)
    window.api.getTextSize().then(setTextSize)
    refreshModels()
    refreshNotes()

    const update = (id: string, change: (m: ChatMessage) => ChatMessage) =>
      setMessages((all) => all.map((m) => (m.id === id ? change(m) : m)))

    const stop = [
      window.api.onMessage((message) => setMessages((all) => [...all, message])),
      window.api.onChunk(({ id, piece }) => update(id, (m) => ({ ...m, text: m.text + piece }))),
      // An answer stopped before it wrote anything is taken out of the chat;
      // one stopped part-way stays, marked as stopped.
      window.api.onDone(({ id, stopped }) =>
        setMessages((all) =>
          all.flatMap((m) => {
            if (m.id !== id) return [m]
            return stopped && !m.text ? [] : [{ ...m, pending: false, stopped }]
          })
        )
      ),
      // An answer that fails part-way keeps what it had written, with the
      // reason under it; one that wrote nothing becomes the reason.
      window.api.onError(({ id, error }) =>
        update(id, (m) => (m.text ? { ...m, pending: false, error } : { ...m, pending: false, failed: true, text: error }))
      ),
      window.api.onNotice((text) =>
        setMessages((all) => [...all, { id: crypto.randomUUID(), role: "notice", text }])
      ),
      window.api.onReset(() => {
        setMessages([])
        refreshModels()
      }),
      window.api.onSources(({ id, sources }) => update(id, (m) => ({ ...m, sources }))),
      window.api.onCheck(({ id, running, note }) =>
        update(id, (m) => ({ ...m, checking: running, text: note ? m.text + note : m.text }))
      ),
      window.api.onNotesProgress(({ done, total, file }) =>
        setProgress(done < total ? `Indexing ${done + 1} of ${total}: ${fileTitle(file)}` : "")
      ),
      window.api.onNotesChanged(() => {
        setProgress("")
        refreshNotes()
      }),
      window.api.onListening(setListening),
      window.api.onTextSize(setTextSize),
      window.api.onPick(pickModel)
    ]
    // Notices raised while the page was loading have been held back until
    // there was something here to show them.
    window.api.ready()
    return () => stop.forEach((off) => off())
  }, [])

  // Keep the newest text in view while a reply streams in, and when the
  // text size or the window changes.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages, textSize])

  const send = () => {
    const text = input.trim()
    if (!text || typingBlocked) return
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
    // The window is the size the user gave it: the bar across the top, and
    // under it everything else, at the chosen text size, with the chat
    // taking the room that is left.
    <div className="select-none px-2 pt-1 pb-2.5 h-screen flex flex-col">
      {EDGE_HANDLES.map((handle) => (
        <EdgeHandle key={handle.edge} {...handle} />
      ))}

      {/* Bar. It keeps its size whatever the text size, so its buttons always
          fit; the two reminders give way first when the window is narrow. */}
      <div className="shrink-0 text-xs text-white/90 liquid-glass-bar py-1 px-3 flex items-center gap-2 draggable-area">
        <span className="text-[11px] leading-none whitespace-nowrap truncate min-w-0">
          Show/Hide <span className="text-white/60">{keys(shortcuts?.toggleWindow)}</span>
        </span>
        <span className="text-[11px] leading-none whitespace-nowrap truncate min-w-0">
          Screenshot <span className="text-white/60">{keys(shortcuts?.screenshot)}</span>
        </span>
        <span className="flex-1" />
        <span className="shrink-0 flex items-center gap-0.5" data-control="text-size">
          <button
            className={barButton}
            type="button"
            title={`Smaller text (${keys(shortcuts?.textSmaller)})`}
            onClick={() => window.api.stepTextSize(-1).then(setTextSize)}
          >
            A−
          </button>
          <span className="text-[10px] leading-none text-white/60 w-7 text-center tabular-nums" title="Text size">
            {textSize}%
          </span>
          <button
            className={barButton}
            type="button"
            title={`Bigger text (${keys(shortcuts?.textBigger)})`}
            onClick={() => window.api.stepTextSize(1).then(setTextSize)}
          >
            A+
          </button>
        </span>
        <button
          className={`${barButton} whitespace-nowrap ${listening?.on ? "bg-red-500/70 hover:bg-red-500/80 text-white" : ""}`}
          type="button"
          title={`Listen to the sound this Mac is playing, such as a video call, and answer the questions asked in it (${keys(shortcuts?.listen)})`}
          onClick={() => window.api.toggleListening()}
        >
          {listening?.on ? "Listening" : listening?.starting ? "Starting..." : "Listen"}
        </button>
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

      {/* The model buttons: this question, asked of the model pressed. On a
          row of their own, so the bar still fits a narrow window, and with
          their keys shown, since on a call they are pressed without looking. */}
      {picks.length > 0 && (
        <div
          className="shrink-0 mt-1 text-xs text-white/90 liquid-glass-bar py-1 px-3 flex items-center gap-2"
          data-control="model-picks"
        >
          <span className="text-[11px] leading-none whitespace-nowrap text-white/60">Answer with</span>
          {picks.map((pick) => (
            <button
              key={pick.key}
              className={`${barButton} whitespace-nowrap disabled:opacity-40`}
              type="button"
              data-pick={pick.key}
              title={`Ask ${pick.label}, ${pick.hint}. It answers what you have typed, or what was just heard, or the last question again (${keys(shortcuts?.[pick.shortcut])})`}
              disabled={practising}
              onClick={() => pickModel(pick.key)}
            >
              {pick.name} <span className="text-white/50">{keys(shortcuts?.[pick.shortcut])}</span>
            </button>
          ))}
        </div>
      )}

      {/* Everything under the bar, at the chosen text size. It scrolls as a
          whole only when open panels leave the chat too little room. (Its
          overflow is set here, not by class, so that the chat list stays the
          first scrolling list in the page, as the overnight runner finds it.) */}
      <div
        data-zoom={textSize}
        className="flex-1 min-h-0 flex flex-col"
        style={{ zoom: textSize / 100, overflowY: "auto", overflowX: "hidden" }}
      >
      {/* Listening: the last words heard, and how questions get answered */}
      {listening && (listening.on || listening.starting || listening.error) && (
        <div className="mt-2 px-3 py-2 liquid-glass chat-container text-xs text-gray-800">
          {listening.error ? (
            <div className="text-red-900 select-text">{listening.error}</div>
          ) : (
            <div className="flex items-center gap-2">
              <span
                className={`inline-block w-2 h-2 rounded-full shrink-0 ${listening.on ? "bg-red-500 animate-pulse" : "bg-gray-400"}`}
              />
              {/* One line, and when the words do not fit it is the newest that
                  stay in view: the line is pinned to its right-hand end. */}
              <div className="flex-1 min-w-0 overflow-hidden flex justify-end select-text" title={listening.heard}>
                <span className="whitespace-nowrap min-w-full">
                  {listening.starting
                    ? "Starting to listen... If macOS asks whether Free Cluely may record this computer's audio, click Allow."
                    : listening.heard || "Listening to this Mac's sound. Nothing heard yet."}
                </span>
              </div>
              <label
                className="flex items-center gap-1 whitespace-nowrap"
                title="Answer each question as soon as it has been asked. Off: answer only when you press Answer now"
              >
                <input
                  type="checkbox"
                  checked={listening.auto}
                  onChange={(e) => window.api.setListenAuto(e.target.checked)}
                />
                Auto
              </label>
              <button
                type="button"
                className="px-2 py-1 rounded bg-gray-700/85 hover:bg-gray-800/85 text-white whitespace-nowrap disabled:opacity-50"
                disabled={!listening.on}
                title={`Answer what was just said, question or not (${keys(shortcuts?.answerNow)})`}
                onClick={() => window.api.answerNow()}
              >
                Answer now
              </button>
            </div>
          )}
        </div>
      )}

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
              Ollama is running but has no models. Run <code>ollama pull {models.local}</code> in
              a terminal.
            </div>
          ) : null}
          {listed.length > 0 && (
            <>
              <div className="font-semibold">Model</div>
              <select
                className="w-full px-2 py-1.5 bg-white/60 border border-white/60 rounded"
                value={listed.includes(models.current) ? models.current : ""}
                disabled={busy}
                onChange={(e) => chooseModel(e.target.value)}
              >
                {!listed.includes(models.current) && (
                  <option value="">
                    {models.current} (
                    {geminiChosen ? "no key saved" : models.running ? "not installed" : "Ollama is not running"})
                  </option>
                )}
                {models.installed.length > 0 && (
                  <optgroup label="On this Mac">
                    {models.installed.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {models.gemini.length > 0 && (
                  <optgroup label="Gemini: paid, over the internet">
                    {models.gemini.map(({ name, label }) => (
                      <option key={name} value={name}>
                        {label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {usingGemini && (
                <div className="text-amber-900">
                  Google charges for each question. With it go your pinned and voice notes, passages found in your
                  other notes, the recent chat, and any text or picture taken from the screen; in practice mode, the
                  role and the answers you type.{" "}
                  {!models.running
                    ? "While Ollama is not running, sums are not checked, your other notes are not searched, and nothing on this Mac can answer when Gemini cannot."
                    : models.installed.includes(models.local)
                      ? `${models.local} on this Mac still writes the sum check, and answers when Gemini cannot.`
                      : `${models.local} is not installed, so sums are not checked and nothing on this Mac can answer when Gemini cannot: run \`ollama pull ${models.local}\` in a terminal.`}
                </div>
              )}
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

          <div className="flex items-center gap-2">
            <div
              className={`flex-1 truncate ${notes.access === "ok" ? "text-gray-600" : "text-red-800"}`}
              title={notes.vault}
            >
              {notes.access === "ok"
                ? "Notes folder: "
                : notes.access === "missing"
                  ? "Notes folder not found: "
                  : notes.access === "not-allowed"
                    ? "macOS has not allowed this app to read: "
                    : "Waiting to read the notes folder: "}
              {notes.vault}
            </div>
            <button
              type="button"
              className="px-2 py-1 rounded bg-white/60 hover:bg-white/80 border border-white/60 text-gray-700"
              title="Choose another notes folder. The app restarts and your folder ticks start again"
              onClick={() => window.api.chooseVault()}
            >
              Change
            </button>
          </div>

          <div className="font-semibold">Files in the ticked folders</div>
          <div className="max-h-40 overflow-y-auto rounded bg-white/50 border border-white/60 p-1 space-y-0.5">
            {notes.files.length === 0 && (
              <div className="text-gray-600 p-1">
                {notes.access === "ok" ? "No folder is ticked." : "Shown once the notes folder can be read."}
              </div>
            )}
            {notes.files.map((f) => (
              <div key={f.path} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={f.included}
                  disabled={f.missing}
                  title="Include this file"
                  onChange={(e) => window.api.setNoteFile({ path: f.path, included: e.target.checked }).then(refreshNotes)}
                />
                <span className={`flex-1 truncate ${f.included ? "" : "text-gray-500 line-through"}`} title={f.path}>
                  {fileTitle(f.path)}
                </span>
                {f.missing ? (
                  <span
                    className="text-red-800"
                    title="Moved, renamed or deleted. Press its mark to take the mark off"
                  >
                    not found
                  </span>
                ) : f.overSize ? (
                  <span className="text-red-800" title="Larger than 2 MB, so it is not read. Untick it, or save a smaller copy">
                    over 2 MB
                  </span>
                ) : (
                  f.included && <span className="text-gray-500">{f.passages}</span>
                )}
                <button
                  type="button"
                  disabled={!f.included || f.overSize || (f.missing && !f.pinned)}
                  title={
                    f.pinned && f.tooLong
                      ? "Pinned, but too long to send whole alongside the other pinned files, so it is searched instead. Unpin another file, or pin a shorter one"
                      : "Always include: send this whole file with every question"
                  }
                  className={`px-1.5 rounded border disabled:opacity-30 ${
                    f.pinned && f.tooLong
                      ? "bg-red-200 border-red-300 text-red-900"
                      : f.pinned
                        ? "bg-amber-300 border-amber-400 text-amber-900"
                        : "bg-white/60 border-white/60 text-gray-600"
                  }`}
                  onClick={() => window.api.setNoteFile({ path: f.path, pinned: !f.pinned }).then(refreshNotes)}
                >
                  {f.pinned ? (f.tooLong ? "Too long" : "Always") : "Pin"}
                </button>
                <button
                  type="button"
                  disabled={!f.included || f.overSize || (f.missing && !f.voice)}
                  title={
                    f.voice && f.tooLong
                      ? "Marked Voice, but too long to use. A voice note works best at around a dozen rules and one example"
                      : "Voice: a note on how you speak. Answers about you are worded by its rules; it is not used for facts"
                  }
                  className={`px-1.5 rounded border disabled:opacity-30 ${
                    f.voice && f.tooLong
                      ? "bg-red-200 border-red-300 text-red-900"
                      : f.voice
                        ? "bg-sky-300 border-sky-400 text-sky-900"
                        : "bg-white/60 border-white/60 text-gray-600"
                  }`}
                  onClick={() => window.api.setNoteFile({ path: f.path, voice: !f.voice }).then(refreshNotes)}
                >
                  {f.voice && f.tooLong ? "Too long" : "Voice"}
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
                {f.missing ? (
                  <span className="text-red-800" title="Moved, renamed or deleted. Untick it, and tick its new place">
                    not found
                  </span>
                ) : (
                  <span className="text-gray-500">{f.files}</span>
                )}
              </label>
            ))}
          </div>
          <div className="text-gray-600">
            A folder means the files directly in it, not its subfolders. Markdown, text and Word (.docx) files of up to 2 MB
            are read; older Word files (.doc) and PDFs are not.
          </div>
        </div>
      )}

      {practising && <Practice />}

      {/* Chat */}
      <div className={`mt-2 liquid-glass chat-container p-3 flex-col flex-1 ${practising ? "hidden" : "flex"}`}>
        <div
          ref={listRef}
          data-chat-list
          className="flex-1 min-h-[64px] overflow-y-auto mb-2 p-2 rounded-lg bg-white/10 glass-content border border-white/20 select-text"
        >
          {messages.length === 0 ? (
            <div className="text-xs text-gray-700 text-center mt-6">
              Type a question, press {keys(shortcuts?.screenshot)} to screenshot one, or {keys(shortcuts?.listen)} to
              listen to a call.
              <br />
              <span className="text-gray-600">
                For a chart or diagram, {keys(shortcuts?.screenshotPicture)} shows the model the picture itself.
              </span>
              <br />
              <span className="text-gray-600">
                Model: {models ? modelName(models.current) : "..."}
                {usingGemini ? " (paid, over the internet)" : ""}
                {geminiChosen && !usingGemini
                  ? models?.running && models.installed.includes(models.local)
                    ? ` (no key saved, so ${models.local} on this Mac answers)`
                    : models?.running
                      ? ` (no key saved, and ${models.local} is not installed on this Mac)`
                      : " (no key saved)"
                  : ""}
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
                    {m.heard && <div className="text-[10px] text-gray-300 mb-0.5">Heard on the call</div>}
                    {m.role === "assistant" && !m.failed ? (
                      m.text ? (
                        <div className="md">
                          {/* No pictures and no links, only their words: an answer
                              needs neither, a picture is a request to a server,
                              and a link's address gets looked up before any click. */}
                          <Markdown disallowedElements={["img", "a"]} unwrapDisallowed>
                            {plainMaths(m.text)}
                          </Markdown>
                        </div>
                      ) : m.pending ? (
                        <span className="animate-pulse text-gray-500">Thinking...</span>
                      ) : (
                        <span className="text-gray-500">The model gave no answer.</span>
                      )
                    ) : (
                      m.text
                    )}
                    {m.error && <div className="mt-1.5 text-[11px] text-red-900 bg-red-100/90 rounded px-2 py-1">{m.error}</div>}
                    {m.stopped && (
                      <div className="mt-1 text-[10px] text-gray-500">Stopped: a newer question came in.</div>
                    )}
                    {m.checking && (
                      <div className="mt-1 text-[10px] text-gray-500 animate-pulse">Checking by running code…</div>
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
          className="shrink-0 flex gap-2 items-center glass-content"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <input
            ref={inputRef}
            className="flex-1 rounded-lg px-3 py-2 bg-white/40 text-gray-800 placeholder-gray-600 text-xs focus:outline-none focus:ring-1 focus:ring-gray-400/60 border border-white/40"
            placeholder={typingBlocked ? "Answering..." : "Type your question..."}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={typingBlocked}
          />
          <button
            type="submit"
            className="px-3 py-2 rounded-lg bg-gray-700/85 hover:bg-gray-800/85 text-white text-xs disabled:opacity-50"
            disabled={typingBlocked || !input.trim()}
          >
            Send
          </button>
        </form>
      </div>
      </div>
    </div>
  )
}
