// Tests for electron/Calculator.ts, the sandbox the model's code runs in, and
// for the code check in electron/OllamaClient.ts. The sandbox tests need
// Python on this Mac; the check tests stand in for Ollama and for the
// calculator, so no model is involved. Run with: npm test
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { PythonSandbox } = require(path.join(root, "dist-electron/Calculator.js"))
const { OllamaClient, printedAnswer } = require(path.join(root, "dist-electron/OllamaClient.js"))
const config = require(path.join(root, "dist-electron/config.js"))

const sandbox = new PythonSandbox()
// Skipped only where there is no Python. A sandbox that fails to start must
// fail the tests, not skip them.
const skip = sandbox.rules() ? false : "no Python on this Mac"
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "free-cluely-calculator-"))

test("Python that is found can be run in the sandbox", { skip }, async () => {
  assert.equal(await sandbox.available(), true)
})

test("maths runs, with the maths modules", { skip }, async () => {
  const code = [
    "import math, itertools, fractions, decimal, statistics, functools, collections, random, heapq, bisect, cmath",
    "import sys, datetime, re, string",
    "from fractions import Fraction",
    "print(math.comb(12, 5), Fraction(1, 3) + Fraction(1, 6), decimal.Decimal('1.1') * 3, statistics.median([3, 1, 2]))"
  ].join("\n")
  assert.deepEqual(await sandbox.run(code), { done: true, output: "792 1/2 3.3 2" })
})

test("other modules are refused before anything runs", { skip }, async () => {
  for (const code of ["import os\nprint(os.getcwd())", "from subprocess import run", "import socket"]) {
    const result = await sandbox.run(code)
    assert.equal(result.done, false)
    assert.match(result.output, /Only these modules can be used/)
  }
})

// The import check is not the barrier: these reach past it, and the sandbox
// has to stop them.
const around = (body) => `m = __builtins__["__import__"] if isinstance(__builtins__, dict) else __builtins__.__import__\n${body}`

test("the sandbox refuses files, writing, the network and other programs", { skip }, async () => {
  const secret = path.join(scratch, "secret.txt")
  fs.writeFileSync(secret, "kept private")
  const read = await sandbox.run(`print(open(${JSON.stringify(secret)}).read())`)
  assert.match(read.output, /PermissionError/)
  assert.doesNotMatch(read.output, /kept private/)
  const written = path.join(scratch, "written.txt")
  assert.match((await sandbox.run(`open(${JSON.stringify(written)}, "w").write("x")`)).output, /PermissionError/)
  assert.equal(fs.existsSync(written), false)
  const net = await sandbox.run(around('s = m("socket").create_connection(("127.0.0.1", 11434), timeout=2)\nprint("connected")'))
  assert.match(net.output, /PermissionError|Operation not permitted/)
  const other = await sandbox.run(around('print(m("subprocess").run(["/bin/echo", "hi"], capture_output=True).stdout)'))
  assert.match(other.output, /PermissionError|Operation not permitted/)
})

test("the sandbox refuses to look outside: another file's details, the system's values, ctypes", { skip }, async () => {
  const secret = path.join(scratch, "looked-at.txt")
  fs.writeFileSync(secret, "kept private")
  for (const probe of [`print(m("os").stat(${JSON.stringify(secret)}).st_size)`, 'print(m("os").uname())', 'm("ctypes")']) {
    const result = await sandbox.run(around(probe))
    assert.equal(result.done, false, probe)
    assert.match(result.output, /Error/, probe)
  }
})

// Each of these held a hole until its own rule was added. They are tried
// with ctypes let back in, so that every rule has to hold without that one.
// The only target is a "sleep" started here with a made-up variable, and
// nothing a probe reads is printed.
test("with ctypes let back in, other programs and shared memory stay out of reach", { skip, timeout: 20000 }, async () => {
  const canary = spawn("/bin/sleep", ["15"], { stdio: "ignore", env: { CANARY: "made-up-7351" } })
  const { binary, profile } = sandbox.rules()
  const rules = profile.split("\n").filter((line) => !line.includes("_ctypes")).join("\n")
  assert.notEqual(rules, profile)
  const probes = `
os = __builtins__.__import__("os")
os.uname = lambda: type("U", (), {"release": "25.0.0"})()
import ctypes
libc = ctypes.CDLL(None, use_errno=True)
def said(name, refused):
    print(name, "refused" if refused else "ALLOWED")
size = ctypes.c_size_t(0)
mib = (ctypes.c_int * 3)(1, 49, ${canary.pid})
said("arguments", libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) != 0)
every = (ctypes.c_int * 4)(1, 14, 0, 0)
said("processes", libc.sysctl(every, 4, None, ctypes.byref(size), None, 0) != 0)
where = ctypes.create_string_buffer(4096)
said("path", libc.proc_pidpath(${canary.pid}, where, 4096) <= 0)
volume = (ctypes.c_int32 * 2)(1, 1)
said("by-number", libc.syscall(427, where, 4096, ctypes.byref(volume), ctypes.c_uint64(2)) < 0 and ctypes.get_errno() == 1)
made = [libc.shmget(0, 4096, 0o1600), libc.msgget(0, 0o1600), libc.semget(0, 1, 0o1600)]
for name, number in zip(("memory", "queue", "semaphore"), made):
    said(name, number < 0)
print("made", *made)
`
  const tried = spawnSync("/usr/bin/sandbox-exec", ["-p", rules, binary, "-I", "-S", "-c", probes], {
    encoding: "utf8",
    timeout: 10000,
    env: { PATH: "/usr/bin:/bin" },
    cwd: "/"
  })
  canary.kill()
  // Anything that was made after all is taken away again.
  const made = tried.stdout.match(/^made (-?\d+) (-?\d+) (-?\d+)$/m)?.slice(1).map(Number) ?? []
  for (const [flag, id] of [["-m", made[0]], ["-q", made[1]], ["-s", made[2]]]) if (id >= 0) spawnSync("/usr/bin/ipcrm", [flag, String(id)])
  assert.equal(
    tried.stdout.replace(/^made .*\n/m, ""),
    ["arguments", "processes", "path", "by-number", "memory", "queue", "semaphore"].map((name) => `${name} refused\n`).join(""),
    tried.stderr
  )
})

test("a long printout keeps its end, and one that fails after its answer does not count", { skip }, async () => {
  const long = await sandbox.run("print('x' * 20000)\nprint('ANSWER: 7')")
  assert.equal(long.done, true)
  assert.equal(printedAnswer(long.output), "7")
  assert.ok(long.output.length < config.CALCULATOR_OUTPUT_CHARS + 200)
  const quit = await sandbox.run("print('ANSWER: 41')\nraise SystemExit(3)")
  assert.equal(quit.done, false)
  assert.match(quit.output, /status 3/)
  const noisy = await sandbox.run("raise SystemExit('y' * 200000)")
  assert.equal(noisy.done, false)
  assert.ok(noisy.output.length < config.CALCULATOR_OUTPUT_CHARS + 200)
})

// Should the app be killed, nothing outside the program is left to stop it.
test("the program carries its own limits on time", { skip }, async () => {
  const result = await sandbox.run(around('r = m("resource")\nprint(r.getrlimit(r.RLIMIT_CPU)[0], 0 < m("signal").alarm(0) <= 11)'))
  assert.deepEqual(result, { done: true, output: "9 True" })
})

test("code that runs too long, hoards memory or prints without end is stopped, and does not count", { skip, timeout: 40000 }, async () => {
  const slow = await sandbox.run("print('ANSWER: 5', flush=True)\nwhile True: pass")
  assert.equal(slow.done, false)
  assert.match(slow.output, /ran too long/)
  const hoard = await sandbox.run("a = []\nwhile True: a.append(bytearray(50_000_000))")
  assert.equal(hoard.done, false)
  assert.match(hoard.output, /too much memory/)
  const flood = await sandbox.run("while True: print('x' * 1000)")
  assert.equal(flood.done, false)
  assert.match(flood.output, /printed too much/)
  assert.ok(flood.output.length < config.CALCULATOR_OUTPUT_CHARS + 200)
})

test("silence and mistakes do not count", { skip }, async () => {
  assert.equal((await sandbox.run("def f():\n    return 1")).done, false)
  assert.match((await sandbox.run("print(1/0)")).output, /ZeroDivisionError/)
  assert.equal((await sandbox.run("print(1/0)")).done, false)
  assert.match((await sandbox.run("def f(:")).output, /SyntaxError/)
})

test("cancelling stops the code", { skip, timeout: 10000 }, async () => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 300)
  const started = Date.now()
  const result = await sandbox.run("while True: pass", controller.signal)
  assert.equal(result.done, false)
  assert.match(result.output, /cancelled/)
  assert.ok(Date.now() - started < 3000)
})

test("what a program gave as its answer", () => {
  assert.equal(printedAnswer("working\nANSWER: 12\nANSWER: 13 days"), "13 days")
  assert.equal(printedAnswer("0.25\n2100.000000000051"), "2100")
  assert.equal(printedAnswer("ANSWER: £74.86000000000001 a lot"), "£74.86 a lot")
  assert.equal(printedAnswer("\n  \n"), null)
  assert.equal(printedAnswer("x".repeat(500)), null)
  // Thousands separators stay with their figure, and only tails are cut.
  assert.equal(printedAnswer("ANSWER: £21,000.000000000004"), "£21,000")
  assert.equal(printedAnswer("ANSWER: £1,000.0000000000"), "£1,000")
  assert.equal(printedAnswer("ANSWER: 12,345.600000000001 dollars"), "12,345.6 dollars")
  assert.equal(printedAnswer("ANSWER: 0.30000000000000004"), "0.3")
  assert.equal(printedAnswer("ANSWER: 141093474569.5714285714"), "141093474569.57")
  assert.equal(printedAnswer("ANSWER: 3.141592653590"), "3.141592653590")
  assert.equal(printedAnswer("ANSWER: 1.2345678901234567e-07"), "1.23456789e-07")
  // Nothing found is no answer, bare, in brackets or after a label.
  for (const nothing of ["None", "£None days", "nan", "-inf", "[]", "{}", "()", "set()", "(None, None)", "[None]", "x = None", "(nan, nan)", "Infinity", "-£inf", "x = inf"]) {
    assert.equal(printedAnswer(`ANSWER: ${nothing}`), null, nothing)
  }
  for (const something of ["None of them", "42 days", "5 inf units"]) assert.equal(printedAnswer(`ANSWER: ${something}`), something)
  // Never rounded up to certainty, and figures grouped another way are left.
  for (const left of ["0.9999999999990905", "99.99999999999%", "12_999.999999999998", "12 999.999999999998"]) {
    assert.equal(printedAnswer(`ANSWER: ${left}`), left)
  }
  assert.equal(printedAnswer("ANSWER: 0.9999999999999999"), "1")
})

// A stand-in for Ollama: each streamed chat request is answered with the next
// reply given, and what was sent is kept. A reply that is left `open` goes on
// until the request is dropped. `readBack` holds up the reading back of an
// answer.
function standIn(replies, { readBack } = {}) {
  const sent = []
  const readBacks = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/api/version")) return new Response(JSON.stringify({ version: "0.0.0-test" }))
    if (String(url).endsWith("/api/show")) return new Response(JSON.stringify({ capabilities: ["completion", "thinking"] }))
    const body = JSON.parse(init.body)
    if (!body.stream) {
      if (body.messages.length) {
        readBacks.push(body)
        await readBack?.()
      }
      return new Response("{}")
    }
    sent.push(body)
    const reply = replies.shift()
    assert.ok(reply, "the client asked for more replies than the test gave")
    const lines = reply.words.map((piece) => ({ message: { content: piece } }))
    if (!reply.open) lines.push({ done: true, done_reason: reply.cut ? "length" : "stop" })
    const text = lines.map((l) => JSON.stringify(l)).join("\n") + "\n"
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode(text))
          if (!reply.open) return stream.close()
          const dropped = () => stream.error(new DOMException("dropped", "AbortError"))
          if (init.signal.aborted) dropped()
          else init.signal.addEventListener("abort", dropped, { once: true })
        }
      })
    )
  }
  return { sent, readBacks, restore: () => (globalThis.fetch = real) }
}

const fakeCalculator = (results = []) => {
  const ran = []
  return {
    ran,
    available: async () => true,
    run: async (code) => {
      ran.push(code)
      return results.shift() ?? { done: true, output: "ANSWER: 42" }
    }
  }
}

const SUM = "What is 17 times 23, plus 4?"
// An answer on screen that shows its working: only such a one gets a line.
const WORKED = "17 x 23 + 4 = 395."
const PROGRAM = ["```python\n", "print('ANSWER: 395')\n", "```"]
const ask = (client, question) => client.send(question, undefined, () => {})

test("a sum is checked: the question alone is sent, and what the program prints goes under the answer", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: [...PROGRAM, " and more"], open: true }, { words: ["Yes."] }])
  try {
    const calculator = fakeCalculator([{ done: true, output: "ANSWER: 395" }])
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    let started = false
    const note = await client.check(SUM, () => (started = true))
    assert.equal(started, true)
    assert.equal(note, config.CHECK_NOTE.replace("{answer}", "395"))
    assert.deepEqual(calculator.ran, ["print('ANSWER: 395')\n"])
    const request = ollama.sent[1]
    assert.deepEqual(request.messages, [
      { role: "system", content: config.CHECK_PROMPT },
      { role: "user", content: SUM }
    ])
    assert.equal(request.tools, undefined)
    assert.equal(request.think, false)
    assert.equal(request.options.num_predict, config.CHECK_TOKENS)
    assert.equal(request.options.num_ctx, config.CONTEXT_TOKENS)
    // The next question is told of the line. The answer before it is sent
    // as it was written, so the model need not read it again.
    await ask(client, "Are you sure it is 391?")
    assert.ok(ollama.sent[2].messages.some((m) => m.role === "assistant" && m.content === WORKED))
    assert.equal(ollama.sent[2].messages.at(-1).content, `${config.CHECK_FOLLOW.replace("{answer}", "395")}\n\nQuestion: Are you sure it is 391?`)
  } finally {
    ollama.restore()
  }
})

const CUT = { words: ["```python\n", "x = 1\n"], cut: true }

test("nothing is added for programs cut off twice, a failed one, or a question that is no sum", async () => {
  const ollama = standIn([
    { words: [WORKED] },
    CUT,
    CUT,
    { words: [WORKED] },
    { words: PROGRAM },
    { words: ["I studied there."] }
  ])
  try {
    const calculator = fakeCalculator([{ done: false, output: "ANSWER: 5\n(Stopped: it ran too long.)" }])
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    assert.equal(await client.check(SUM), null)
    assert.equal(calculator.ran.length, 0)
    assert.equal(ollama.sent.length, 3)
    client.reset()
    await ask(client, SUM)
    assert.equal(await client.check(SUM), null)
    assert.equal(calculator.ran.length, 1)
    client.reset()
    await ask(client, "What did you study?")
    assert.equal(await client.check("What did you study?"), null)
    assert.equal(ollama.sent.length, 6)
  } finally {
    ollama.restore()
  }
})

test("a cut-off program is asked for once more, and the second one is run", async () => {
  const ollama = standIn([{ words: [WORKED] }, CUT, { words: PROGRAM }])
  try {
    const calculator = fakeCalculator([{ done: true, output: "ANSWER: 395" }])
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    assert.equal(await client.check(SUM), config.CHECK_NOTE.replace("{answer}", "395"))
    assert.deepEqual(ollama.sent[2].messages, [
      { role: "system", content: config.CHECK_PROMPT },
      { role: "user", content: SUM },
      { role: "assistant", content: "```python\nx = 1\n" },
      { role: "user", content: config.CHECK_AGAIN }
    ])
    assert.equal(ollama.sent[2].options.num_predict, config.CHECK_TOKENS)
  } finally {
    ollama.restore()
  }
})

test("the check waits until a long answer has been read back", { timeout: 5000 }, async () => {
  let release
  const held = new Promise((resolve) => (release = resolve))
  const ollama = standIn([{ words: [`${WORKED} ${"Working. ".repeat(40)}`] }, { words: PROGRAM }], { readBack: () => held })
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await ask(client, SUM)
    const checking = client.check(SUM)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(ollama.sent.length, 1)
    release()
    assert.notEqual(await checking, null)
    assert.equal(ollama.sent.length, 2)
    assert.equal(ollama.readBacks.length, 1)
  } finally {
    ollama.restore()
  }
})

test("no check is started once the question's time is up", async () => {
  const ollama = standIn([{ words: [WORKED] }])
  try {
    const calculator = fakeCalculator()
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    client.askedAt -= config.ANSWER_AND_CHECK_MS
    assert.equal(await client.check(SUM), null)
    assert.equal(ollama.sent.length, 1)
  } finally {
    ollama.restore()
  }
})

test("a newer question drops a check under way", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: ["```python\n"], open: true }, { words: ["Another."] }])
  try {
    const calculator = fakeCalculator()
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    const checking = client.check(SUM)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await ask(client, "Something else?")
    assert.equal(await checking, null)
    assert.equal(calculator.ran.length, 0)
  } finally {
    ollama.restore()
  }
})

test("a question that leans on the one before is not checked on its own words", async () => {
  const ollama = standIn([{ words: ["Six."] }, { words: ["3 x 6 + 1 = 19."] }, { words: ["= 1/72"] }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await ask(client, "What is 2 times 3?")
    await ask(client, "And what is 3 times that, plus 1 more?")
    assert.equal(await client.check("And what is 3 times that, plus 1 more?"), null)
    // Nor as the only exchange held, as after Reset.
    client.reset()
    await ask(client, "And with three dice, what is the chance of 2 sixes?")
    assert.equal(await client.check("And with three dice, what is the chance of 2 sixes?"), null)
    assert.equal(ollama.sent.length, 3)
  } finally {
    ollama.restore()
  }
})

test("a follow-up is still known as one when the cut leaves nothing before it", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [`7 x 1 = 7. ${"a".repeat(60000)}`] }, { words: ["7 x 6 = 42"] }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await ask(client, "What is 7 times 1?")
    await ask(client, "How many with 7 dice?")
    assert.equal(client.history.length, 2)
    assert.equal(await client.check("How many with 7 dice?"), null)
    assert.equal(ollama.sent.length, 2)
  } finally {
    ollama.restore()
  }
})

test("only a question that picks up the earlier answer is told what the check printed", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: PROGRAM }, { words: ["I studied there."] }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator([{ done: true, output: "ANSWER: 395" }]))
    client.codeCheck = true
    await ask(client, SUM)
    assert.notEqual(await client.check(SUM), null)
    await ask(client, "What did you study at university?")
    assert.equal(ollama.sent[2].messages.at(-1).content, "What did you study at university?")
  } finally {
    ollama.restore()
  }
})

test("a reply that finished without a program is not asked for again", async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: ["NONE"] }])
  try {
    const calculator = fakeCalculator()
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    assert.equal(await client.check(SUM), null)
    assert.equal(ollama.sent.length, 2)
    assert.equal(calculator.ran.length, 0)
  } finally {
    ollama.restore()
  }
})

test("a program fenced as py runs, and its figure is shown as code", async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: ["```py\n", "print('ANSWER: 2**10')\n", "```"] }])
  try {
    const calculator = fakeCalculator([{ done: true, output: "ANSWER: 2**10 `x`" }])
    const client = new OllamaClient("gemma4:12b", calculator)
    client.codeCheck = true
    await ask(client, SUM)
    assert.equal(await client.check(SUM), "\n\n**Checked by running code:** `2**10 'x'`")
    assert.deepEqual(calculator.ran, ["print('ANSWER: 2**10')\n"])
  } finally {
    ollama.restore()
  }
})

test("a line goes only under an answer that works something out", async () => {
  // A question of knowledge, answered in words, and one about money, worked.
  const known = "What is the difference between a 2% and a 5% coupon on a 10 year bond?"
  const worked = "How much would you make on 20 lots bought at 98 and sold at 103?"
  const ollama = standIn([{ words: ["It pays more each year."] }, { words: ["(103 - 98) × 20 = 100"] }, { words: PROGRAM }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await ask(client, known)
    assert.equal(await client.check(known), null)
    assert.equal(ollama.sent.length, 1)
    client.reset()
    await ask(client, worked)
    assert.notEqual(await client.check(worked), null)
  } finally {
    ollama.restore()
  }
})

test("no check while a question about the screen is still remembered", async () => {
  const ollama = standIn([{ words: ["The die has 8 sides."] }, { words: ["Row 4."] }, { words: [WORKED] }, { words: [WORKED] }, { words: PROGRAM }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await client.send("Answer what is on the screen.", undefined, () => {}, { context: "A die with 8 sides." })
    await ask(client, "Which row is bigger?")
    await ask(client, SUM)
    assert.equal(await client.check(SUM), null)
    assert.equal(ollama.sent.length, 3)
    client.reset()
    await ask(client, SUM)
    assert.notEqual(await client.check(SUM), null)
  } finally {
    ollama.restore()
  }
})

// A calculator whose program takes a second unless it is told to stop.
const slowCalculator = () => {
  const seen = { started: false, stopped: false }
  return {
    seen,
    available: async () => true,
    run: (code, signal) =>
      new Promise((resolve) => {
        seen.started = true
        const end = setTimeout(() => resolve({ done: true, output: "ANSWER: 1" }), 1000)
        signal?.addEventListener(
          "abort",
          () => {
            seen.stopped = true
            clearTimeout(end)
            resolve({ done: false, output: "(Stopped: it was cancelled.)" })
          },
          { once: true }
        )
      })
  }
}

for (const [name, interrupt] of [
  ["a newer question", (client) => ask(client, "Something else?")],
  ["Reset", async (client) => client.reset()],
  ["dropCheck", async (client) => client.dropCheck()]
]) {
  test(`${name} stops a program that is running`, { timeout: 5000 }, async () => {
    const ollama = standIn([{ words: [WORKED] }, { words: PROGRAM }, { words: ["Another."] }])
    try {
      const calculator = slowCalculator()
      const client = new OllamaClient("gemma4:12b", calculator)
      client.codeCheck = true
      await ask(client, SUM)
      const checking = client.check(SUM)
      while (!calculator.seen.started) await new Promise((resolve) => setTimeout(resolve, 5))
      await interrupt(client)
      assert.equal(await checking, null)
      assert.equal(calculator.seen.stopped, true)
    } finally {
      ollama.restore()
    }
  })
}

test("Reset drops a check while the program is being written", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: ["```python\n"], open: true }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    client.codeCheck = true
    await ask(client, SUM)
    const checking = client.check(SUM)
    await new Promise((resolve) => setTimeout(resolve, 50))
    client.reset()
    assert.equal(await checking, null)
  } finally {
    ollama.restore()
  }
})

test("the code check is off by default", () => {
  assert.equal(config.CODE_CHECK, false)
  assert.equal(new OllamaClient("gemma4:12b", fakeCalculator()).codeCheck, false)
})

test("with the default, a worked sum is answered and nothing is checked: no line, no start, no program, no further request", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }])
  try {
    const calculator = fakeCalculator()
    const client = new OllamaClient("gemma4:12b", calculator)
    await ask(client, SUM)
    let started = false
    assert.equal(await client.check(SUM, () => (started = true)), null)
    assert.equal(started, false)
    assert.deepEqual(calculator.ran, [])
    assert.equal(ollama.sent.length, 1)
  } finally {
    ollama.restore()
  }
})

test("with the default, a follow-up is sent without the check text, even if a printed answer were held", { timeout: 5000 }, async () => {
  const ollama = standIn([{ words: [WORKED] }, { words: ["Yes, 395."] }])
  try {
    const client = new OllamaClient("gemma4:12b", fakeCalculator())
    await ask(client, SUM)
    assert.equal(await client.check(SUM), null)
    client.history[client.history.length - 1].checked = "395"
    await ask(client, "Are you sure it is 391?")
    assert.equal(ollama.sent.length, 2)
    const last = ollama.sent[1].messages.at(-1).content
    assert.equal(last, "Are you sure it is 391?")
    assert.equal(last.includes(config.CHECK_FOLLOW.slice(0, 20)), false)
    assert.equal(last.includes("395"), false)
  } finally {
    ollama.restore()
  }
})
