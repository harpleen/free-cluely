// A stand-in for the native helper, for testing electron/Listener.ts
// without sound, permission or the speech recogniser. It prints the lines
// it is given, at the times it is given, and then behaves as the real
// helper does: it stays until its standard input closes.
//
//   node stand-in-helper.mjs listen '<script>'
//
// The script is a JSON list of steps. Each step is one of:
//   { "after": 50, "line": { "type": "ready" } }   print a line after 50 ms
//   { "after": 50, "raw": "half a li" }            print text as it is, with no newline
//   { "after": 50, "complain": "out of memory" }   print a line to standard error
//   { "after": 50, "deaf": true }                  from now on, take no notice of being told to stop
//   { "after": 50, "exit": 75 }                    stop with this exit code
const script = JSON.parse(process.argv[3] ?? "[]")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let deaf = false

process.stdin.resume()
process.stdin.on("end", () => process.exit(0))
process.on("SIGTERM", () => {
  if (!deaf) process.exit(0)
})

for (const step of script) {
  await sleep(step.after ?? 0)
  if (step.line) process.stdout.write(`${JSON.stringify(step.line)}\n`)
  if (step.raw !== undefined) process.stdout.write(step.raw)
  if (step.complain !== undefined) process.stderr.write(`${step.complain}\n`)
  if (step.deaf) deaf = true
  if (step.exit !== undefined) process.exit(step.exit)
}
