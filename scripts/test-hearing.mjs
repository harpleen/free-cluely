// Tests for electron/Hearing.ts. Run with: npm test
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { Hearing, sameQuestion, together } = require(path.join(root, "dist-electron/Hearing.js"))

// A clock that only moves when told to, so pauses can be tested exactly.
function fakeClock() {
  let now = 0
  let next = 1
  const pending = new Map()
  return {
    timers: {
      set: (run, ms) => {
        const id = next++
        pending.set(id, { run, at: now + ms })
        return id
      },
      clear: (id) => pending.delete(id),
      now: () => now
    },
    advance(ms) {
      const end = now + ms
      for (;;) {
        const due = [...pending].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at
        pending.delete(due[0])
        due[1].run()
      }
      now = end
    }
  }
}

// With `auto` false no question is taken up, which is what happens with
// answering-by-itself switched off.
function setup(auto = true) {
  const clock = fakeClock()
  const questions = []
  const shown = []
  const onQuestion = (question) => {
    questions.push(question)
    return auto
  }
  const hearing = new Hearing(
    { pauseMs: 2500, forgetMs: 15000, onQuestion, onText: (t) => shown.push(t) },
    clock.timers
  )
  // What the helper does when the speaker stops: final text, then "pause".
  const say = (text) => {
    hearing.final(text)
    hearing.stopped()
  }
  return { clock, questions, shown, hearing, say }
}

test("when the speaker stops on a question, it is passed on at once", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("What did you study")
  clock.advance(200)
  hearing.final("What did you study at university?")
  hearing.stopped()
  assert.deepEqual(questions, ["What did you study at university?"])
  // Nothing more is sent later for the same words.
  clock.advance(20000)
  assert.deepEqual(questions, ["What did you study at university?"])
})

test("with no stop signal, the question goes once the words stop changing", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("Tell me about")
  clock.advance(900)
  hearing.partial("Tell me about a time you made")
  clock.advance(900)
  hearing.partial("Tell me about a time you made a hard decision.")
  clock.advance(2499)
  assert.deepEqual(questions, []) // inside the fallback wait
  clock.advance(1)
  assert.deepEqual(questions, ["Tell me about a time you made a hard decision."])
})

test("a statement is not passed on", () => {
  const { clock, questions, say } = setup()
  say("We trade power and gas across Europe.")
  clock.advance(5000)
  assert.deepEqual(questions, [])
})

test("the settled words replace the partial ones, and the question is sent once", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("Why do you want to work in energy")
  clock.advance(2500) // the fallback fires on the partial text
  assert.deepEqual(questions, ["Why do you want to work in energy"])
  // The speech-to-text then settles on the same words with a question mark.
  hearing.final("Why do you want to work in energy?")
  hearing.stopped()
  assert.deepEqual(questions, ["Why do you want to work in energy"])
  assert.equal(hearing.current(), "Why do you want to work in energy?")
})

test("settled words that arrive after the question has gone are not the speaker carrying on", () => {
  const { clock, questions, hearing } = setup()
  // The stop is reported on the partial text; the settled text follows.
  hearing.partial("Did you work with suppliers directly")
  hearing.stopped()
  assert.deepEqual(questions, ["Did you work with suppliers directly"])
  clock.advance(100)
  hearing.partial("Did you work with suppliers directly?")
  hearing.final("Did you work with suppliers directly?")
  hearing.stopped()
  assert.deepEqual(questions, ["Did you work with suppliers directly"])
  // So the next question, after the answer, stands by itself.
  clock.advance(6000)
  hearing.partial("How did you set the prices")
  hearing.final("How did you set the prices?")
  hearing.stopped()
  assert.deepEqual(questions, ["Did you work with suppliers directly", "How did you set the prices?"])
})

test("a question only its question mark gives away is caught when the settled text arrives", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("You have worked with suppliers before")
  hearing.stopped()
  assert.deepEqual(questions, []) // reads as a statement so far
  clock.advance(100)
  hearing.final("You have worked with suppliers before?")
  hearing.stopped()
  assert.deepEqual(questions, ["You have worked with suppliers before?"])
})

test("a question that carries straight on after a pause is asked again in full", () => {
  const { clock, questions, say } = setup()
  say("What did you learn at Acme Ltd?")
  clock.advance(900) // a breath, then more
  say("About pricing when the market moves against you.")
  assert.deepEqual(questions, [
    "What did you learn at Acme Ltd?",
    "What did you learn at Acme Ltd? About pricing when the market moves against you."
  ])
})

test("a remark made a few seconds after a question does not ask it again", () => {
  const { clock, questions, say } = setup()
  say("What did you study at university?")
  clock.advance(3000) // too long to be the same breath, too short to be a new subject
  say("Take all the time you need.")
  assert.deepEqual(questions, ["What did you study at university?"])
})

test("nor does a remark after the answer, when a filler word came straight after the question", () => {
  const { clock, questions, say } = setup()
  say("What made you apply for this role?")
  clock.advance(1000)
  say("So.")
  assert.equal(questions.length, 1)
  clock.advance(8000) // the answer is being given
  say("Take your time.")
  assert.deepEqual(questions, ["What made you apply for this role?"])
  // And the next question stands by itself.
  clock.advance(2000)
  say("How did you set the prices?")
  assert.equal(questions.at(-1), "Take your time. How did you set the prices?")
})

test("a remark made a few seconds after a question is the lead-up to the next one", () => {
  const { clock, questions, hearing, say } = setup()
  say("Did you work with suppliers directly?")
  clock.advance(3200) // the candidate says yes
  hearing.partial("The role is based in")
  clock.advance(1500)
  hearing.final("The role is based in Geneva.")
  hearing.stopped()
  clock.advance(1300)
  hearing.partial("Would you be willing")
  hearing.final("Would you be willing to relocate?")
  hearing.stopped()
  assert.deepEqual(questions, ["Did you work with suppliers directly?", "The role is based in Geneva. Would you be willing to relocate?"])
})

test("a word said straight after a question does not ask it again", () => {
  const { clock, questions, say } = setup()
  say("Why do you want to work in energy trading?")
  clock.advance(1200)
  say("Please.")
  assert.deepEqual(questions, ["Why do you want to work in energy trading?"])
})

test("a question passed on before its last words had come is asked in full", () => {
  const { clock, questions, hearing, say } = setup()
  // The stop is reported on live text that has not caught up.
  hearing.partial("Tell me about a time you had to deal with a difficult")
  hearing.stopped()
  clock.advance(300)
  hearing.partial("Tell me about a time you had to deal with a difficult supplier")
  hearing.final("Tell me about a time you had to deal with a difficult supplier.")
  hearing.stopped()
  assert.equal(questions.at(-1), "Tell me about a time you had to deal with a difficult supplier.")
  assert.equal(questions.length, 2)
  // Once in full is enough, and the next question is not glued to it.
  hearing.stopped()
  clock.advance(8000)
  say("How did you set the prices?")
  assert.equal(questions.length, 3)
  assert.equal(questions.at(-1), "How did you set the prices?")
})

test("a pause after the opening of a question does not send half of it", () => {
  const { clock, questions, say } = setup()
  say("Tell me about a time.")
  assert.deepEqual(questions, [])
  clock.advance(900)
  say("When you had to deal with a difficult supplier, and how you handled it.")
  assert.deepEqual(questions, [
    "Tell me about a time. When you had to deal with a difficult supplier, and how you handled it."
  ])
})

test("the rest of a held question is taken whatever it looks like", () => {
  // The rest is a plain statement by itself, and a long one.
  let { clock, questions, say } = setup()
  say("Tell me about a time.")
  clock.advance(700)
  say("You had to deal with a difficult supplier.")
  assert.deepEqual(questions, ["Tell me about a time. You had to deal with a difficult supplier."])
  // The rest is two words.
  ;({ clock, questions, say } = setup())
  say("Tell me about your experience with.")
  clock.advance(700)
  say("Pricing risk.")
  assert.deepEqual(questions, ["Tell me about your experience with. Pricing risk."])
})

test("a question that only looks unfinished is answered after a short wait", () => {
  const { clock, questions, say } = setup()
  say("You mentioned the new plant. Tell me more about that.")
  assert.deepEqual(questions, []) // held, in case there is more
  clock.advance(1499)
  assert.deepEqual(questions, [])
  clock.advance(1)
  assert.deepEqual(questions, ["You mentioned the new plant. Tell me more about that."])
})

test("the lead-up sentence travels with the question", () => {
  const { questions, hearing } = setup()
  hearing.final("Thanks for that.")
  hearing.final("You said you built a team.")
  hearing.final("What was the hardest part of that?")
  hearing.stopped()
  assert.deepEqual(questions, ["You said you built a team. What was the hardest part of that?"])
})

test("a follow-up after the answer is not glued to the question before it", () => {
  const { clock, questions, say } = setup()
  say("Did you work with suppliers directly?")
  clock.advance(6000) // the candidate answers
  say("How did you set the prices?")
  assert.deepEqual(questions, ["Did you work with suppliers directly?", "How did you set the prices?"])
})

test("after a long silence a question like the last one is a new question", () => {
  const { clock, questions, say } = setup()
  say("Tell me about a time you had to deal with a difficult supplier.")
  clock.advance(120000)
  say("Tell me about a time you had to deal with a difficult customer.")
  assert.equal(questions.length, 2)
  assert.equal(questions[1], "Tell me about a time you had to deal with a difficult customer.")
  // The very same question, asked again later, is answered again too.
  clock.advance(120000)
  say("Tell me about a time you had to deal with a difficult customer.")
  assert.equal(questions.length, 3)
})

test("stray punctuation at the start of a stretch of speech is dropped", () => {
  const { clock, questions, say } = setup()
  say("What did you study at university?")
  clock.advance(1000)
  say(",... And why did you choose it?")
  assert.deepEqual(questions, [
    "What did you study at university?",
    "What did you study at university? And why did you choose it?"
  ])
})

test("the words on show are the last forty heard", () => {
  const { shown, hearing } = setup()
  hearing.final("One two three.")
  hearing.partial("Four five")
  assert.equal(shown[shown.length - 1], "One two three. Four five")
  hearing.final(Array.from({ length: 60 }, (_, i) => `w${i}`).join(" "))
  assert.equal(shown[shown.length - 1].split(" ").length, 40)
  assert.ok(shown[shown.length - 1].endsWith("w59"))
})

test("answer-now takes what was last said, question or not", () => {
  const { hearing } = setup()
  hearing.final("So that is how the desk is organised.")
  hearing.stopped()
  assert.deepEqual(hearing.recent(), { text: "So that is how the desk is organised.", alreadyAsked: false })
})

test("a question taken by answer-now does not then arrive as a detected one too", () => {
  const { clock, questions, hearing } = setup()
  hearing.final("Why do you want this job?")
  assert.equal(hearing.recent().text, "Why do you want this job?") // pressed before the stop was noticed
  hearing.stopped()
  clock.advance(5000)
  assert.deepEqual(questions, [])
})

test("answer-now says when the question is the one already passed on", () => {
  const { questions, hearing, say } = setup()
  say("How did the new plant go?")
  assert.deepEqual(questions, ["How did the new plant go?"])
  // The caller decides: it answers again only if no answer is under way.
  assert.deepEqual(hearing.recent(), { text: "How did the new plant go?", alreadyAsked: true })
})

test("a stop with no new words sends nothing, however long after", () => {
  const { clock, questions, hearing, say } = setup()
  say("What did you study at university?")
  assert.equal(questions.length, 1)
  // A cough a minute later: the helper reports a stop, with no words.
  clock.advance(60000)
  hearing.stopped()
  clock.advance(5000)
  hearing.stopped()
  assert.equal(questions.length, 1)
})

test("a filler word after the question does not ask it again", () => {
  // Short enough that "... So." cannot pass for the same question revised.
  const { clock, questions, say } = setup()
  say("What did you study?")
  clock.advance(1000)
  say("So.")
  clock.advance(5000)
  assert.deepEqual(questions, ["What did you study?"])
})

test("a repeated stop does not restart the wait on a held question", () => {
  const { clock, questions, hearing, say } = setup()
  say("You mentioned the new plant. Tell me more about that.")
  clock.advance(1000)
  hearing.stopped() // no new words
  clock.advance(500)
  assert.deepEqual(questions, ["You mentioned the new plant. Tell me more about that."])
})

test("nor does the settled text of a question held on its live text", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("Tell me more about that")
  hearing.stopped()
  clock.advance(1000)
  hearing.final("Tell me more about that.")
  hearing.stopped()
  clock.advance(499)
  assert.deepEqual(questions, [])
  clock.advance(1)
  assert.deepEqual(questions, ["Tell me more about that."])
})

test("answer-now still works after a long silence, while the words are on show", () => {
  const { clock, hearing, shown } = setup()
  hearing.final("So that is how the desk is organised.")
  hearing.stopped()
  clock.advance(16000)
  assert.equal(shown[shown.length - 1], "So that is how the desk is organised.")
  assert.equal(hearing.recent().text, "So that is how the desk is organised.")
  // And the next thing said starts afresh.
  hearing.final("What are your salary expectations?")
  assert.equal(hearing.current(), "What are your salary expectations?")
})

test("a question nobody took up stays available to answer-now", () => {
  const { questions, hearing, say } = setup(false)
  say("Why do you want this job?")
  assert.deepEqual(questions, ["Why do you want this job?"])
  assert.deepEqual(hearing.recent(), { text: "Why do you want this job?", alreadyAsked: false })
})

test("a question nobody took up is not glued to the one after it", () => {
  const { clock, hearing, say } = setup(false)
  say("Did you work with suppliers directly?")
  clock.advance(10000) // answered without the app
  say("How did you set the prices?")
  assert.deepEqual(hearing.recent(), { text: "How did you set the prices?", alreadyAsked: false })
})

test("a remark after a question nobody took up does not take its place", () => {
  const { clock, hearing, say } = setup(false)
  say("Tell me about a time you failed.")
  clock.advance(5000) // the user thinks
  say("Take your time.")
  clock.advance(1500)
  assert.deepEqual(hearing.recent(), { text: "Tell me about a time you failed. Take your time.", alreadyAsked: false })
})

test("nothing heard, nothing to answer", () => {
  const { hearing } = setup()
  assert.deepEqual(hearing.recent(), { text: "", alreadyAsked: false })
})

test("reset forgets everything", () => {
  const { clock, questions, hearing } = setup()
  hearing.partial("Why do you want this job?")
  hearing.reset()
  clock.advance(20000)
  assert.deepEqual(questions, [])
  assert.equal(hearing.current(), "")
})

test("a question and its follow-up are put together, with nothing said twice", () => {
  assert.equal(
    together("What did you do at Acme Ltd?", "And what did you learn from it?"),
    "What did you do at Acme Ltd? And what did you learn from it?"
  )
  // The new one is the old one settled, or said on.
  assert.equal(
    together("So why do you want to work in energy trading", "So, why do you want to work in energy trading?"),
    "So, why do you want to work in energy trading?"
  )
  assert.equal(
    together("So why do you want to work in energy trading", "So, why do you want to work in energy trading? And why this firm?"),
    "So, why do you want to work in energy trading? And why this firm?"
  )
  // A different follow-up that only opens the same way is a new question.
  assert.equal(
    together("You said there was a crisis. What did you do?", "And what did you do next?"),
    "You said there was a crisis. What did you do? And what did you do next?"
  )
  assert.equal(
    together("You left Acme Ltd after a year. Why?", "And why energy?"),
    "You left Acme Ltd after a year. Why? And why energy?"
  )
  // The old one is not a question at all (answer-now takes anything said).
  assert.equal(
    together("That is how the desk is organised.", "That is how the desk is organised. What do you make of it?"),
    "That is how the desk is organised. What do you make of it?"
  )
  // The old one is two put together already, and the new one carries on
  // the second of them.
  assert.equal(
    together(
      "What did you do at Acme Ltd? What did you learn from it?",
      "What did you learn from it? About pricing, I mean."
    ),
    "What did you do at Acme Ltd? What did you learn from it? About pricing, I mean."
  )
})

test("small revisions do not make a new question", () => {
  assert.equal(sameQuestion("Why do you want to work in energy", "Why do you want to work in energy?"), true)
  assert.equal(sameQuestion("What did you study at university?", "What did you study at the university?"), true)
  assert.equal(sameQuestion("What did you study?", "Why do you want to work here?"), false)
  assert.equal(
    sameQuestion("What did you learn at Acme Ltd", "What did you learn at Acme Ltd about pricing risk in a falling market?"),
    false
  )
})
