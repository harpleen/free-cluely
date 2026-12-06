import { useEffect, useState } from "react"
import Markdown from "react-markdown"
import { plainMaths } from "../electron/plainMaths"
import type { PracticeState } from "./api"

// Practice mode: a mock interview, one question at a time, each answer
// critiqued against the user's notes. The session itself lives in the main
// process; this page shows its state and sends the user's actions.

const button =
  "px-3 py-1.5 rounded-lg bg-gray-700/85 hover:bg-gray-800/85 text-white text-xs disabled:opacity-50"
const quietButton =
  "px-3 py-1.5 rounded-lg bg-white/60 hover:bg-white/80 text-gray-700 text-xs border border-white/60 disabled:opacity-50"
const box =
  "w-full rounded-lg px-3 py-2 bg-white/60 text-gray-800 placeholder-gray-500 text-xs focus:outline-none focus:ring-1 focus:ring-gray-400/60 border border-white/60 select-text resize-none"

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

export default function Practice() {
  const [state, setState] = useState<PracticeState>()
  const [role, setRole] = useState("")
  const [answer, setAnswer] = useState("")
  const [problem, setProblem] = useState("")

  useEffect(() => {
    window.api.getPractice().then(setState)
    return window.api.onPractice(setState)
  }, [])

  // A message kept from the last action belongs to that question: it goes
  // once the session moves on (Skip, the next question, End, a new session).
  useEffect(() => setProblem(""), [state?.index, state?.stage])

  if (!state) return null

  const start = async () => {
    setProblem("")
    setProblem((await window.api.startPractice(role)) ?? "")
  }

  const submit = async () => {
    if (!answer.trim()) return
    setProblem("")
    const failed = await window.api.answerPractice(answer)
    if (failed) setProblem(failed)
    else setAnswer("")
  }

  const total = state.questions.length
  const question = state.questions[state.index]
  const turn = state.turns[state.turns.length - 1]
  const last = state.index + 1 >= total
  const error = problem || state.error

  return (
    <div className="mt-2 liquid-glass chat-container p-3 text-xs text-gray-800 space-y-2">
      {state.stage === "idle" && (
        <>
          <div className="font-semibold">Practice interview</div>
          <textarea
            className={box}
            rows={4}
            placeholder="The role you are practising for, for example: Graduate analyst at an energy trading firm. Paste the advert if you have it."
            value={role}
            onChange={(e) => setRole(e.target.value)}
          />
          <div className="text-gray-600">
            The app asks up to six questions, one at a time. You type each answer and it is checked against your notes for
            accuracy, structure and gaps. The session is saved as a Markdown file in the app's sessions folder.
          </div>
          <div className="flex gap-2">
            <button type="button" className={button} disabled={role.trim().length < 3} onClick={start}>
              Start
            </button>
            <button type="button" className={quietButton} onClick={() => window.api.revealPractice()}>
              Past sessions
            </button>
          </div>
        </>
      )}

      {state.stage === "preparing" && (
        <div className="animate-pulse text-gray-700 py-4 text-center">
          Writing the questions. This takes about half a minute...
        </div>
      )}

      {(state.stage === "question" || state.stage === "critiquing" || state.stage === "reviewed") && (
        <>
          <div className="text-gray-600">
            Question {state.index + 1} of {total}
          </div>
          <div className="px-3 py-2 rounded-xl bg-white/90 border border-gray-200/50 font-medium select-text">
            {question}
          </div>
          {state.standIn && <div className="text-[10px] text-amber-900">{state.standIn}</div>}
        </>
      )}

      {state.stage === "question" && (
        <>
          <textarea
            className={box}
            rows={7}
            autoFocus
            placeholder="Type your answer as you would say it. ⌘Return sends it."
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.metaKey) submit()
            }}
          />
          <div className="flex gap-2 items-center">
            <button type="button" className={button} disabled={!answer.trim()} onClick={submit}>
              Critique my answer
            </button>
            <button type="button" className={quietButton} onClick={() => { setAnswer(""); window.api.skipPractice() }}>
              Skip
            </button>
            <span className="flex-1 text-gray-600">{answer.trim() ? `${words(answer)} words` : ""}</span>
            <button type="button" className={quietButton} onClick={() => window.api.endPractice()}>
              End session
            </button>
          </div>
        </>
      )}

      {(state.stage === "critiquing" || state.stage === "reviewed") && turn && (
        <>
          <div className="px-3 py-2 rounded-xl bg-gray-700/85 text-gray-100 select-text max-h-28 overflow-y-auto whitespace-pre-wrap">
            {turn.answer}
          </div>
          <div className="px-3 py-2 rounded-xl bg-white/90 border border-gray-200/50 select-text max-h-80 overflow-y-auto">
            {turn.critique ? (
              <div className="md practice-critique">
                <Markdown disallowedElements={["img", "a"]} unwrapDisallowed>
                  {plainMaths(turn.critique).replace(/\n+(?=\*\*)/g, "\n\n")}
                </Markdown>
              </div>
            ) : (
              <span className="animate-pulse text-gray-500">Checking your answer against your notes...</span>
            )}
            {turn.standIn && <div className="mt-1.5 text-[10px] text-amber-900">{turn.standIn}</div>}
            {turn.sources.length > 0 && (
              <div className="mt-1.5 pt-1 border-t border-gray-300/70 text-[10px] text-gray-500">
                Checked against: {turn.sources.join(" · ")}
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className={button}
              disabled={state.stage !== "reviewed"}
              onClick={() => window.api.nextPractice()}
            >
              {last ? "Finish" : "Next question"}
            </button>
            <span className="flex-1" />
            {!last && (
              <button
                type="button"
                className={quietButton}
                disabled={state.stage !== "reviewed"}
                onClick={() => window.api.endPractice()}
              >
                End session
              </button>
            )}
          </div>
        </>
      )}

      {state.stage === "finished" && (
        <>
          <div className="font-semibold">Session finished</div>
          {state.file ? (
            <div className="select-text">
              {state.turns.filter((t) => t.answer).length} of {total} questions answered.{" "}
              {state.error ? "The last save failed; the last copy saved is" : "Saved as"}
              <br />
              <span className="text-gray-600 break-all">{state.file}</span>
            </div>
          ) : state.turns.some((t) => t.answer) ? (
            <div>
              {state.turns.filter((t) => t.answer).length} of {total} questions answered, but the session could not be
              saved.
            </div>
          ) : (
            <div>No question was answered, so nothing was saved.</div>
          )}
          <div className="flex gap-2">
            {state.file && (
              <button type="button" className={button} onClick={() => window.api.revealPractice()}>
                Show in Finder
              </button>
            )}
            <button type="button" className={quietButton} onClick={() => window.api.closePractice()}>
              New session
            </button>
          </div>
        </>
      )}

      {error && <div className="text-[11px] text-red-900 bg-red-100/90 rounded px-2 py-1">{error}</div>}
    </div>
  )
}
