// Tests that the app can start the listening helper, keep it running and
// stop it: the part of listening between the Listen button and the sound.
//
// It runs the helper's real capture code, but with the permission check
// skipped (--no-probe), so it works from a terminal that macOS has not
// allowed to record system audio; what it captures there is silence.
//
// It is not part of `npm test`, because starting a capture can make macOS
// ask whether the terminal may record system audio, and a test should not
// spring that on anyone. Run it on purpose, at the Mac, and if macOS asks,
// answer it at once: a question left unanswered can hold up sound for
// every program on the Mac (see electron/Listener.ts).
//
//   FREE_CLUELY_TEST_CAPTURE=1 node --test scripts/test-capture.mjs
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { Listener } = require(path.join(root, "dist-electron/Listener.js"))
const helper = path.join(root, "dist-native/fc-helper")

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const helpersRunning = () => {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", `${helper} listen`]).toString().trim().split("\n").filter(Boolean).length
  } catch {
    return 0 // pgrep exits with 1 when it finds nothing
  }
}

const wanted = process.env.FREE_CLUELY_TEST_CAPTURE === "1" && fs.existsSync(helper)

const listener = new Listener({ onQuestion: () => {}, onState: () => {} }, true, { helperArguments: ["--no-probe"] })
const started = async () => {
  for (let waited = 0; !listener.getState().on && !listener.getState().error && waited < 10000; waited += 50) await sleep(50)
  return listener.getState().on
}
let allowed = false // a helper has begun to capture, so macOS has no question open

test("the helper starts, stays up while the app holds it, and stops when told", { skip: !wanted, timeout: 30000 }, async () => {
  try {
    listener.start()
    assert.equal(listener.getState().starting, true)
    allowed = await started()
    assert.equal(listener.getState().error, null)
    assert.equal(listener.getState().on, true, "the helper never said it was ready")

    // It must still be there a few seconds on. (Started with no lifeline it
    // stops by itself straight away: the fault this test was written for.)
    await sleep(3000)
    assert.equal(listener.getState().on, true, `the helper stopped by itself: ${listener.getState().error}`)
    assert.equal(helpersRunning(), 1)

    // A second start while it is running changes nothing.
    listener.start()
    assert.equal(helpersRunning(), 1)
  } finally {
    listener.stop()
  }
  assert.equal(listener.getState().on, false)
  for (let waited = 0; helpersRunning() > 0 && waited < 3000; waited += 50) await sleep(50)
  assert.equal(helpersRunning(), 0, "a helper was left running after stop")
})

test("toggling on and off quickly leaves nothing behind", { skip: !wanted, timeout: 30000 }, async (t) => {
  // Several requests to macOS in a row: never while the first may still be
  // waiting for an answer.
  if (!allowed) return t.skip("the first test did not get as far as capturing")
  try {
    for (let i = 0; i < 3; i++) {
      listener.toggle()
      await sleep(150)
      listener.toggle()
    }
    assert.equal(listener.getState().on, false)
  } finally {
    listener.stop()
  }
  for (let waited = 0; helpersRunning() > 0 && waited < 5000; waited += 50) await sleep(50)
  assert.equal(helpersRunning(), 0, "a helper was left running after toggling")
})
