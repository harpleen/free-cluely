// Tests for electron/Listener.ts: starting, stopping and restarting the
// helper, and what is done with the lines it prints. A stand-in helper
// (scripts/stand-in-helper.mjs) plays the helper's part, so no sound,
// permission or speech recogniser is involved. Run with: npm test
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")
const { Listener } = require(path.join(root, "dist-electron/Listener.js"))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, ms = 5000) => {
  for (let waited = 0; waited < ms; waited += 20) {
    if (check()) return true
    await sleep(20)
  }
  return check()
}

// The stand-in is a script, and the Listener runs one program with fixed
// arguments, so each test gets a small launcher that runs the stand-in
// with that test's script. It also counts how many times it is run.
function standIn(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "free-cluely-listener-"))
  const launcher = path.join(dir, "helper")
  const count = path.join(dir, "count")
  const quoted = JSON.stringify(script).replace(/'/g, "'\\''")
  // The folder's name is passed as a last argument the stand-in ignores,
  // so that running() below can find this test's helper among processes.
  fs.writeFileSync(
    launcher,
    `#!/bin/sh\necho started >> "${count}"\nexec "${process.execPath}" "${path.join(here, "stand-in-helper.mjs")}" "$1" '${quoted}' "${dir}"\n`,
    { mode: 0o755 }
  )
  return {
    launcher,
    dir,
    timesStarted: () => (fs.existsSync(count) ? fs.readFileSync(count, "utf8").trim().split("\n").length : 0),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  }
}

const running = (dir) => {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", dir]).toString().trim().split("\n").filter(Boolean).length
  } catch {
    return 0
  }
}

function listen(script, auto = true) {
  const helper = standIn(script)
  const questions = []
  const states = []
  const listener = new Listener({ onQuestion: (q) => questions.push(q), onState: (s) => states.push(s) }, auto, {
    helper: helper.launcher
  })
  return { helper, questions, states, listener }
}

test("a heard question is passed on, and the helper stays up until stopped", { timeout: 20000 }, async () => {
  const { helper, questions, listener } = listen([
    { after: 50, line: { type: "ready" } },
    { after: 50, line: { type: "partial", text: "What did you" } },
    { after: 50, line: { type: "final", text: "What did you study at university?" } },
    { after: 10, line: { type: "pause" } }
  ])
  try {
    listener.start()
    assert.equal(listener.getState().starting, true)
    assert.ok(await until(() => questions.length === 1))
    assert.deepEqual(questions, ["What did you study at university?"])
    assert.equal(listener.getState().on, true)
    assert.equal(listener.getState().heard, "What did you study at university?")
    // Still running a second later: it has its lifeline.
    await sleep(1000)
    assert.equal(listener.getState().on, true)
    assert.equal(listener.getState().error, null)
    listener.stop()
    assert.equal(listener.getState().on, false)
    assert.ok(await until(() => running(helper.dir) === 0), "the helper was left running")
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("with Auto off the question is kept for answer-now, not passed on", { timeout: 20000 }, async () => {
  const { helper, questions, listener } = listen(
    [
      { after: 50, line: { type: "ready" } },
      { after: 50, line: { type: "final", text: "Why do you want this job?" } },
      { after: 10, line: { type: "pause" } }
    ],
    false
  )
  try {
    listener.start()
    assert.ok(await until(() => listener.getState().heard !== ""))
    await sleep(200)
    assert.deepEqual(questions, [])
    assert.equal(listener.recent().text, "Why do you want this job?")
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("after Reset the words heard before it are not the lead-up of the next question", { timeout: 20000 }, async () => {
  const { helper, listener } = listen(
    [
      { after: 50, line: { type: "ready" } },
      { after: 50, line: { type: "final", text: "What is 7 times 8?" } },
      { after: 10, line: { type: "pause" } },
      { after: 50, line: { type: "final", text: "There are six of them in the box." } },
      { after: 10, line: { type: "pause" } },
      // Reset is pressed here (the test waits for the line above).
      { after: 800, line: { type: "final", text: "What is 12% of 350?" } },
      { after: 10, line: { type: "pause" } }
    ],
    false
  )
  try {
    listener.start()
    assert.ok(await until(() => listener.getState().heard.includes("six of them")))
    listener.forget()
    assert.equal(listener.getState().heard, "")
    assert.equal(listener.getState().on, true)
    assert.equal(listener.recent().text, "")
    assert.ok(await until(() => listener.getState().heard.includes("350")))
    assert.equal(listener.recent().text, "What is 12% of 350?")
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a line split across two writes is still read", { timeout: 20000 }, async () => {
  const whole = JSON.stringify({ type: "final", text: "How did you set the prices?" })
  const { helper, questions, listener } = listen([
    { after: 50, line: { type: "ready" } },
    { after: 50, raw: whole.slice(0, 20) },
    { after: 100, raw: `${whole.slice(20)}\n` },
    { after: 10, raw: "this is not one of ours\n" },
    { after: 10, line: { type: "pause" } }
  ])
  try {
    listener.start()
    assert.ok(await until(() => questions.length === 1))
    assert.deepEqual(questions, ["How did you set the prices?"])
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

// The next three are about one rule: the app never asks macOS for the
// Mac's sound a second time by itself. A request macOS cannot put to
// anyone holds up the Mac's audio for every program.
test("a refusal by macOS is shown in plain words and is not tried again", { timeout: 30000 }, async () => {
  const { helper, listener } = listen([
    { after: 50, line: { type: "error", code: "permission", message: "not allowed (560492391)" } },
    { after: 10, exit: 77 }
  ])
  try {
    listener.start()
    assert.ok(await until(() => !listener.getState().starting))
    assert.equal(listener.getState().on, false)
    assert.match(listener.getState().error, /has not allowed/)
    assert.match(listener.getState().error, /System Settings > Privacy & Security > Screen & System Audio Recording/)
    // Longer than any wait between tries there has ever been in this app.
    await sleep(8000)
    assert.equal(helper.timesStarted(), 1)
    assert.equal(running(helper.dir), 0)
    // Pressing Listen again is the user asking again: one more try.
    listener.toggle()
    assert.ok(await until(() => helper.timesStarted() === 2))
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a helper that stops before it has heard anything is not started again", { timeout: 20000 }, async () => {
  const { helper, listener } = listen([
    { after: 50, line: { type: "error", message: "The speech recogniser stopped." } },
    { after: 50, exit: 75 }
  ])
  try {
    listener.start()
    assert.ok(await until(() => !listener.getState().starting))
    await sleep(1500)
    assert.equal(helper.timesStarted(), 1)
    assert.equal(listener.getState().on, false)
    assert.equal(listener.getState().error, "The speech recogniser stopped.")
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("Listen pressed off and on while macOS may be asking says so before it asks again", { timeout: 20000 }, async () => {
  const { helper, listener } = listen([{ after: 1000, line: { type: "ready" } }]) // macOS is waiting for an answer
  try {
    listener.toggle()
    assert.ok(await until(() => helper.timesStarted() === 1))
    assert.equal(listener.getState().starting, true)
    listener.toggle() // off, before it had begun to hear
    assert.equal(listener.getState().starting, false)
    listener.toggle() // and on again
    assert.match(listener.getState().error, /may still be asking/)
    assert.equal(helper.timesStarted(), 1)
    // Pressed once more, it goes ahead.
    listener.toggle()
    assert.ok(await until(() => listener.getState().on))
    assert.equal(helper.timesStarted(), 2)
    // Once it has been heard, macOS has said yes, and off and on are quick.
    listener.toggle()
    listener.toggle()
    assert.equal(listener.getState().error, null)
    assert.equal(listener.getState().starting, true)
    listener.toggle()
    listener.toggle()
    assert.equal(listener.getState().starting, true)
    assert.ok(await until(() => listener.getState().on))
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a helper kept waiting by macOS starts listening when it is let through", { timeout: 20000 }, async () => {
  // The first press of Listen: the helper says nothing while macOS has
  // its question on screen, then carries on when Allow is clicked.
  const { helper, questions, listener } = listen([
    { after: 1200, line: { type: "ready" } },
    { after: 30, line: { type: "final", text: "Why do you want this job?" } },
    { after: 10, line: { type: "pause" } }
  ])
  try {
    listener.start()
    await sleep(600)
    assert.equal(listener.getState().starting, true)
    assert.equal(listener.getState().error, null)
    assert.ok(await until(() => questions.length === 1))
    assert.equal(listener.getState().on, true)
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a helper that stops by itself is reported, with what it last said", { timeout: 20000 }, async () => {
  const { helper, listener } = listen([
    { after: 50, line: { type: "ready" } },
    { after: 50, complain: "first complaint" },
    { after: 50, complain: "out of memory" },
    { after: 50, exit: 3 }
  ])
  try {
    listener.start()
    assert.ok(await until(() => listener.getState().error !== null))
    assert.equal(listener.getState().on, false)
    assert.equal(listener.getState().error, "Listening stopped by itself (code 3). out of memory")
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a helper that asks to be started again is, but not for ever", { timeout: 30000 }, async () => {
  const { helper, listener, states } = listen([
    { after: 50, line: { type: "ready" } },
    { after: 100, exit: 75 }
  ])
  try {
    listener.start()
    // It is started again three times, then given up on.
    assert.ok(await until(() => listener.getState().error !== null, 15000))
    assert.equal(helper.timesStarted(), 4)
    const cameOn = states.filter((s, i) => s.on && !states[i - 1]?.on)
    assert.equal(cameOn.length, 4)
    // While it is being started again it is not said to be listening.
    assert.equal(states.some((s) => s.on && s.starting), false)
    assert.match(listener.getState().error, /stopped by itself \(code 75\)/)
    assert.ok(await until(() => running(helper.dir) === 0))
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("a fault the helper gets over is taken down when words arrive again", { timeout: 20000 }, async () => {
  const { helper, listener } = listen([
    { after: 50, line: { type: "ready" } },
    { after: 50, line: { type: "error", message: "The speech recogniser could not finish a sentence." } },
    { after: 300, line: { type: "partial", text: "Carrying on" } }
  ])
  try {
    listener.start()
    assert.ok(await until(() => listener.getState().error !== null))
    assert.ok(await until(() => listener.getState().heard === "Carrying on"))
    assert.equal(listener.getState().error, null)
    assert.equal(listener.getState().on, true)
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("words printed by a helper that has been stopped are not acted on", { timeout: 20000 }, async () => {
  // One slow to stop: it goes on to print what it was about to print.
  const { helper, questions, listener } = listen([
    { after: 0, deaf: true },
    { after: 50, line: { type: "ready" } },
    { after: 400, line: { type: "final", text: "What are your salary expectations?" } },
    { after: 10, line: { type: "pause" } },
    { after: 300, exit: 0 }
  ])
  try {
    listener.start()
    assert.ok(await until(() => listener.getState().on))
    listener.stop() // before the question is printed
    await sleep(200)
    assert.equal(running(helper.dir), 1, "the stand-in was meant to be slow to stop")
    await sleep(900)
    assert.deepEqual(questions, [])
    assert.equal(listener.getState().heard, "")
    assert.equal(listener.getState().on, false)
    assert.equal(listener.getState().error, null)
  } finally {
    listener.stop()
    helper.cleanup()
  }
})

test("starting twice runs one helper; a missing helper is said plainly", { timeout: 20000 }, async () => {
  const { helper, listener } = listen([{ after: 50, line: { type: "ready" } }])
  try {
    listener.start()
    listener.start()
    assert.ok(await until(() => listener.getState().on))
    assert.equal(running(helper.dir), 1)
  } finally {
    listener.stop()
    helper.cleanup()
  }
  const none = new Listener({ onQuestion: () => {}, onState: () => {} }, true, { helper: "/nonexistent/fc-helper" })
  none.start()
  assert.ok(await until(() => none.getState().error !== null))
  assert.equal(none.getState().on, false)
})
