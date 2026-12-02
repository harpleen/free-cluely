// Tests for electron/questions.ts. Run with: npm test
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const {
  asksAboutPerson,
  clipLines,
  closingQuestion,
  lastQuestionIn,
  looksLikeQuestion,
  questionInLines,
  questionSpan,
  seemsUnfinished,
  sentences
} = require(path.join(root, "dist-electron/questions.js"))

const yes = (sentence) => assert.equal(looksLikeQuestion(sentence), true, `should be a question: ${sentence}`)
const no = (sentence) => assert.equal(looksLikeQuestion(sentence), false, `should not be a question: ${sentence}`)

test("questions with a question mark", () => {
  yes("Why do you want to work in energy trading?")
  yes("So, what did you study?")
  yes("What was the result?")
  // Two words are enough when the first one asks.
  yes("So, why energy?")
  yes("Why us?")
  yes("How so?")
  yes("Like what?")
  no("And the result?")
  no("Right?")
  // One word is, when it is "why" or "how".
  yes("Why?")
  yes("And how?")
  no("So what?")
  no("And you?")
  no("Guess what?")
})

test("questions the speech-to-text left without a question mark", () => {
  yes("What would you say is your biggest weakness")
  yes("Could you walk me through your CV")
  yes("How did you set the prices.")
  yes("What makes you a good fit for this desk")
  yes("What about your degree")
  // The short forms.
  yes("What's your notice period.")
  yes("What's the biggest risk you have taken.")
  yes("How'd you price it.")
})

test("requests that are questions in all but grammar", () => {
  yes("Tell me about a time you disagreed with a colleague.")
  yes("OK, great. Walk me through the new plant appraisal.")
  yes("I'd like to hear about the team you built.")
  yes("Describe a project you are proud of.")
  yes("Let's talk about your time at Acme Ltd.")
  yes("Tell me more.")
  yes("Talk to me about your time at Acme Ltd.")
  yes("Start by telling me about yourself.")
  yes("I'd like you to tell me about your degree.")
  yes("Think of a time when you had to lead a team.")
  yes("I'd like to learn more about your time at Acme Ltd.")
  yes("I'd really like to understand how you work.")
  yes("I'd be interested to hear how you would price that.")
  yes("I want to dig into your experience.")
  yes("I wanted to ask you about your degree.")
  // These words also announce; about the listener, they ask.
  yes("I'd like to move on to your degree.")
  yes("I'd like to begin with your CV.")
  yes("I'd like to focus on your pricing work.")
  yes("Let's start with your CV.")
})

test("a name or an opener in front does not hide the question", () => {
  yes("So Alex, tell me a bit about yourself.")
  yes("Brilliant, tell me about yourself.")
  yes("To start with, walk me through your CV.")
  yes("Hi Alex, what did you study?")
  // Curly apostrophes, as some text has them.
  yes("Let’s talk about your last role.")
  yes("I’d like to hear about the team you built.")
})

test("statements are not questions", () => {
  no("We are a commodity trading firm based in Geneva.")
  no("That is really interesting, thank you.")
  no("OK.")
  no("")
  // These open like questions and are not.
  no("What we do here is trade power and gas across Europe.")
  no("When I joined, the desk had ten people.")
  no("Are the big utilities.")
  no("Is that the end of the story.")
  no("What's more, the desk is growing.")
  no("What's important to us is how people work together.")
  // The interviewer talking about themselves, not asking.
  no("I'd like to start by telling you a bit about the firm.")
  no("I'd like to thank you for coming in today.")
  no("I'd like to go through how today will work.")
  no("I'd like to talk about the role first.")
  no("I'd like to start with a few words about the firm.")
  no("I'd like to ask you a few questions.")
  no("I'd like you to know that we record these calls.")
  no("I want to tell you a bit about the team.")
  no("Let's move on to the technical part.")
  no("I want you to take your time.")
  no("I want you to go ahead and share your screen.")
  no("I'd like to come back to that later.")
  no("I'd be keen to get you in to meet the team next week.")
  no("I'd like to move on to the case study now, if you're happy to.")
  no("Talk to me if anything is unclear.")
  no("What's the main thing for us is attitude.")
})

test("small talk is not answered, and questions that only begin like it are", () => {
  no("Can you hear me OK?")
  no("Sorry, can you hear me?")
  no("How are you doing today?")
  no("Hi Alex, how are you?")
  no("Does that make sense?")
  no("So does that all make sense?")
  no("Are you ready?")
  no("Shall we start?")
  no("Give me a second.")
  no("Just bear with me a moment.")
  no("If you could bear with me a moment.")
  no("Give me a second to pull up your CV.")
  no("Give me two minutes.")
  no("Give us a moment, please.")
  no("Give me a second, I'll share my screen.")
  no("Just give me a couple of minutes while I find it.")
  no("If you could give me two minutes.")
  no("Could you give me one second?")
  no("Bear with me while I open this.")
  no("Bear with us a few seconds.")
  no("Give me a second, sorry.")
  no("Sorry, give me one second, my screen froze.")
  yes("Give me a second example of that.")
  yes("Give me two minutes on your degree.")
  yes("Give me a moment when you had to take a risk.")
  yes("Give me an example of a risk you took.")
  yes("How are you with Excel?")
  yes("Are you good with numbers?")
  yes("Are you OK with shift work?")
  yes("Are you ready to relocate to Geneva?")
  yes("Can you see this being a long-term career for you?")
  yes("Shall we start with your CV?")
  yes("Did that work in the end?")
  // The closing question of an interview is a real one.
  yes("Do you have any questions for us?")
})

test("a question the speaker may still be in the middle of", () => {
  assert.equal(seemsUnfinished("Tell me about a time."), true)
  assert.equal(seemsUnfinished("Can you give me an example"), true)
  assert.equal(seemsUnfinished("So, tell me about a time when"), true)
  assert.equal(seemsUnfinished("What would you do if"), true)
  assert.equal(seemsUnfinished("Can you walk me through your"), true)
  // Finished ones, including those that happen to end on "time".
  assert.equal(seemsUnfinished("Tell me about a time you disagreed with a colleague."), false)
  assert.equal(seemsUnfinished("What do you do in your spare time?"), false)
  assert.equal(seemsUnfinished("Why do you want to work in energy trading"), false)
  assert.equal(seemsUnfinished("Thanks for that. What did you study?"), false)
  assert.equal(seemsUnfinished("Tell me what motivates you."), false)
  // A question mark from the speech-to-text settles it.
  assert.equal(seemsUnfinished("And what is that about?"), false)
  // Finished, but ending on a word that usually is not the end: the
  // caller waits a moment for more and then answers it anyway.
  assert.equal(seemsUnfinished("Tell me more about that."), true)
})

test("splitting into sentences", () => {
  assert.deepEqual(sentences("You built a team. What was hardest? Take your time."), [
    "You built a team.",
    "What was hardest?",
    "Take your time."
  ])
  assert.deepEqual(sentences("Revenue grew 3.5 times. Why?"), ["Revenue grew 3.5 times.", "Why?"])
  assert.deepEqual(sentences("no closing mark here"), ["no closing mark here"])
  assert.deepEqual(sentences("   "), [])
})

test("the question an utterance ends on", () => {
  assert.equal(
    closingQuestion("Thanks for that. You mentioned you built a team. What was the hardest part of that?"),
    "You mentioned you built a team. What was the hardest part of that?"
  )
  // Two questions in one breath stay together.
  assert.equal(closingQuestion("Why energy? And why us in particular?"), "Why energy? And why us in particular?")
  // Still talking: what was said last is not a question, and there is too
  // much of it to be a remark.
  assert.equal(
    closingQuestion(
      "What do we do here? We trade power and gas across Europe. The desk is about twenty people. We cover the whole curve."
    ),
    null
  )
  assert.equal(closingQuestion("We will come back to you by Friday."), null)
  assert.equal(closingQuestion(""), null)
  // A filler word trailing after the question is not part of it.
  assert.equal(closingQuestion("What made you apply for this role? So."), "What made you apply for this role?")
  assert.equal(closingQuestion("What made you apply for this role? Yeah. OK."), "What made you apply for this role?")
  // A bare "Why?" takes the sentence it is about along.
  assert.equal(closingQuestion("You left Acme Ltd after a year. Why?"), "You left Acme Ltd after a year. Why?")
  // Asked to wait: there is nothing to answer.
  assert.equal(closingQuestion("Actually, give me a second to find your CV."), null)
  // "Why?" asked of oneself, and answered, is not a question.
  assert.equal(closingQuestion("We are moving into power. Why? Because that is where the margin is."), null)
})

test("which questions are about the person, though they do not say you", () => {
  assert.equal(asksAboutPerson("Why energy?"), true)
  assert.equal(asksAboutPerson("Perfect. Why this firm in particular?"), true)
  assert.equal(asksAboutPerson("Energy is a tough market. Why energy?"), true)
  assert.equal(asksAboutPerson("Describe a time when a project went wrong."), true)
  assert.equal(asksAboutPerson("Why do power prices go negative?"), false)
  assert.equal(asksAboutPerson("Why are prices negative?"), false)
  assert.equal(asksAboutPerson("Describe how a heat pump works."), false)
  assert.equal(asksAboutPerson("Give the time complexity of quicksort."), false)
  assert.equal(asksAboutPerson("What is contango?"), false)
})

test("a remark after the question travels with it", () => {
  assert.equal(
    closingQuestion("Tell me about a time you made a decision without all the information. Take your time."),
    "Tell me about a time you made a decision without all the information. Take your time."
  )
  assert.equal(
    closingQuestion("Tell me about a time you failed. It can be from work or from university."),
    "Tell me about a time you failed. It can be from work or from university."
  )
  assert.equal(
    closingQuestion("What's your biggest weakness? And please don't say you're a perfectionist."),
    "What's your biggest weakness? And please don't say you're a perfectionist."
  )
})

test("a long lead-up is dropped before the question is", () => {
  // Three questions in a row, each long: the earliest go first.
  const first = "Why did you choose that subject over the others you could have read at that particular university?"
  const second = "What did you find hardest about the taught modules in the second and third years of the course?"
  const third = "And how would you say that has prepared you for a junior role on a commodity trading desk like this one?"
  const picked = closingQuestion(`${first} ${second} ${third}`, 40)
  assert.ok(picked.endsWith(third))
  assert.ok(!picked.includes(first))
  // The question itself is never cut, however long.
  const long = `Tell me about ${Array.from({ length: 60 }, (_, i) => `thing${i}`).join(" ")}.`
  assert.equal(closingQuestion(`Thanks. ${long}`, 40), long)
})

test("the last question in a piece of text", () => {
  assert.equal(lastQuestionIn("Why energy? Take your time."), "Why energy?")
  assert.equal(lastQuestionIn("We trade power."), null)
})

test("the question in text read from a screen", () => {
  assert.equal(
    questionInLines([
      "Meeting chat",
      "Sarah Mitchell 14:31",
      "Could you tell us about a time you had",
      "to make a decision without having all",
      "the information you wanted?",
      "Tom Reed 14:32",
      "Take your time.",
      "Mute",
      "Leave"
    ]),
    "Could you tell us about a time you had to make a decision without having all the information you wanted?"
  )
  assert.equal(questionInLines(["Mute", "Stop video", "Share screen"]), null)
  // The newest question wins, and a line that opens with a capital does
  // not cut a wrapped question in two.
  const lines = [
    "Why do you want to work in energy?",
    "Alex 10:02",
    "Because of my time at",
    "Acme Ltd.",
    "Interviewer 10:03",
    "And what did you learn at",
    "Acme Ltd about pricing risk?"
  ]
  assert.equal(questionInLines(lines), "And what did you learn at Acme Ltd about pricing risk?")
  assert.equal(questionSpan(lines).last, 6)
})

test("screen text is cut to fit, around the question when there is one", () => {
  const lines = Array.from({ length: 50 }, (_, i) => `Line number ${i} of the page, some words.`)
  assert.equal(clipLines(lines, 100000).length, 50)
  const top = clipLines(lines, 400)
  assert.equal(top[0], lines[0])
  assert.ok(top.join("\n").length <= 400)
  const around = clipLines(lines, 400, 40)
  assert.ok(around.includes(lines[40]))
  assert.ok(around.includes(lines[39]))
  assert.ok(around.join("\n").length <= 400)
  assert.ok(!around.includes(lines[0]))
  // A place past the end is treated as no place at all.
  assert.equal(clipLines(lines, 400, 99)[0], lines[0])
})
