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
  asksAboutTheUser,
  conversationKind,
  clipLines,
  closingQuestion,
  lastQuestionIn,
  leansOnEarlier,
  looksLikeQuestion,
  opensAsFollowUp,
  picksUpEarlier,
  questionInLines,
  questionSpan,
  seemsUnfinished,
  sentences,
  thinkingKind,
  wantsCheck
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
  assert.equal(asksAboutPerson("What is the chance of two heads in three tosses? Give an exact answer."), false)
  assert.equal(asksAboutPerson("Find x to the nearest tenth. Give 3 significant figures."), false)
  assert.equal(asksAboutPerson("Give the exact value."), false)
  assert.equal(asksAboutPerson("Give an example of a time you led."), true)
  assert.equal(asksAboutPerson("Give the teamwork answer."), true)
  assert.equal(asksAboutPerson("Give the exact expected value."), false)
})

test("which questions get the code check", () => {
  for (const sum of [
    "What is 17% of 340?",
    "A fair die is rolled twice. What is the probability that the two scores add to nine? Give an exact answer.",
    "Find the derivative of x^2 sin x at x = 2.",
    "You have 3 red and 5 blue balls and draw two without putting any back. How likely is a pair?",
    "What is the square root of 50? Give three significant figures.",
    "What is 100 divided by 7? Give two decimal places.",
    "What is 22 divided by 7? Give to 2 decimal places.",
    "What is 14 over 49? Give a simplified fraction.",
    "What is the mean of 3 and 8? Give your final numeric answer.",
    "You roll two fair dice. What is the probability that the total is seven?",
    "You put 1,000 pounds in at 5 percent a year. What do you have after two years?",
    "You worked 8 hours at 12 pounds an hour. What is the pay?"
  ]) {
    assert.equal(wantsCheck(sum), true, `should be checked: ${sum}`)
  }
  for (const other of [
    "Tell me about yourself.",
    "How long did you work there, and what was your role?",
    "Describe a time when you had two deadlines.",
    "Given a list of 24 hourly prices, write a Python function that finds the best single trade.",
    "What is backwardation, in two sentences?",
    "Why energy?",
    "Can you describe a time when you managed two or three projects at once?",
    "How many internships have you done in the past 2 years?",
    "In one or two sentences, why this firm?",
    "Where do you want to be in five or ten years?",
    "Can you tell me what happened between 2020 and 2022?",
    "What is the single biggest determinant of electricity prices?",
    "What is the difference between a 2-year and a 10-year Treasury yield?",
    "What was your GPA in years 1 and 2?",
    "What was my average grade across my 3 years?",
    "Summarise the 2 internships and 3 projects on the CV.",
    "How much did the system you built save over 2 years, or 3?",
    "How many sites have you worked on, 2 or 3?",
    "Give me two strengths and one weakness.",
    "On a scale of 1 to 5, how would you rate your typing?",
    "Would you rather work in a team of five or in a team of two?"
  ]) {
    assert.equal(wantsCheck(other), false, `should not be checked: ${other}`)
  }
  for (const puzzle of [
    "What is the probability that two random points on a stick leave pieces that make a triangle?",
    "What is the integral of x e^x?"
  ]) {
    assert.equal(wantsCheck(puzzle), true, `should be checked: ${puzzle}`)
  }
})

test("which questions lean on the one before", () => {
  assert.equal(leansOnEarlier("And with three dice?"), true)
  assert.equal(leansOnEarlier("What is half of that?"), true)
  assert.equal(leansOnEarlier("What if the price is 40 instead of 30, with 500 lots?"), true)
  assert.equal(leansOnEarlier("A tank holds 400 litres and fills at 5 litres a minute. How long until it is full?"), false)
  for (const followUp of [
    "Okay, and with four dice?",
    "Good. So how much would you have after three years?",
    "Great. And now with four coins?",
    "With a third die, what is the probability?",
    "Add 20 to your answer and divide by 4.",
    "What's 10% of the result?",
    "What is 3 times that, plus 1 more?",
    "Now take 15% off that and add 20.",
    "Do the same with 4 people and 6 hats.",
    "If it rises by another 5% and then falls 10%, where is it?",
    "What is the probability for part b?",
    "Great answer. And with 5 red and 3 blue?",
    "Thanks for that. Now with 4 dice and 2 sixes?",
    "Good answer, and with 8 red and 2 blue?",
    "And what is 10% of 500 on top?",
    "Make it 5 red and 3 blue.",
    "For 12 and 15?",
    "Try 5 and 7.",
    "Suppose the rate is 6% and the term is 10 years, what does it come to?",
    "If there were 7 red and 2 green, how likely is a pair?"
  ]) {
    assert.equal(leansOnEarlier(followUp), true, `should lean: ${followUp}`)
  }
  for (const whole of [
    "The planes x + y + z = 5 and x - y + 2z = 3 meet in a line. How far is the origin from that line?",
    "But first, what is 45 times 12?",
    "A share closed at 105 after rising 5% on the previous day. Where did it start?",
    "What is the probability that a family with 3 children has 2 girls?",
    "Pens cost 2 pounds. And pads cost 5 pounds. How much are 3 of each?"
  ]) {
    assert.equal(leansOnEarlier(whole), false, `should not lean: ${whole}`)
  }
})

test("which questions say by their words that they carry on", () => {
  for (const followUp of ["And with three dice?", "What is half of that?", "That's right. And with 4 dice?"]) {
    assert.equal(opensAsFollowUp(followUp), true, `should carry on: ${followUp}`)
  }
  for (const first of ["But first, what is 45 times 12?", "A coin is tossed 3 times. How likely is it to show 2 heads?"]) {
    assert.equal(opensAsFollowUp(first), false, `should stand alone: ${first}`)
  }
  // A long run of spaces after a figure must not stall the rules.
  const started = Date.now()
  assert.equal(opensAsFollowUp(`And what is 1${" ".repeat(19900)}x`), true)
  assert.ok(Date.now() - started < 100)
})

test("which questions pick up the one before", () => {
  for (const followUp of [
    "Talk me through how you got that figure.",
    "Are you sure?",
    "And with three dice?",
    "What is half of that?",
    "Why?",
    "Is this right?",
    "Show the working.",
    "Can you check the maths?",
    "Could you double check?",
    "Walk me through the calculation.",
    "Round to the nearest whole number.",
    "Why is the answer so low?"
  ]) {
    assert.equal(picksUpEarlier(followUp), true, `should pick up: ${followUp}`)
  }
  for (const fresh of [
    "Tell me about yourself.",
    "What salary were you on in your last role?",
    "Why energy?",
    "Now, tell me about yourself.",
    "OK, now why energy?",
    "And why do you want this role?",
    "Then tell me about a time you failed.",
    "What is the result of tossing two coins?",
    "What is the probability that a die shows a six?",
    "A tank holds 400 litres and fills at 5 litres a minute. How long until it is full?"
  ]) {
    assert.equal(picksUpEarlier(fresh), false, `should not pick up: ${fresh}`)
  }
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

test("a set-up of several sentences travels whole with the question", () => {
  // Figures spread over the sentences before the question.
  assert.equal(
    closingQuestion("Wind is 20 pounds a unit. Solar is 30 pounds a unit. The mix is 60% wind. What is the average price?"),
    "Wind is 20 pounds a unit. Solar is 30 pounds a unit. The mix is 60% wind. What is the average price?"
  )
  // No figures, but a story the question needs.
  assert.equal(
    closingQuestion(
      "There are two boxes, one with a prize. You pick a box. I open the other box and show it is empty. What is the chance you picked the prize?"
    ),
    "There are two boxes, one with a prize. You pick a box. I open the other box and show it is empty. What is the chance you picked the prize?"
  )
  // A fragment with a question mark keeps the question before it.
  assert.equal(
    closingQuestion("How many piano tuners work in Leeds? Roughly? Give me a range."),
    "How many piano tuners work in Leeds? Roughly? Give me a range."
  )
  // It stops at a remark that closes what came before, and at an earlier
  // question that was asked and answered.
  assert.equal(
    closingQuestion("Great, thanks. Gas is 40 a unit. The plant is half efficient. What does the power cost?"),
    "Gas is 40 a unit. The plant is half efficient. What does the power cost?"
  )
  assert.equal(
    closingQuestion("Did you enjoy the course? I see you moved to Leeds. The office there has ten people. Would you move again?"),
    "I see you moved to Leeds. The office there has ten people. Would you move again?"
  )
  // "So, coal is 30." has a figure: it is set-up, not a remark.
  assert.equal(closingQuestion("So, coal is 30. The plant is 40% efficient. What is its fuel cost?"), "So, coal is 30. The plant is 40% efficient. What is its fuel cost?")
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

test("each kind of question is told apart for the thinking Gemini is given", () => {
  // Made-up questions, none from a test bank.
  assert.equal(thinkingKind("Roughly how many petrol stations are there in France? Give me a range."), "estimate")
  assert.equal(thinkingKind("How many tonnes of coffee does Germany drink in a year?"), "estimate")
  assert.equal(thinkingKind("What is 18% of 450?"), "sum")
  assert.equal(thinkingKind("A bag has 4 red and 6 blue balls. What is the probability of drawing two red without replacement?"), "sum")
  assert.equal(thinkingKind("Tell me about a time you disagreed with your manager."), "person")
  assert.equal(thinkingKind("Why do you want to work on a trading desk?"), "person")
  assert.equal(thinkingKind("What is contango?"), "other")
  assert.equal(thinkingKind("Explain the difference between a forward and a future."), "other")
})

test("reasoning about power and gas markets is told apart from sums, definitions and questions about the person", () => {
  // Made up for 2.1.1, none from a test bank.
  const energy = (q) => assert.equal(thinkingKind(q), "energy", q)
  const not = (q, kind) => assert.equal(thinkingKind(q), kind, q)
  energy("Spanish solar output is forecast to double tomorrow afternoon. What happens to Spanish day-ahead power prices in those hours, and why?")
  energy("Power is 80 euros a megawatt hour, gas is 30 and the plant is 50% efficient. What is the spark spread, and would you run it?")
  energy("You are short 20 MW of Dutch baseload for next week and a cold snap is forecast. Do you hold, and why?")
  energy("Why would a gas curve flip from contango to backwardation in a cold winter?")
  energy("A 50 MW battery is full and evening prices are expected to spike. Should it discharge now or wait?")
  // A definition with no scenario stays with the explanations.
  not("What is contango?", "other")
  not("What is a forward contract?", "other")
  // A plain trade in megawatt hours stays a sum.
  not("You buy 300 megawatt hours at £61 and sell at £58. What is your profit or loss?", "sum")
  not("You buy 50 therms of gas at 70 pence a therm and sell at 76 pence. What is your profit?", "sum")
  // About the person, even in the words of the market.
  not("Tell me about your experience of trading power markets.", "person")
  not("Describe a time you managed risk on a gas position.", "person")
  // Estimates keep their own kind (and their own model).
  not("Roughly how much electricity does Spain use in a year? Give me a range in TWh.", "estimate")
})

test("a question naming the GB electricity market goes to the energy route, even a plain definition (2.2.0)", () => {
  // Made up for 2.2.0, none from a test bank. 2.1.2 sent such definitions to
  // Flash-Lite, so the stage 3 notes questions split between two models.
  const energy = (q) => assert.equal(thinkingKind(q), "energy", q)
  const not = (q, kind) => assert.equal(thinkingKind(q), kind, q)
  energy("What does Elexon do?")
  energy("Explain Gate Closure in one sentence.")
  energy("Who pays when a supplier ends up short in a settlement period?")
  energy("What is the Net Imbalance Volume?")
  energy("Why might an interconnector flow from France into Great Britain?")
  energy("How is the imbalance price built up?")
  // Sums, probability and sequences keep their kind.
  not("What is 18% of 450?", "sum")
  not("What comes next: 3, 9, 27, 81?", "sum")
  not("A bag has 4 red and 6 blue balls. What is the probability of drawing two red without replacement?", "sum")
  // A bid or an offer alone is a quote, not the GB market.
  not("You quote a bid of 99 and an offer of 101 on 20 lots. Someone hits your bid. What is your position?", "sum")
  // About the person, even in the market's words.
  not("Tell me about a time you worked with the system operator on a project.", "person")
  not("Why do you want to work in electricity trading?", "person")
})

test("in a conversation on the energy route, a later turn stays on it unless it is plainly about the user (NEXT-13)", () => {
  // Made up, none from a test bank or the trader scenarios.
  const stays = (q) => assert.equal(conversationKind(q, true), "energy", q)
  const leaves = (q) => assert.equal(asksAboutTheUser(q), true, q)
  stays("Does that change what you'd do?")
  stays("Are you sure?")
  stays("Walk me through it.")
  stays("What would you do if the price doubled?")
  stays("And if it were 30 megawatt-hours?")
  stays("What is 18% of 450?")
  leaves("Tell me about yourself.")
  leaves("Why do you want this role?")
  leaves("What did you study at university?")
  leaves("What is your biggest weakness?")
  leaves("Describe a time when you worked in a team.")
  leaves("Why Cobblestone?")
  assert.equal(conversationKind("Why do you want this role?", true), "person")
  // With no energy turn before it, a question keeps its own route.
  assert.equal(conversationKind("Does that change what you'd do?", false), thinkingKind("Does that change what you'd do?"))
  assert.equal(conversationKind("What is 18% of 450?", false), "sum")
})
