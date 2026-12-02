// Tests hearing a question without a call, a microphone or any
// permission: a spoken question is made with macOS's `say`, played into
// the helper's recogniser at the speed of speech, and what the helper
// prints is passed through the app's own Hearing logic. The test checks
// that the question comes out once, word for word, and how soon after the
// speaker stopped.
//
// Two things it does not cover. Capturing the Mac's sound, which needs
// the macOS permission (see test-capture.mjs). And the part of the app that
// starts the helper and reads its lines (Listener), which has its own
// tests in test-listener.mjs. Run with: npm test
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { Hearing } = require(path.join(root, "dist-electron/Hearing.js"))
const helper = path.join(root, "dist-native/fc-helper")

const RATE = 16000
const CHUNK = RATE / 10 // 100 ms of samples
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The samples of a 16 kHz, 16-bit, one-channel WAV file.
function samplesOf(file) {
  const data = fs.readFileSync(file)
  let at = 12
  while (at + 8 <= data.length) {
    const size = data.readUInt32LE(at + 4)
    if (data.toString("latin1", at, at + 4) === "data") return data.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size % 2)
  }
  throw new Error("No sound data in the WAV file.")
}

// Speaks `text` into the helper and returns what the app would have done
// with it. "Daniel" is the name of macOS's British voice.
async function hear(text, voice = "Daniel") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "free-cluely-listen-"))
  const wav = path.join(dir, "speech.wav")
  try {
    execFileSync("/usr/bin/say", ["-v", voice, "--file-format=WAVE", `--data-format=LEI16@${RATE}`, "-o", wav, text])
    const speech = samplesOf(wav)

    const child = spawn(helper, ["transcribe", "--locale", "en-GB"], { stdio: ["pipe", "pipe", "pipe"] })
    const questions = []
    const finals = []
    let ready
    const isReady = new Promise((resolve) => (ready = resolve))
    const hearing = new Hearing({
      pauseMs: 2500,
      forgetMs: 15000,
      onQuestion: (question) => questions.push({ question, at: performance.now() }),
      onText: () => {}
    })

    let buffer = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        const event = JSON.parse(line)
        if (event.type === "ready") ready()
        else if (event.type === "partial") hearing.partial(event.text)
        else if (event.type === "final") {
          finals.push(event.text)
          hearing.final(event.text)
        } else if (event.type === "pause") hearing.stopped()
        else if (event.type === "error") throw new Error(event.message)
      }
    })

    await isReady
    // Sound leaves at the pace of speech: each 100 ms chunk is due 100 ms
    // after the one before.
    const started = performance.now()
    let sent = 0
    const send = async (pcm) => {
      child.stdin.write(pcm)
      sent += pcm.length / 2
      const due = started + (sent / RATE) * 1000
      const wait = due - performance.now()
      if (wait > 0) await sleep(wait)
    }
    const silence = Buffer.alloc(CHUNK * 2)
    for (let i = 0; i < 10; i++) await send(silence)
    for (let at = 0; at < speech.length; at += CHUNK * 2) await send(speech.subarray(at, at + CHUNK * 2))
    const speechEnded = performance.now()
    for (let i = 0; i < 30; i++) await send(silence)
    child.stdin.end()
    await new Promise((resolve) => child.on("exit", resolve))
    hearing.reset()

    return {
      heard: finals.join(" ").replace(/\s+/g, " ").trim(),
      finals,
      questions: questions.map((q) => q.question),
      // How long after the last word the question was ready to answer:
      // the first one passed on, and the last.
      waitMs: questions.length ? Math.round(questions[0].at - speechEnded) : null,
      lastWaitMs: questions.length ? Math.round(questions.at(-1).at - speechEnded) : null
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const usable = fs.existsSync(helper) && fs.existsSync("/usr/bin/say")

test("a spoken question is heard word for word and passed on once", { skip: !usable, timeout: 60000 }, async () => {
  const result = await hear(
    "Thanks for that. Can you tell me about a time you had to make a decision without having all the information?"
  )
  console.log(`  heard: ${result.heard}\n  ready to answer ${result.waitMs} ms after the last word`)
  assert.equal(result.questions.length, 1)
  assert.match(result.questions[0], /tell me about a time you had to make a decision without having all the information\?$/i)
  assert.ok(result.waitMs < 1500, `the question took ${result.waitMs} ms to arrive after the speech ended`)
})

test("a spoken statement is heard and not passed on", { skip: !usable, timeout: 60000 }, async () => {
  const result = await hear("We trade power and gas across Europe, and the desk is about twenty people.")
  console.log(`  heard: ${result.heard}`)
  assert.match(result.heard, /power and gas/i)
  assert.deepEqual(result.questions, [])
})

test("a long pause after the opening of a question does not send half of it", { skip: !usable, timeout: 60000 }, async () => {
  const result = await hear(
    "Tell me about a time [[slnc 900]] when you had to deal with a difficult supplier, and how you handled it."
  )
  console.log(`  heard: ${result.heard}\n  passed on: ${JSON.stringify(result.questions)}`)
  assert.equal(result.questions.length, 1)
  assert.match(result.questions[0], /^Tell me about a time/i)
  assert.match(result.questions[0], /difficult supplier/i)
})

// These two guard against a fault found on the way: telling the recogniser
// to settle at each pause (SpeechAnalyzer.finalize) damaged its text for
// the stretch after it (",....." or ",... you choose it who?"). The helper
// now hands it silence instead. See the top of speech.swift.
test("speech after a pause is heard as it was said, every time", { skip: !usable, timeout: 90000 }, async () => {
  const result = await hear(
    "What did you study at university? [[slnc 900]] And why did you choose it? [[slnc 1200]] And would you choose it again?"
  )
  console.log(`  heard: ${JSON.stringify(result.finals)}\n  passed on: ${JSON.stringify(result.questions)}`)
  assert.deepEqual(
    result.finals.map((text) => text.toLowerCase()),
    ["what did you study at university?", "and why did you choose it?", "and would you choose it again?"]
  )
  assert.match(result.questions.at(-1), /would you choose it again\?$/i)
})

test("a long turn after a pause keeps its opening words", { skip: !usable, timeout: 90000 }, async () => {
  const result = await hear(
    "Thanks for joining us today. [[slnc 900]] We are a trading firm that trades power and gas across Europe, and the desk you would be joining is about twenty people. So, with that in mind, why do you want to work in energy trading?"
  )
  console.log(`  heard: ${JSON.stringify(result.finals)}\n  ready to answer ${result.lastWaitMs} ms after the last word`)
  assert.match(result.heard, /^Thanks for joining us today\. We are a trading firm that trades power and gas across Europe/i)
  assert.ok(!/[,.]\s*[,.]/.test(result.heard), "stray punctuation was left in the text")
  assert.equal(result.questions.length, 1)
  assert.match(result.questions[0], /why do you want to work in energy trading\?$/i)
  assert.ok(result.lastWaitMs < 1500, `the question took ${result.lastWaitMs} ms to arrive after the speech ended`)
})

test("damaged settled text is mended from the live text", { skip: !usable }, () => {
  const mend = (settled, live) => JSON.parse(execFileSync(helper, ["mend", settled, live]).toString())
  // Opening words lost: put back from the live text.
  assert.deepEqual(mend(",... you choose that subject over the others.", "And why did you choose that subject over the others and then"), {
    damaged: true,
    text: "And why did you choose that subject over the others."
  })
  // Only the stray opening to take off.
  assert.deepEqual(mend(".. we are a trading firm that buys power", "We are a trading firm that buys power and gas"), {
    damaged: true,
    text: "We are a trading firm that buys power"
  })
  // Sound text is left alone.
  assert.deepEqual(mend(" The role is a graduate role.", " The role is a"), { damaged: false, text: "The role is a graduate role." })
  // Nothing to go on: the stray opening still comes off.
  assert.deepEqual(mend(", so tell me about yourself.", ""), { damaged: true, text: "So tell me about yourself." })
})

test("a question in an American voice, with a pause in the middle", { skip: !usable, timeout: 60000 }, async () => {
  const result = await hear(
    "So, why do you want to work in energy trading, [[slnc 400]] and why this firm in particular?",
    "Samantha"
  )
  console.log(`  heard: ${result.heard}\n  ready to answer ${result.waitMs} ms after the last word`)
  assert.equal(result.questions.length, 1)
  assert.match(result.questions[0], /why do you want to work in energy trading/i)
  assert.match(result.questions[0], /why this firm in particular\?$/i)
})
