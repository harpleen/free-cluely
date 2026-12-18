// Tests for electron/Gemini.ts and for how electron/OllamaClient.ts uses it.
// A small server on this Mac stands in for Google and the fetch calls to
// Ollama are answered here, so no model is involved, no real key is read and
// nothing is charged. Run with: npm test
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { Gemini, isGemini } = require(path.join(root, "dist-electron/Gemini.js"))
const { OllamaClient } = require(path.join(root, "dist-electron/OllamaClient.js"))
const config = require(path.join(root, "dist-electron/config.js"))

const KEY = "a-made-up-key-for-these-tests"
const MODEL = "gemini-3.5-flash-lite"

// The events of one streamed reply, as Google sends them. `thought` comes
// first, in a step of its own, as a model that thinks sends it; `parts` adds
// a second part to the answer; `ends` is the status it ends with; a reply
// left `open` goes on until the request is dropped; `broken` ends it before
// the end; `error` ends it with one.
function events({ words = [], thought, parts, ends = "completed", open, broken, error }) {
  const out = []
  let index = 0
  if (thought) {
    out.push({ event_type: "step.start", index, step: { type: "thought" } })
    out.push({ event_type: "step.delta", index, delta: { type: "text", text: thought } })
    out.push({ event_type: "step.stop", index })
    index++
  }
  out.push({ event_type: "step.start", index, step: { type: "model_output", content: [] } })
  for (const text of words) out.push({ event_type: "step.delta", index, delta: { type: "text", text } })
  if (parts) {
    out.push({ event_type: "step.stop", index })
    index++
    out.push({ event_type: "step.start", index, step: { type: "model_output", content: [{ type: "text", text: parts }] } })
  }
  // `error` is true for a usual code, a string for that code, or anything else for none.
  if (error) {
    const code = error === true ? "internal" : typeof error === "string" ? error : undefined
    out.push({ event_type: "error", error: { code, message: "made-up trouble" } })
  }
  if (open || broken || error) return out
  out.push({ event_type: "step.stop", index })
  out.push({
    event_type: "interaction.completed",
    interaction: {
      status: ends,
      usage: { total_input_tokens: 5600, total_cached_tokens: 0, total_output_tokens: 40, total_thought_tokens: 0 }
    }
  })
  return out
}

const refused = (status, message) => ({ status, body: JSON.stringify({ error: { code: status, message } }) })

// A stand-in for Google: each request is answered with the next reply given,
// and what was sent is kept. A reply of `silent` never answers.
async function google(replies) {
  const sent = []
  const open = new Set()
  const server = http.createServer((request, response) => {
    let body = ""
    request.on("data", (piece) => (body += piece))
    request.on("end", () => {
      sent.push({ url: request.url, method: request.method, headers: request.headers, raw: body, body: JSON.parse(body) })
      const reply = replies.shift()
      if (!reply) {
        response.writeHead(500)
        return response.end("{}")
      }
      if (reply.silent) return void open.add(response)
      if (reply.status) {
        response.writeHead(reply.status, { "content-type": "application/json" })
        return response.end(reply.body)
      }
      response.writeHead(200, { "content-type": "text/event-stream" })
      const write = (list) => list.forEach((event) => response.write(`data: ${JSON.stringify(event)}\n\n`))
      const all = events(reply)
      const finish = (rest) => {
        write(rest)
        if (reply.open) return void open.add(response)
        response.end()
      }
      // `quiet` stops sending for a while after so many events.
      if (!reply.quiet) return finish(all)
      write(all.slice(0, reply.quiet.after))
      open.add(response)
      setTimeout(() => {
        if (!response.destroyed) finish(all.slice(reply.quiet.after))
      }, reply.quiet.ms)
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const close = () => {
    for (const response of open) response.destroy()
    server.closeAllConnections()
    server.close()
  }
  return { sent, url, close }
}

// A stand-in for Ollama, in front of the real fetch, which still carries the
// requests to the stand-in for Google.
function ollama(replies = [], { held = [] } = {}) {
  const sent = []
  const quiet = [] // warming and reading back
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(config.OLLAMA_URL)) return real(url, init)
    if (String(url).endsWith("/api/version")) return new Response(JSON.stringify({ version: "0.0.0-test" }))
    if (String(url).endsWith("/api/show")) return new Response(JSON.stringify({ capabilities: ["completion"] }))
    if (String(url).endsWith("/api/ps")) return new Response(JSON.stringify({ models: held.map((name) => ({ name })) }))
    const body = JSON.parse(init.body)
    if (!body.stream) {
      quiet.push(body)
      return new Response("{}")
    }
    sent.push(body)
    const reply = replies.shift()
    assert.ok(reply, "Ollama was asked for more replies than the test gave")
    if (reply.status) return new Response("no", { status: reply.status })
    const lines = [...reply.map((piece) => ({ message: { content: piece } })), { done: true, done_reason: "stop" }]
    return new Response(lines.map((line) => JSON.stringify(line)).join("\n") + "\n")
  }
  return { sent, quiet, restore: () => (globalThis.fetch = real) }
}

const calculator = (output = "ANSWER: 395") => {
  const ran = []
  return { ran, available: async () => true, run: async (code) => (ran.push(code), { done: true, output }) }
}

// A client with Gemini chosen, and both stand-ins.
async function setUp({ replies = [], local = [], options = {}, calc = null, held } = {}) {
  const remote = await google(replies)
  const here = ollama(local, { held })
  const usage = []
  const gemini = new Gemini({ readKey: async () => KEY, baseURL: remote.url, onUsage: (u) => usage.push(u), ...options })
  const client = new OllamaClient("gemma4:12b", calc, gemini, "gemma4:12b")
  client.setModel(MODEL)
  const notices = []
  client.onNotice = (text) => notices.push(text)
  const done = () => {
    client.cancel()
    here.restore()
    remote.close()
  }
  return { remote, here, client, gemini, notices, usage, done }
}

async function say(client, question, image) {
  let shown = ""
  const reply = await client.send(question, image, (piece) => (shown += piece))
  return { reply, shown }
}

const SUM = "What is 17 times 23, plus 4?"
const WORKED = "17 x 23 + 4 = 395."
const PROGRAM = ["```python\n", "print('ANSWER: 395')\n", "```"]

test("Gemini is asked in the shape the Interactions API takes, and nothing goes to Ollama", { timeout: 10000 }, async () => {
  assert.deepEqual(Object.keys(config.GEMINI_MODELS), [MODEL])
  const { remote, here, client, usage, done } = await setUp({ replies: [{ words: ["Four", "."], thought: "hm" }] })
  try {
    const { reply, shown } = await say(client, "What is two plus two?")
    assert.equal(reply, "Four.")
    assert.equal(shown, "Four.") // its thinking is not shown
    const [request] = remote.sent
    assert.equal(request.method, "POST")
    assert.equal(request.url, "/v1beta/interactions")
    assert.equal(request.headers["x-goog-api-key"], KEY)
    assert.equal(request.headers.authorization, undefined)
    assert.ok(!request.url.includes(KEY))
    assert.ok(!request.raw.includes(KEY))
    assert.deepEqual(request.body, {
      model: MODEL,
      system_instruction: config.SYSTEM_PROMPT,
      input: [
        { type: "user_input", content: [{ type: "text", text: config.OPENING.user }] },
        { type: "model_output", content: [{ type: "text", text: config.OPENING.assistant }] },
        { type: "user_input", content: [{ type: "text", text: "What is two plus two?" }] }
      ],
      generation_config: { thinking_level: "low", thinking_summaries: "none", max_output_tokens: config.GEMINI_ANSWER_TOKENS }, // a sum: see byQuestion
      store: false,
      stream: true
    })
    assert.equal(here.sent.length, 0)
    assert.deepEqual(usage, [{ model: MODEL, input: 5600, cached: 0, output: 40, thought: 0, status: "completed" }])
  } finally {
    done()
  }
})

test("a definition or an estimate is given more thinking than a sum", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["A market."] }, { words: ["About 15,000."] }, { words: ["81."] }] })
  try {
    await say(client, "What is contango?")
    client.cancel()
    await say(client, "Roughly how many petrol stations are there in France? Give me a range.")
    client.cancel()
    await say(client, "What is 18% of 450?")
    const levels = remote.sent.map((r) => r.body.generation_config.thinking_level)
    const spec = config.GEMINI_MODELS[MODEL]
    assert.deepEqual(levels, [spec.byQuestion.other, spec.byQuestion.estimate, spec.byQuestion.sum])
    assert.deepEqual(levels, ["medium", "low", "low"])
  } finally {
    done()
  }
})

test("an estimate is asked of the model set for it; other questions of the chosen model", { timeout: 10000 }, async () => {
  const { remote, client, usage, done } = await setUp({ replies: [{ words: ["About 15,000."] }, { words: ["81."] }] })
  try {
    await say(client, "Roughly how many petrol stations are there in France? Give me a range.")
    client.cancel()
    await say(client, "What is 18% of 450?")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.deepEqual(remote.sent.map((r) => r.body.model), [spec.modelByQuestion.estimate, MODEL])
    assert.deepEqual(usage.map((u) => u.model), [spec.modelByQuestion.estimate, MODEL])
  } finally {
    done()
  }
})

const ESTIMATE = "Roughly how many petrol stations are there in France? Give me a range."
// Made up for the 2.1.1 route, none from a test bank.
const ENERGY = "Spanish solar output is forecast to double tomorrow afternoon. What happens to Spanish day-ahead power prices in those hours, and why?"

test("market reasoning about power and gas is asked of the model set for it, at its thinking level; a plain sum in megawatt hours is not", { timeout: 10000 }, async () => {
  const { remote, client, usage, done } = await setUp({ replies: [{ words: ["They fall."] }, { words: ["A loss of 900 pounds."] }] })
  try {
    await say(client, ENERGY)
    client.reset() // a new conversation: in the same one the sum would stay on the energy route (NEXT-13)
    await say(client, "You buy 300 megawatt hours at £61 and sell at £58. What is your profit or loss?")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.equal(spec.modelByQuestion.energy, "gemini-4-hydrogen")
    assert.deepEqual(remote.sent.map((r) => r.body.model), [spec.modelByQuestion.energy, MODEL])
    assert.deepEqual(usage.map((u) => u.model), [spec.modelByQuestion.energy, MODEL])
    assert.deepEqual(remote.sent.map((r) => r.body.generation_config.thinking_level), [spec.byQuestion.energy, spec.byQuestion.sum])
    assert.deepEqual(remote.sent.map((r) => r.body.generation_config.thinking_level), ["low", "low"])
  } finally {
    done()
  }
})

test("if the model set for market reasoning fails before its first words, the chosen model answers, and the Mac's model is not asked", { timeout: 10000 }, async () => {
  const { remote, here, client, notices, done } = await setUp({ replies: [refused(503, "overloaded"), { words: ["They fall."] }] })
  try {
    const { reply, shown } = await say(client, ENERGY)
    assert.equal(reply, "They fall.")
    assert.deepEqual(remote.sent.map((r) => r.body.model), [config.GEMINI_MODELS[MODEL].modelByQuestion.energy, MODEL])
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 1)
    assert.match(notices[0], /^Gemini 4 Hydrogen did not answer \(.+\), so Gemini 3\.5 Flash-Lite is answering instead\.$/)
    // 2.2.0: said under the answer too, and not kept as part of it.
    assert.equal(shown, "They fall.\n\n*(Answered by Gemini 3.5 Flash-Lite: Gemini 4 Hydrogen did not answer.)*")
  } finally {
    done()
  }
})

test("if the model set for estimates fails before its first words, the chosen model answers, and the Mac's model is not asked", { timeout: 10000 }, async () => {
  const { remote, here, client, notices, done } = await setUp({ replies: [refused(503, "overloaded"), { words: ["About 11,000."] }] })
  try {
    const { reply } = await say(client, ESTIMATE)
    assert.equal(reply, "About 11,000.")
    assert.deepEqual(remote.sent.map((r) => r.body.model), [config.GEMINI_MODELS[MODEL].modelByQuestion.estimate, MODEL])
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 1)
    assert.match(notices[0], /^Gemini 4 Hydrogen did not answer \(.+\), so Gemini 3\.5 Flash-Lite is answering instead\.$/)
  } finally {
    done()
  }
})

test("a model set for estimates that says nothing is waited for only as long as the usual first-words clock", { timeout: 10000 }, async () => {
  const { remote, client, notices, done } = await setUp({ options: { firstWordsMs: 300 }, replies: [{ silent: true }, { words: ["About 11,000."] }] })
  try {
    const started = Date.now()
    assert.equal((await say(client, ESTIMATE)).reply, "About 11,000.")
    assert.ok(Date.now() - started < 3000)
    assert.equal(remote.sent.length, 2)
    assert.equal(notices.length, 1)
  } finally {
    done()
  }
})

test("sums worded loosely are still sums, so they stay with the fast model", { timeout: 10000 }, async () => {
  const replies = Array.from({ length: 4 }, () => ({ words: ["Done."] }))
  const { remote, client, done } = await setUp({ replies })
  try {
    for (const q of ["Roughly what is 17% of 4,300?", "About how much is 250 times 36?", "What's 1,000 divided by 8, approximately?", "Estimate 19 times 21."]) {
      await say(client, q)
      client.cancel()
    }
    assert.deepEqual(remote.sent.map((r) => r.body.model), [MODEL, MODEL, MODEL, MODEL])
  } finally {
    done()
  }
})

test("two parts of an answer are kept apart, and space before the first word is dropped", { timeout: 10000 }, async () => {
  const { client, done } = await setUp({ replies: [{ words: ["\n", " First."], parts: "Second." }] })
  try {
    const { reply, shown } = await say(client, "Two things?")
    assert.equal(reply, "First.\n\nSecond.")
    assert.equal(shown, reply)
  } finally {
    done()
  }
})

test("a screenshot goes to Gemini as a picture, and a follow-up carries the chat", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["A chart."] }, { words: ["Yes."] }] })
  try {
    await say(client, "What is on the screen?", "aGVsbG8=")
    const asked = remote.sent[0].body.input.at(-1)
    assert.equal(asked.type, "user_input")
    assert.deepEqual(asked.content[0], { type: "image", data: "aGVsbG8=", mime_type: "image/png" })
    assert.equal(asked.content[1].type, "text")
    assert.match(asked.content[1].text, /What is on the screen\?$/)
    await say(client, "Is it rising?")
    const input = remote.sent[1].body.input
    assert.ok(input.some((s) => s.type === "model_output" && s.content[0].text === "A chart."))
    assert.deepEqual(
      input.map((s) => s.type),
      ["user_input", "model_output", "user_input", "model_output", "user_input", "model_output", "user_input"]
    )
  } finally {
    done()
  }
})

test("an answer that runs out of room is said to be cut short", { timeout: 10000 }, async () => {
  const { client, done } = await setUp({ replies: [{ words: ["One, two,"], ends: "incomplete" }] })
  try {
    const { reply, shown } = await say(client, "Count to a million.")
    assert.equal(reply, "One, two,")
    assert.match(shown, /Cut short/)
  } finally {
    done()
  }
})

const failures = [
  ["a key that is refused", refused(400, "API key not valid. Please pass a valid API key."), /did not accept the saved Gemini key/],
  ["a key without access", refused(403, "Permission denied."), /did not accept the saved Gemini key/],
  ["a spending limit or quota", refused(429, "You exceeded your current quota, please check your plan and billing details."), /spending limit or quota/],
  ["too many requests", refused(429, "Too many requests, slow down."), /limit on requests/],
  ["a fault at their end", refused(500, "Internal error."), /returned an error \(500\)/],
  ["an error in the stream", { error: true }, /stopped with an error \(internal\)/],
  ["a reply that ends before the end", { broken: true }, /stopped before the end/],
  ["a reply ended as failed", { ends: "failed" }, /ended the reply as failed/],
  ["an error whose code is free text", { error: "your question was about made-up things" }, /stopped with an error \(unknown\)/],
  ["an error with no code", { error: { none: true } }, /stopped with an error \(unknown\)/],
  ["only blank space before the reply broke off", { words: ["\n", "  "], broken: true }, /stopped before the end/],
  ["a finished reply with no words", { words: [] }, /sent no answer/],
  ["a reply cut short before any words", { words: [], ends: "incomplete" }, /sent no answer/],
  ["no reply in time", { silent: true }, /took too long/]
]
for (const [what, reply, why] of failures) {
  test(`after ${what}, the model on this Mac answers and a notice says why`, { timeout: 10000 }, async () => {
    const { here, client, notices, done } = await setUp({ replies: [reply], local: [["From ", "this Mac."]], options: { firstWordsMs: 300 } })
    try {
      const { reply: answer, shown } = await say(client, "What did you study?")
      assert.equal(answer, "From this Mac.")
      assert.equal(shown, "From this Mac.")
      assert.equal(here.sent.length, 1)
      assert.equal(here.sent[0].model, "gemma4:12b")
      assert.equal(notices.length, 1)
      assert.match(notices[0], why)
      assert.match(notices[0], /, so gemma4:12b on this Mac is answering instead\.$/)
      assert.ok(!notices[0].includes(KEY))
      // Google's own words are left out: they can repeat what was sent.
      assert.ok(!/valid|denied|exceeded|slow down|Internal|made-up/.test(notices[0]))
    } finally {
      done()
    }
  })
}

test("the model on this Mac, standing in, is sent the pinned notes cut to its own cap, not Gemini's (2.2.0)", { timeout: 10000 }, async () => {
  const { remote, here, client, done } = await setUp({ replies: [refused(503, "overloaded")], local: [["From ", "this Mac."]], options: { firstWordsMs: 300 } })
  try {
    client.setFixed({ any: true, pinned: "The user's pinned notes:\n\nWHOLE NOTE FOR GEMINI", pinnedLocal: "The user's pinned notes:\n\nCUT FOR THIS MAC" })
    const { reply } = await say(client, "What did you study?")
    assert.equal(reply, "From this Mac.")
    assert.ok(JSON.stringify(remote.sent[0].body).includes("WHOLE NOTE FOR GEMINI"))
    const local = JSON.stringify(here.sent[0].messages)
    assert.ok(local.includes("CUT FOR THIS MAC"))
    assert.ok(!local.includes("WHOLE NOTE FOR GEMINI"))
  } finally {
    done()
  }
})

test("beside a long pinned note, Gemini still gets the last exchange with a follow-up (2.2.0)", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["Gate Closure is one hour before."] }, { words: ["It is one hour."] }] })
  try {
    const long = "Elexon works out the imbalance price. ".repeat(Math.ceil((config.CONTEXT_TOKENS * 3.5) / 38))
    client.setFixed({ any: true, pinned: `The user's pinned notes:\n\n${long}` })
    await say(client, "What is Gate Closure?")
    await say(client, "Are you sure it is not half an hour?")
    assert.ok(JSON.stringify(remote.sent[1].body).includes("What is Gate Closure?"), "the first exchange was dropped")
  } finally {
    done()
  }
})

test("a refused key is read again for the next question", { timeout: 10000 }, async () => {
  const remote = await google([refused(403, "no"), { words: ["Yes."] }])
  const here = ollama([["Here."]])
  try {
    let reads = 0
    const gemini = new Gemini({ readKey: async () => (reads++, KEY), baseURL: remote.url })
    const client = new OllamaClient(MODEL, null, gemini, "gemma4:12b")
    await say(client, "Hello?")
    assert.equal((await say(client, "Again?")).reply, "Yes.")
    assert.equal(reads, 2)
  } finally {
    here.restore()
    remote.close()
  }
})

test("a key removed from the Keychain is dropped the next time the app looks", { timeout: 10000 }, async () => {
  const remote = await google([{ words: ["Yes."] }])
  const here = ollama([["Here."]])
  try {
    let saved = KEY
    const gemini = new Gemini({ readKey: async () => saved, baseURL: remote.url })
    const client = new OllamaClient(MODEL, null, gemini, "gemma4:12b")
    const notices = []
    client.onNotice = (text) => notices.push(text)
    assert.equal(await gemini.hasKey(), true)
    assert.equal((await say(client, "Hello?")).reply, "Yes.")
    saved = null
    assert.equal(await gemini.hasKey(), false)
    assert.equal((await say(client, "Again?")).reply, "Here.")
    assert.equal(remote.sent.length, 1)
    assert.match(notices[0], /No Gemini key is saved/)
  } finally {
    here.restore()
    remote.close()
  }
})

test("once a look finds no key, questions do not ask the Keychain again until the next look", { timeout: 10000 }, async () => {
  const remote = await google([{ words: ["Yes."] }])
  const here = ollama([["Here."], ["Here too."]])
  try {
    let saved = null
    let reads = 0
    const gemini = new Gemini({ readKey: async () => (reads++, saved), baseURL: remote.url })
    const client = new OllamaClient(MODEL, null, gemini, "gemma4:12b")
    assert.equal(await gemini.hasKey(), false)
    await say(client, "Hello?")
    saved = KEY
    await say(client, "Again?")
    assert.equal(reads, 1)
    assert.equal(remote.sent.length, 0)
    assert.equal(await gemini.hasKey(), true)
    assert.equal((await say(client, "Now?")).reply, "Yes.")
  } finally {
    here.restore()
    remote.close()
  }
})

test("with Google out of reach, or no key, the model on this Mac answers", { timeout: 10000 }, async () => {
  const gone = await google([])
  const url = gone.url
  gone.close()
  const here = ollama([["Here."], ["Here too."]])
  try {
    const notices = []
    for (const gemini of [new Gemini({ readKey: async () => KEY, baseURL: url }), new Gemini({ readKey: async () => null, baseURL: url })]) {
      const client = new OllamaClient(MODEL, null, gemini, "bonsai-2:9b")
      client.onNotice = (text) => notices.push(text)
      await say(client, "Hello?")
    }
    assert.match(notices[0], /could not be reached/)
    assert.match(notices[1], /No Gemini key is saved/)
    assert.deepEqual(here.sent.map((body) => body.model), ["bonsai-2:9b", "bonsai-2:9b"])
    assert.equal(await new Gemini({ readKey: async () => null }).hasKey(), false)
    assert.equal(await new Gemini({ readKey: async () => KEY }).hasKey(), true)
  } finally {
    here.restore()
  }
})

test("if the model on this Mac cannot answer either, the error says both and nothing claims otherwise", { timeout: 10000 }, async () => {
  const { client, notices, done } = await setUp({ replies: [refused(500, "no")], local: [{ status: 404 }] })
  try {
    await assert.rejects(say(client, "Hello?"), /returned an error \(500\), and gemma4:12b on this Mac could not answer either: The model "gemma4:12b" is not installed/)
    assert.equal(notices.length, 0)
  } finally {
    done()
  }
})

test("given no means to ask Gemini, nothing is answered under its name", { timeout: 10000 }, async () => {
  const here = ollama([])
  try {
    const client = new OllamaClient(MODEL)
    await assert.rejects(say(client, "Hello?"), /Gemini is not set up/)
    assert.equal(here.sent.length, 0)
  } finally {
    here.restore()
  }
})

test("a pause after the first words is waited for only so long", { timeout: 15000 }, async () => {
  const options = { firstWordsMs: 300, idleMs: 1000 }
  // A short pause: waited for.
  const slow = await setUp({ options, replies: [{ words: ["Done", "."], quiet: { after: 2, ms: 500 } }] })
  try {
    assert.equal((await say(slow.client, "Slowly.")).reply, "Done.")
    assert.equal(slow.notices.length, 0)
  } finally {
    slow.done()
  }
  // Nothing at all within the first-words time: the model on this Mac takes over.
  const late = await setUp({ options, local: [["Here."]], replies: [{ words: ["Late."], quiet: { after: 1, ms: 600 } }] })
  try {
    assert.equal((await say(late.client, "Quickly.")).reply, "Here.")
    assert.match(late.notices[0], /took too long/)
  } finally {
    late.done()
  }
})

test("once Gemini has begun, a failure is reported rather than patched over", { timeout: 10000 }, async () => {
  for (const reply of [{ words: ["The answer is"], broken: true }, { words: ["The answer is"], quiet: { after: 2, ms: 800 } }]) {
    const { here, client, notices, remote, done } = await setUp({ replies: [reply, { words: ["Sorry."] }], options: { idleMs: 200 } })
    try {
      await assert.rejects(say(client, SUM), /part-way through\. Ask again\.$/)
      assert.equal(here.sent.length, 0)
      assert.equal(notices.length, 0)
      // The half answer is not part of the conversation.
      await say(client, "Again?")
      assert.ok(!remote.sent[1].raw.includes("The answer is"))
    } finally {
      done()
    }
  }
})

test("a stop reaches Gemini and is not answered by the model on this Mac", { timeout: 10000 }, async () => {
  const { here, client, notices, done } = await setUp({ replies: [{ words: ["Well,"], open: true }] })
  try {
    let begun
    const started = new Promise((resolve) => (begun = resolve))
    const sending = client.send("Tell me a story.", undefined, () => begun())
    await started
    client.cancel()
    await assert.rejects(sending, /^Error: Cancelled\.$/)
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 0)
  } finally {
    done()
  }
})

test("a stop before Gemini's first words is not answered by the model on this Mac either", { timeout: 10000 }, async () => {
  const { remote, here, client, notices, done } = await setUp({ replies: [{ silent: true }] })
  try {
    const sending = client.send("Tell me a story.", undefined, () => {})
    while (remote.sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    client.cancel()
    await assert.rejects(sending, /^Error: Cancelled\.$/)
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 0)
  } finally {
    done()
  }
})

test("the program that checks a sum is written on this Mac, never by Gemini", { timeout: 10000 }, async () => {
  const calc = calculator()
  const { remote, here, client, done } = await setUp({ calc, replies: [{ words: [WORKED] }], local: [PROGRAM] })
  client.codeCheck = true
  try {
    await say(client, SUM)
    assert.equal(await client.check(SUM), config.CHECK_NOTE.replace("{answer}", "395"))
    assert.deepEqual(calc.ran, ["print('ANSWER: 395')\n"])
    assert.equal(remote.sent.length, 1)
    assert.equal(here.sent.length, 1)
    assert.equal(here.sent[0].model, "gemma4:12b")
    assert.deepEqual(here.sent[0].messages, [
      { role: "system", content: config.CHECK_PROMPT },
      { role: "user", content: SUM }
    ])
  } finally {
    done()
  }
})

// Ollama stopped: nothing answers on its port.
function noOllama() {
  const real = globalThis.fetch
  const tried = []
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(config.OLLAMA_URL)) return real(url, init)
    tried.push(String(url))
    throw new TypeError("fetch failed")
  }
  return { tried, restore: () => (globalThis.fetch = real) }
}

test("with Ollama stopped, Gemini writes the program that checks a sum, and it still runs on this Mac", { timeout: 10000 }, async () => {
  const calc = calculator()
  const remote = await google([{ words: [WORKED] }, { words: PROGRAM }])
  const down = noOllama()
  const gemini = new Gemini({ readKey: async () => KEY, baseURL: remote.url })
  const client = new OllamaClient("gemma4:12b", calc, gemini, "gemma4:12b")
  client.setModel(MODEL)
  client.codeCheck = true
  try {
    await say(client, SUM)
    assert.equal(await client.check(SUM), config.CHECK_NOTE.replace("{answer}", "395"))
    assert.deepEqual(calc.ran, ["print('ANSWER: 395')\n"])
    assert.equal(remote.sent.length, 2)
    const asked = remote.sent[1].body
    assert.equal(asked.system_instruction, config.CHECK_PROMPT)
    assert.equal(JSON.stringify(asked.input).includes(SUM), true)
    assert.equal(JSON.stringify(asked.input).includes(WORKED), false) // the question only, not the answer
    assert.equal(asked.generation_config.thinking_level, "low")
    assert.ok(down.tried.every((url) => !url.endsWith("/api/chat")), "Ollama was asked to chat")
  } finally {
    client.cancel()
    down.restore()
    remote.close()
  }
})

test("with Ollama stopped and the check off (the default), Gemini is not asked for a program and nothing runs", { timeout: 10000 }, async () => {
  const calc = calculator()
  const remote = await google([{ words: [WORKED] }, { words: PROGRAM }])
  const down = noOllama()
  const gemini = new Gemini({ readKey: async () => KEY, baseURL: remote.url })
  const client = new OllamaClient("gemma4:12b", calc, gemini, "gemma4:12b")
  client.setModel(MODEL)
  assert.equal(client.codeCheck, false)
  try {
    await say(client, SUM)
    let started = false
    assert.equal(await client.check(SUM, () => (started = true)), null)
    assert.equal(started, false)
    assert.deepEqual(calc.ran, [])
    assert.equal(remote.sent.length, 1)
    assert.ok(down.tried.every((url) => !url.endsWith("/api/chat")), "Ollama was asked to chat")
  } finally {
    client.cancel()
    down.restore()
    remote.close()
  }
})

test("with Ollama stopped and Gemini failing, the app says so plainly and at once", { timeout: 10000 }, async () => {
  const remote = await google([refused(500, "no")])
  const down = noOllama()
  const gemini = new Gemini({ readKey: async () => KEY, baseURL: remote.url })
  const client = new OllamaClient("gemma4:12b", null, gemini, "gemma4:12b")
  client.setModel(MODEL)
  const notices = []
  client.onNotice = (text) => notices.push(text)
  try {
    const started = Date.now()
    await assert.rejects(say(client, "Hello?"), /returned an error \(500\)\. There is no model running on this Mac to answer instead, so ask again in a moment\./)
    assert.ok(Date.now() - started < 5000)
    assert.equal(notices.length, 0)
    assert.ok(down.tried.every((url) => !url.endsWith("/api/chat")), "Ollama was asked to chat")
  } finally {
    client.cancel()
    down.restore()
    remote.close()
  }
})

test("warming and keeping loaded look after the stand-in and never ask Gemini", { timeout: 10000 }, async () => {
  for (const [held, state] of [
    [[], "absent"],
    [["gemma4:12b"], "loaded"]
  ]) {
    const { remote, here, client, done } = await setUp({ held })
    try {
      await client.warm()
      assert.deepEqual(here.quiet.map((b) => b.model), ["gemma4:12b"])
      assert.equal(await client.stayLoaded(), state)
      assert.equal(remote.sent.length, 0)
    } finally {
      done()
    }
  }
})

// A practice session with no notes, saved in a folder of its own.
async function practising(client, run, search = async () => []) {
  const { Practice } = require(path.join(root, "dist-electron/Practice.js"))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-practice-"))
  const notes = { pinnedText: () => [], search }
  const practice = new Practice(client, notes, () => ({ pinned: [], exclude: [] }), dir, () => {}, path.join(dir, "vault"))
  try {
    await run(practice)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const QUESTIONS = "1. Why do you want to trade energy?\n2. What is a spark spread, in your own words?\n"

test("practice asks Gemini without warming the stand-in first", { timeout: 10000 }, async () => {
  const { remote, here, client, notices, done } = await setUp({ replies: [{ words: [QUESTIONS] }, { words: ["**Accuracy** 4/5"] }] })
  try {
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      assert.equal(practice.getState().stage, "question")
      assert.equal(practice.getState().standIn, null)
      assert.equal(here.quiet.length, 0)
      await practice.answer("Because I like markets.")
      assert.equal(remote.sent.length, 2)
      for (const { body } of remote.sent) {
        assert.equal(body.stream, true)
        assert.equal(body.store, false)
        assert.equal(body.generation_config.max_output_tokens, config.GEMINI_ANSWER_TOKENS)
      }
      assert.equal(practice.getState().turns[0].standIn, undefined)
      assert.equal(here.sent.length, 0)
      assert.equal(notices.length, 0)
    })
  } finally {
    done()
  }
})

test("practice says, on screen and in the saved session, when the model on this Mac wrote for Gemini", { timeout: 10000 }, async () => {
  const { client, notices, done } = await setUp({
    replies: [refused(500, "no"), { words: ["**Accuracy** 4/5"] }, refused(500, "no")],
    local: [[QUESTIONS], ["**Accuracy** 2/5"]]
  })
  try {
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      assert.match(practice.getState().standIn, /so gemma4:12b on this Mac wrote these questions\.$/)
      await practice.answer("Because I like markets.")
      assert.equal(practice.getState().turns[0].standIn, undefined)
      practice.next()
      await practice.answer("Gas against power.")
      assert.match(practice.getState().turns[1].standIn, /so gemma4:12b on this Mac wrote this critique\.$/)
      const saved = fs.readFileSync(practice.getState().file, "utf8")
      assert.match(saved, /written by Gemini, except where a line says otherwise/)
      assert.match(saved, /\*Google returned an error \(500\), so gemma4:12b on this Mac wrote these questions\.\*/)
      assert.equal(saved.match(/wrote this critique/g).length, 1)
      // Said in the practice panel, not in the chat, which is out of sight.
      assert.equal(notices.length, 0)
    })
  } finally {
    done()
  }
})

test("questions Gemini broke off before any were shown are written on this Mac instead", { timeout: 10000 }, async () => {
  const { client, done } = await setUp({ replies: [{ words: ["1. Why do you want to trade energy?\n"], broken: true }], local: [[QUESTIONS]] })
  try {
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      assert.equal(practice.getState().stage, "question")
      assert.equal(practice.getState().questions.length, 2)
      assert.match(practice.getState().standIn, /^Gemini's reply stopped before the end, so gemma4:12b on this Mac wrote these questions\.$/)
    })
  } finally {
    done()
  }
})

test("a critique Gemini broke off puts the question back with the reason", { timeout: 10000 }, async () => {
  const { here, client, done } = await setUp({ replies: [{ words: [QUESTIONS] }, { words: ["**Accuracy**"], broken: true }] })
  try {
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      await practice.answer("Because I like markets.")
      const state = practice.getState()
      assert.equal(state.stage, "question")
      assert.equal(state.turns.length, 0)
      assert.match(state.error, /part-way through\. Ask again\.$/)
      assert.equal(here.sent.length, 0)
    })
  } finally {
    done()
  }
})

test("a session that changes model part-way says which model wrote each part", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["**Accuracy** 4/5"] }], local: [[QUESTIONS], ["**Accuracy** 2/5"]] })
  try {
    client.setModel("gemma4:12b")
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      await practice.answer("Because I like markets.")
      practice.next()
      client.setModel(MODEL)
      await practice.answer("Gas against power.")
      assert.equal(remote.sent.length, 1)
      const saved = fs.readFileSync(practice.getState().file, "utf8")
      assert.match(saved, /^- Model chosen: gemma4:12b, gemini-3\.5-flash-lite$/m)
      assert.match(saved, /written by the model named under each, except where a line says otherwise\./)
      assert.match(saved, /\*Questions asked of gemma4:12b\.\*/)
      assert.deepEqual(saved.match(/\*Critique asked of [^*]+\*/g), [
        "*Critique asked of gemma4:12b.*",
        "*Critique asked of gemini-3.5-flash-lite.*"
      ])
    })
  } finally {
    done()
  }
})

test("a model chosen while the notes are searched is the one credited with the critique", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["**Accuracy** 4/5"] }], local: [[QUESTIONS]] })
  try {
    client.setModel("gemma4:12b")
    const search = async () => (client.setModel(MODEL), [])
    await practising(
      client,
      async (practice) => {
        await practice.start("A made-up analyst role")
        await practice.answer("Because I like markets.")
        assert.equal(remote.sent.length, 1)
        assert.equal(practice.getState().turns[0].model, MODEL)
        const saved = fs.readFileSync(practice.getState().file, "utf8")
        assert.match(saved, /\*Questions asked of gemma4:12b\.\*/)
        assert.match(saved, /\*Critique asked of gemini-3\.5-flash-lite\.\*/)
      },
      search
    )
  } finally {
    done()
  }
})

test("a Keychain that cannot be read is not taken for no key", { timeout: 10000 }, async () => {
  const remote = await google([{ words: ["Yes."] }, { words: ["Still yes."] }])
  const here = ollama([["Here."]])
  try {
    let locked = true
    const readKey = async () => {
      if (locked) throw new Error("locked")
      return KEY
    }
    const gemini = new Gemini({ readKey, baseURL: remote.url })
    const client = new OllamaClient(MODEL, null, gemini, "gemma4:12b")
    const notices = []
    client.onNotice = (text) => notices.push(text)
    assert.equal(await gemini.hasKey(), false)
    assert.equal((await say(client, "Hello?")).reply, "Here.")
    assert.match(notices[0], /^The Keychain could not be read, so gemma4:12b on this Mac is answering instead\.$/)
    locked = false
    // The next question reads it again, with no look in between.
    assert.equal((await say(client, "Again?")).reply, "Yes.")
    locked = true
    // A look that fails keeps the key already read.
    assert.equal(await gemini.hasKey(), true)
    assert.equal((await say(client, "Now?")).reply, "Still yes.")
    assert.equal(remote.sent.length, 2)
  } finally {
    here.restore()
    remote.close()
  }
})

test("a session on one model names it once and nothing more", { timeout: 10000 }, async () => {
  const here = ollama([[QUESTIONS], ["**Accuracy** 2/5"]])
  try {
    const client = new OllamaClient("gemma4:12b")
    await practising(client, async (practice) => {
      await practice.start("A made-up analyst role")
      await practice.answer("Because I like markets.")
      const saved = fs.readFileSync(practice.getState().file, "utf8")
      assert.match(saved, /^- Model chosen: gemma4:12b$/m)
      assert.match(saved, /written by a small local model\./)
      assert.ok(!saved.includes("asked of"))
    })
  } finally {
    here.restore()
  }
})

test("with a model on this Mac chosen, nothing goes to Google and no key is read", { timeout: 10000 }, async () => {
  const here = ollama([["Local."]], { held: [] })
  try {
    const gemini = new Gemini({
      readKey: async () => {
        throw new Error("the key was read")
      },
      baseURL: "http://127.0.0.1:9"
    })
    const client = new OllamaClient("gemma4:12b", null, gemini)
    assert.equal((await say(client, "Hello?")).reply, "Local.")
    await client.warm()
    assert.equal(await client.stayLoaded(), "absent")
  } finally {
    here.restore()
  }
})

test("choosing Gemini keeps the model on this Mac as its stand-in", () => {
  const client = new OllamaClient("bonsai-2:9b")
  assert.equal(client.getLocalModel(), "bonsai-2:9b")
  client.setModel(MODEL)
  client.setModel(MODEL)
  assert.equal(client.getModel(), MODEL)
  assert.equal(client.getLocalModel(), "bonsai-2:9b")
  client.setModel("gemma4:12b")
  assert.equal(client.getLocalModel(), "gemma4:12b")
  assert.equal(isGemini(MODEL), true)
  assert.equal(isGemini("gemma4:12b"), false)
  assert.equal(isGemini("toString"), false)
})

// ---------- "Think harder" ----------

const HARD = "Count the permutations of 1 to 8 where p(i) is neither i nor i + 1."

test("Think harder asks the last question again of the stronger model, with the chat before it, and its answer takes the earlier one's place", { timeout: 10000 }, async () => {
  const { remote, here, client, done } = await setUp({ replies: [{ words: ["3896."] }, { words: ["5413."] }, { words: ["Because."] }] })
  try {
    await say(client, HARD)
    assert.equal(client.lastQuestion(), HARD)
    let shown = ""
    assert.equal(await client.thinkHarder((piece) => (shown += piece)), "5413.")
    assert.equal(shown, "5413.")
    const [first, again] = remote.sent.map((r) => r.body)
    assert.equal(first.model, MODEL)
    assert.equal(again.model, config.THINK_HARDER.model)
    assert.deepEqual(again.input, first.input) // the same question, as it was sent, with the same chat before it
    assert.deepEqual(again.generation_config, {
      thinking_level: config.THINK_HARDER.thinking,
      thinking_summaries: "none",
      max_output_tokens: config.THINK_HARDER.maxTokens
    })
    // A follow-up builds on the better answer, and the earlier one is gone.
    await say(client, "Why?")
    const texts = remote.sent[2].body.input.filter((s) => s.type === "model_output").map((s) => s.content[0].text)
    assert.ok(texts.includes("5413."))
    assert.ok(!texts.includes("3896."))
    assert.equal(remote.sent[2].body.model, MODEL) // the everyday model again
    assert.equal(here.sent.length, 0)
  } finally {
    done()
  }
})

test("with nothing answered, Think harder asks nothing", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp()
  try {
    assert.equal(client.lastQuestion(), null)
    await assert.rejects(client.thinkHarder(() => {}), /Nothing has been answered yet/)
    assert.equal(remote.sent.length, 0)
  } finally {
    done()
  }
})

test("Think harder waits longer for first words than an everyday answer, and a failure keeps the earlier answer", { timeout: 10000 }, async () => {
  const { remote, here, client, done } = await setUp({
    options: { firstWordsMs: 200 },
    replies: [{ words: ["3896."] }, { words: ["5413."], quiet: { after: 1, ms: 600 } }, refused(500, "busy"), { words: ["Fine."] }]
  })
  try {
    await say(client, HARD)
    assert.equal(await client.thinkHarder(() => {}), "5413.") // 600 ms before its words: too slow for an everyday answer here
    await assert.rejects(client.thinkHarder(() => {}), /could not answer.*The earlier answer stands/)
    assert.equal(here.sent.length, 0) // the model on this Mac does not stand in
    assert.equal(client.lastQuestion(), HARD)
    await say(client, "And?")
    const texts = remote.sent[3].body.input.filter((s) => s.type === "model_output").map((s) => s.content[0].text)
    assert.ok(texts.includes("5413."))
  } finally {
    done()
  }
})

test("Reset while Think harder is waiting stops it, and its answer replaces nothing", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["3896."] }, { silent: true }, { words: ["Fresh."] }] })
  try {
    await say(client, HARD)
    const waiting = client.thinkHarder(() => {})
    while (remote.sent.length < 2) await new Promise((r) => setTimeout(r, 5))
    client.reset()
    await assert.rejects(waiting, /Cancelled/)
    assert.equal(client.lastQuestion(), null)
    await say(client, "A new question?")
    const texts = remote.sent[2].body.input.filter((s) => s.type === "model_output").map((s) => s.content[0].text)
    assert.ok(!texts.includes("3896."))
  } finally {
    done()
  }
})

test("Think harder has its own shortcut, which no other action uses", () => {
  assert.equal(config.SHORTCUTS.thinkHarder, "Control+Alt+T")
  const all = Object.values(config.SHORTCUTS)
  assert.equal(new Set(all).size, all.length)
})

// ---------- the model buttons ----------

const pickOf = (key) => config.MODEL_PICKS.find((p) => p.key === key)
async function sayWith(client, question, key) {
  let shown = ""
  const reply = await client.send(question, undefined, (piece) => (shown += piece), { pick: pickOf(key) })
  return { reply, shown }
}

test("a model button asks its model whatever the kind of question, at its own thinking level, and the next question goes back to the app's choice", { timeout: 10000 }, async () => {
  const { remote, here, client, usage, notices, done } = await setUp({ replies: [{ words: ["395."] }, { words: ["81."] }] })
  try {
    assert.equal((await sayWith(client, SUM, "hydrogen")).reply, "395.")
    client.cancel()
    await say(client, "What is 18% of 450?")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.equal(spec.modelByQuestion.sum, undefined) // a sum is not sent there by the app itself
    assert.deepEqual(remote.sent.map((r) => r.body.model), ["gemini-4-hydrogen", MODEL])
    assert.deepEqual(usage.map((u) => u.model), ["gemini-4-hydrogen", MODEL])
    assert.deepEqual(remote.sent.map((r) => r.body.generation_config.thinking_level), [pickOf("hydrogen").thinking, spec.byQuestion.sum])
    assert.equal(remote.sent[0].body.generation_config.max_output_tokens, config.GEMINI_ANSWER_TOKENS)
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 0)
  } finally {
    done()
  }
})

test("Fast keeps a question with the everyday model that the app would have sent to another", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["About 11,000."] }] })
  try {
    await sayWith(client, ESTIMATE, "fast")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.notEqual(spec.modelByQuestion.estimate, MODEL)
    assert.deepEqual(remote.sent.map((r) => r.body.model), [MODEL])
    assert.equal(remote.sent[0].body.generation_config.thinking_level, spec.byQuestion.estimate)
  } finally {
    done()
  }
})

test("Neon picked for a new question has its own room and waits longer for first words", { timeout: 10000 }, async () => {
  const { remote, client, notices, done } = await setUp({
    options: { firstWordsMs: 200 },
    replies: [{ words: ["5413."], quiet: { after: 1, ms: 600 } }]
  })
  try {
    assert.equal((await sayWith(client, HARD, "neon")).reply, "5413.") // 600 ms before its words: too slow for an everyday answer here
    assert.equal(remote.sent.length, 1)
    assert.equal(remote.sent[0].body.model, config.THINK_HARDER.model)
    assert.deepEqual(remote.sent[0].body.generation_config, {
      thinking_level: config.THINK_HARDER.thinking,
      thinking_summaries: "none",
      max_output_tokens: config.THINK_HARDER.maxTokens
    })
    assert.equal(notices.length, 0)
  } finally {
    done()
  }
})

test("if the model picked fails before its first words, the everyday model answers at its usual settings and a notice says so", { timeout: 10000 }, async () => {
  const { remote, here, client, notices, done } = await setUp({ replies: [refused(503, "overloaded"), { words: ["395."] }] })
  try {
    assert.equal((await sayWith(client, SUM, "neon")).reply, "395.")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.deepEqual(remote.sent.map((r) => r.body.model), [config.THINK_HARDER.model, MODEL])
    assert.deepEqual(remote.sent[1].body.generation_config, {
      thinking_level: spec.byQuestion.sum,
      thinking_summaries: "none",
      max_output_tokens: config.GEMINI_ANSWER_TOKENS
    })
    assert.equal(here.sent.length, 0)
    assert.equal(notices.length, 1)
    assert.match(notices[0], /^Gemini 4 Neon did not answer \(.+\), so Gemini 3\.5 Flash-Lite is answering instead\.$/)
  } finally {
    done()
  }
})

test("a model button on a question already answered asks it again of that model, and its answer takes the earlier one's place", { timeout: 10000 }, async () => {
  const { remote, here, client, done } = await setUp({ replies: [{ words: ["3896."] }, { words: ["5413."] }, { words: ["Because."] }] })
  try {
    await say(client, HARD)
    let shown = ""
    assert.equal(await client.askAgain(pickOf("hydrogen"), (piece) => (shown += piece)), "5413.")
    assert.equal(shown, "5413.")
    const [first, again] = remote.sent.map((r) => r.body)
    assert.equal(first.model, MODEL)
    assert.equal(again.model, "gemini-4-hydrogen")
    assert.deepEqual(again.input, first.input) // the same question, as it was sent, with the same chat before it
    assert.deepEqual(again.generation_config, {
      thinking_level: "low",
      thinking_summaries: "none",
      max_output_tokens: config.GEMINI_ANSWER_TOKENS
    })
    await say(client, "Why?")
    const texts = remote.sent[2].body.input.filter((s) => s.type === "model_output").map((s) => s.content[0].text)
    assert.ok(texts.includes("5413."))
    assert.ok(!texts.includes("3896."))
    assert.equal(remote.sent[2].body.model, MODEL) // the app's own choice again
    assert.equal(here.sent.length, 0)
  } finally {
    done()
  }
})

test("Fast on a question already answered asks the everyday model, at its level for that kind of question", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["About 15,000."] }, { words: ["About 11,000."] }] })
  try {
    await say(client, ESTIMATE) // sent by the app to the model set for estimates
    assert.equal(await client.askAgain(pickOf("fast"), () => {}), "About 11,000.")
    const spec = config.GEMINI_MODELS[MODEL]
    assert.deepEqual(remote.sent.map((r) => r.body.model), [spec.modelByQuestion.estimate, MODEL])
    assert.equal(remote.sent[1].body.generation_config.thinking_level, spec.byQuestion.estimate)
    assert.equal(remote.sent[1].body.generation_config.max_output_tokens, config.GEMINI_ANSWER_TOKENS)
  } finally {
    done()
  }
})

test("a model button on a question already answered that fails keeps the earlier answer, and the Mac's model does not stand in", { timeout: 10000 }, async () => {
  const { remote, here, client, done } = await setUp({ replies: [{ words: ["3896."] }, refused(500, "busy"), { words: ["Fine."] }] })
  try {
    await say(client, HARD)
    await assert.rejects(client.askAgain(pickOf("hydrogen"), () => {}), /^Error: Gemini 4 Hydrogen could not answer: .*The earlier answer stands\.$/)
    assert.equal(here.sent.length, 0)
    assert.equal(client.lastQuestion(), HARD)
    await say(client, "And?")
    const texts = remote.sent[2].body.input.filter((s) => s.type === "model_output").map((s) => s.content[0].text)
    assert.ok(texts.includes("3896."))
  } finally {
    done()
  }
})

test("there is a button for each of three models, each with a shortcut of its own", () => {
  assert.deepEqual(config.MODEL_PICKS.map((p) => p.key), ["fast", "hydrogen", "neon"])
  assert.deepEqual(config.MODEL_PICKS.map((p) => p.model), ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-4-neon"])
  assert.deepEqual(config.MODEL_PICKS.map((p) => config.SHORTCUTS[p.shortcut]), ["Control+Alt+1", "Control+Alt+2", "Control+Alt+3"])
  const all = Object.values(config.SHORTCUTS)
  assert.equal(new Set(all).size, all.length)
  assert.ok(isGemini(config.MODEL_PICKS[0].model)) // Fast is the everyday model itself
})

test("an energy-route question gets the answer-form rules after the notes; a question on another route does not", { timeout: 10000 }, async () => {
  const { remote, client, done } = await setUp({ replies: [{ words: ["NESO balances the system."] }, { words: ["Four."] }] })
  const form = config.ENERGY_ANSWER_FORM
  try {
    client.setFixed({ any: true, pinned: "The user's pinned notes:\n\nPINNED" })
    await say(client, "What does NESO do?")
    const first = JSON.stringify(remote.sent[0].body)
    assert.ok(first.includes(JSON.stringify(form).slice(1, 80)), "the rules were not sent")
    // After the notes, so the start of the prompt is the same as for any question.
    assert.ok(first.indexOf("PINNED") < first.indexOf(JSON.stringify(form).slice(1, 40)))
    client.reset()
    await say(client, "What is two plus two?")
    assert.ok(!JSON.stringify(remote.sent[1].body).includes(JSON.stringify(form).slice(1, 80)))
  } finally {
    done()
  }
})

test("once a conversation is on the energy route, later turns stay on it, with its model and rules, unless plainly about the user; Reset ends it (NEXT-13)", { timeout: 10000 }, async () => {
  const replies = ["NESO balances the system.", "Yes.", "Yes, I'd hold.", "Four.", "I studied maths.", "Four."].map((w) => ({ words: [w] }))
  const { remote, client, done } = await setUp({ replies })
  const has = (i) => JSON.stringify(remote.sent[i].body).includes(JSON.stringify(config.ENERGY_ANSWER_FORM).slice(1, 80))
  const spec = config.GEMINI_MODELS[MODEL]
  try {
    client.setFixed({ any: true, pinned: "The user's pinned notes:\n\nPINNED" })
    await say(client, "What does NESO do?")
    await say(client, "Are you sure?")
    await say(client, "An hour before, the wind forecast drops. Does that change what you'd do?")
    await say(client, "What is two plus two?")
    await say(client, "Tell me about your degree.")
    client.reset()
    await say(client, "What is two plus two?")
    assert.deepEqual(remote.sent.map((_, i) => has(i)), [true, true, true, true, false, false])
    const hyd = spec.modelByQuestion.energy
    assert.deepEqual(remote.sent.map((r) => r.body.model), [hyd, hyd, hyd, hyd, MODEL, MODEL])
    assert.equal(remote.sent[2].body.generation_config.thinking_level, spec.byQuestion.energy)
  } finally {
    done()
  }
})
