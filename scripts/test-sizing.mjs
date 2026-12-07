// Tests for the text size and the window size (electron/sizing.ts), and that
// both are remembered between launches (electron/Settings.ts, run here with
// a stand-in for Electron's `app` that points its data folder at a scratch
// folder). Run with: npm test
import assert from "node:assert/strict"
import fs from "node:fs"
import Module, { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sizing = require(path.join(root, "dist-electron/sizing.js"))
const { SHORTCUTS } = require(path.join(root, "dist-electron/config.js"))
const { TEXT_SIZES, DEFAULT_TEXT_SIZE, DEFAULT_WINDOW, MIN_WINDOW, textSize, stepTextSize, fitSize, savedSize, dragEdge } =
  sizing

// Settings.ts asks Electron for its data folder; here it is a scratch one.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "free-cluely-sizing-"))
const load = Module._load
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => scratch } }
  return load.call(this, request, ...rest)
}
const { Settings } = require(path.join(root, "dist-electron/Settings.js"))
Module._load = load
const settingsFile = path.join(scratch, "settings.json")

test("text sizes run from smaller to bigger, with the normal size among them", () => {
  assert.ok(TEXT_SIZES.includes(DEFAULT_TEXT_SIZE))
  assert.deepEqual([...TEXT_SIZES], [...TEXT_SIZES].sort((a, b) => a - b))
  assert.ok(TEXT_SIZES[0] < 100 && TEXT_SIZES.at(-1) >= 150)
})

test("one step bigger or smaller moves to the next size, and stops at either end", () => {
  assert.equal(stepTextSize(100, 1), 110)
  assert.equal(stepTextSize(100, -1), 90)
  const biggest = TEXT_SIZES.at(-1)
  const smallest = TEXT_SIZES[0]
  assert.equal(stepTextSize(biggest, 1), biggest)
  assert.equal(stepTextSize(smallest, -1), smallest)
  // Every size is reached going up from the smallest.
  let size = smallest
  const seen = [size]
  while (stepTextSize(size, 1) !== size) seen.push((size = stepTextSize(size, 1)))
  assert.deepEqual(seen, [...TEXT_SIZES])
})

test("a saved text size that is not one of the sizes becomes the nearest, or the normal one", () => {
  assert.equal(textSize(125), 125)
  assert.equal(textSize(123), 125)
  assert.equal(textSize(1000), TEXT_SIZES.at(-1))
  assert.equal(textSize(5), TEXT_SIZES[0])
  assert.equal(textSize("big"), DEFAULT_TEXT_SIZE)
  assert.equal(textSize(Number.NaN), DEFAULT_TEXT_SIZE)
  assert.equal(textSize(undefined), DEFAULT_TEXT_SIZE)
})

test("the window opens no smaller than allowed and no bigger than the screen", () => {
  const screen = { width: 1440, height: 870 }
  assert.deepEqual(fitSize({ width: 700, height: 600 }, screen), { width: 700, height: 600 })
  assert.deepEqual(fitSize({ width: 100, height: 50 }, screen), { ...MIN_WINDOW })
  assert.deepEqual(fitSize({ width: 5000, height: 3000 }, screen), screen)
  assert.ok(DEFAULT_WINDOW.width >= MIN_WINDOW.width && DEFAULT_WINDOW.height >= MIN_WINDOW.height)
})

test("only a real saved window size is used", () => {
  assert.deepEqual(savedSize({ width: 700.4, height: 500 }), { width: 700, height: 500 })
  assert.equal(savedSize(null), null)
  assert.equal(savedSize({ width: 700 }), null)
  assert.equal(savedSize({ width: -1, height: 500 }), null)
  assert.equal(savedSize({ width: "700", height: 500 }), null)
  assert.equal(savedSize([700, 500]), null)
})

const area = { x: 0, y: 25, width: 1440, height: 875 }
const start = { x: 400, y: 200, width: 612, height: 520 }

test("dragging the right or bottom edge resizes from that edge, the other edges stay", () => {
  assert.deepEqual(dragEdge(start, "right", 100, 40, area), { ...start, width: 712 })
  assert.deepEqual(dragEdge(start, "bottom", 100, 40, area), { ...start, height: 560 })
  assert.deepEqual(dragEdge(start, "bottom-right", -50, -60, area), { ...start, width: 562, height: 460 })
})

test("dragging the left edge keeps the right edge where it was", () => {
  const wider = dragEdge(start, "left", -100, 0, area)
  assert.deepEqual(wider, { x: 300, y: 200, width: 712, height: 520 })
  const corner = dragEdge(start, "bottom-left", 50, 30, area)
  assert.deepEqual(corner, { x: 450, y: 200, width: 562, height: 550 })
  assert.equal(corner.x + corner.width, start.x + start.width)
})

test("a drag stops at the smallest size and at the screen's edges", () => {
  assert.equal(dragEdge(start, "right", -1000, 0, area).width, MIN_WINDOW.width)
  assert.equal(dragEdge(start, "bottom", 0, -1000, area).height, MIN_WINDOW.height)
  const narrowest = dragEdge(start, "left", 1000, 0, area)
  assert.equal(narrowest.width, MIN_WINDOW.width)
  assert.equal(narrowest.x + narrowest.width, start.x + start.width)
  const widest = dragEdge(start, "right", 5000, 0, area)
  assert.equal(widest.x + widest.width, area.x + area.width)
  const leftmost = dragEdge(start, "left", -5000, 0, area)
  assert.equal(leftmost.x, area.x)
  const tallest = dragEdge(start, "bottom", 0, 5000, area)
  assert.equal(tallest.y + tallest.height, area.y + area.height)
})

test("the text size shortcuts are Ctrl+Option+= and Ctrl+Option+-, taken by nothing else in the app", () => {
  assert.equal(SHORTCUTS.textBigger, "Control+Alt+=")
  assert.equal(SHORTCUTS.textSmaller, "Control+Alt+-")
  const all = Object.values(SHORTCUTS)
  assert.equal(new Set(all).size, all.length)
})

test("text size and window size are remembered between launches", () => {
  fs.rmSync(settingsFile, { force: true })
  const first = new Settings()
  assert.equal(first.textSize, DEFAULT_TEXT_SIZE)
  assert.equal(first.windowSize, null)
  first.textSize = 140
  first.windowSize = { width: 800, height: 640 }
  const next = new Settings()
  assert.equal(next.textSize, 140)
  assert.deepEqual(next.windowSize, { width: 800, height: 640 })
})

test("the other settings survive a change of size, and a damaged size falls back", () => {
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({ listenAuto: false, voice: ["Voice.md"], textSize: "huge", windowSize: { width: "wide" } })
  )
  const settings = new Settings()
  assert.equal(settings.textSize, DEFAULT_TEXT_SIZE)
  assert.equal(settings.windowSize, null)
  settings.textSize = 90
  const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"))
  assert.equal(saved.listenAuto, false)
  assert.deepEqual(saved.voice, ["Voice.md"])
  assert.equal(saved.textSize, 90)
})

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }))
