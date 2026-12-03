import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import {
  CALCULATOR_ALSO,
  CALCULATOR_MEMORY_KB,
  CALCULATOR_MODULES,
  CALCULATOR_OUTPUT_CHARS,
  CALCULATOR_TIME_LIMIT_MS
} from "./config"

// Runs the short Python the model writes to check a sum. The model reads
// whatever is typed or said on a call, so nothing it writes is trusted: the
// code runs inside macOS's sandbox with no network, no writing, no other
// programs, no reading beyond Python itself and the system's libraries and
// no looking at other programs, under a time limit and a memory limit.
// (macOS still lets a program tell whether a file at a path it guesses is
// there; it cannot read it or learn anything else about it.)

export interface Run {
  done: boolean // the program ran to its end and printed: only then is there an answer
  output: string // what it printed (the end of it, if long), or why it did not finish
}

export interface Calculator {
  // Whether code can be run on this Mac.
  available(): Promise<boolean>
  // Never rejects.
  run(code: string, signal?: AbortSignal): Promise<Run>
}

// Pythons that may be used. Never /usr/bin/python3: without Apple's developer
// tools it opens a window asking to install them.
const PYTHONS = [
  "/opt/homebrew/bin/python3",
  "/usr/local/bin/python3",
  "/Library/Developer/CommandLineTools/usr/bin/python3"
]

interface Python {
  binary: string
  prefix: string
}

// The real program inside a framework build of Python, and the folder that
// holds its libraries.
function findPython(candidates: string[]): Python | null {
  for (const candidate of candidates) {
    try {
      const prefix = path.dirname(path.dirname(fs.realpathSync(candidate)))
      const binary = path.join(prefix, "Resources", "Python.app", "Contents", "MacOS", "Python")
      if (fs.existsSync(binary)) return { binary, prefix }
    } catch {
      // Not installed.
    }
  }
  return null
}

// Everything is refused except what Python needs to start and import its own
// modules (Homebrew's keeps some libraries beside it). Some things macOS lets
// through even then are refused by name, all found by a review of 3 Dec 2026:
// - other programs: their arguments and settings (so no reading of system
//   values at all), their open files and the list of them (process-info);
// - finding files by number (calls 427 and 217), which gets round the file
//   rules, and shared memory that outlives the program (System V, 251 to 265);
// - ctypes, which reaches the system directly, and installed packages. The
//   rules above hold without this one.
function profile({ binary, prefix }: Python): string {
  const q = (text: string) => JSON.stringify(text)
  const readable = [
    prefix,
    "/opt/homebrew/Cellar",
    "/opt/homebrew/opt",
    "/usr/lib",
    "/System/Library",
    "/System/Volumes/Preboot/Cryptexes"
  ]
  // The folders on the way down to those may be looked up, nothing in them.
  const above = new Set(
    readable.flatMap((dir) => {
      const parts = dir.split("/").slice(1, -1)
      return parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)
    })
  )
  return [
    "(version 1)",
    "(deny default)",
    `(allow process-exec (literal ${q(binary)}))`,
    `(allow file-read-metadata ${[...above].map((dir) => `(literal ${q(dir)})`).join(" ")})`,
    `(allow file-read* (literal "/") ${readable.map((dir) => `(subpath ${q(dir)})`).join(" ")}`,
    `  (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/null"))`,
    `(deny file-read* (regex #"/_ctypes[^/]*[.]so$") (regex #"/site-packages/"))`,
    "(deny process-info*)",
    "(allow process-info* (target self))",
    "(deny syscall-unix (syscall-number 217 427 251 252 253 255 259 265))"
  ].join("\n")
}

// Reads the code, refuses imports other than the maths modules, and runs it.
// That list only keeps honest code to plain maths: the sandbox is the barrier.
// The limit on processor time and the alarm hold even if the app has gone.
const SECONDS = Math.ceil(CALCULATOR_TIME_LIMIT_MS / 1000) + 1
const GUARD = `import ast, resource, signal, sys
tree = ast.parse(sys.stdin.read(), "code")
allowed = ${JSON.stringify([...CALCULATOR_MODULES, ...CALCULATOR_ALSO])}
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        names = [alias.name for alias in node.names]
    elif isinstance(node, ast.ImportFrom):
        names = [node.module or ""]
    else:
        continue
    for name in names:
        if name.split(".")[0] not in allowed:
            sys.exit("Only these modules can be used: " + ", ".join(allowed))
resource.setrlimit(resource.RLIMIT_CPU, (${SECONDS}, ${SECONDS}))
signal.alarm(${SECONDS + 2})
exec(compile(tree, "code", "exec"), {"__name__": "__main__"})`

export class PythonSandbox implements Calculator {
  private readonly python: Python | null
  private checked: Promise<boolean> | undefined

  constructor(candidates: string[] = PYTHONS) {
    this.python = findPython(candidates)
  }

  // The program and the rules code runs under, for the tests that try the
  // rules one at a time.
  rules(): { binary: string; profile: string } | null {
    return this.python ? { binary: this.python.binary, profile: profile(this.python) } : null
  }

  // Tried once: a sum is run in the sandbox and its result read back.
  available(): Promise<boolean> {
    this.checked ??= this.python
      ? this.run("print(6 * 7)").then((r) => r.done && r.output === "42")
      : Promise.resolve(false)
    return this.checked
  }

  run(code: string, signal?: AbortSignal): Promise<Run> {
    const python = this.python
    const not = (output: string): Run => ({ done: false, output })
    if (!python) return Promise.resolve(not("Python is not installed on this Mac."))
    if (signal?.aborted) return Promise.resolve(not("Cancelled."))
    return new Promise((resolve) => {
      const child = spawn(
        "/usr/bin/sandbox-exec",
        ["-p", profile(python), python.binary, "-I", "-S", "-c", GUARD],
        { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" }, cwd: "/" }
      )
      // A start that fails outright reports an error, and may have no pipes.
      const failed = () => resolve(not("The code could not be run."))
      child.on("error", failed)
      if (!child.stdin || !child.stdout || !child.stderr) return failed()
      let out = "" // the end of what was printed
      let printed = 0
      let err = ""
      let why = ""
      const stop = (reason: string) => {
        why ||= reason
        child.kill("SIGKILL")
      }
      const timer = setTimeout(() => stop("it ran too long"), CALCULATOR_TIME_LIMIT_MS)
      const memory = setInterval(() => {
        execFile("/bin/ps", ["-o", "rss=", "-p", String(child.pid)], (error, stdout) => {
          if (!error && Number(stdout.trim()) > CALCULATOR_MEMORY_KB) stop("it used too much memory")
        })
      }, 200)
      const abort = () => stop("it was cancelled")
      signal?.addEventListener("abort", abort, { once: true })
      child.stdout.setEncoding("utf8")
      child.stderr.setEncoding("utf8")
      child.stdout.on("data", (data: string) => {
        printed += data.length
        out = (out + data).slice(-CALCULATOR_OUTPUT_CHARS)
        if (printed > CALCULATOR_OUTPUT_CHARS * 50) stop("it printed too much")
      })
      child.stderr.on("data", (data: string) => {
        err = (err + data).slice(-CALCULATOR_OUTPUT_CHARS)
      })
      child.stdin.on("error", () => {})
      child.on("close", (status, killedBy) => {
        clearTimeout(timer)
        clearInterval(memory)
        signal?.removeEventListener("abort", abort)
        const shown = out.trim()
        const cut = printed > CALCULATOR_OUTPUT_CHARS
        const parts: string[] = []
        if (shown) parts.push(cut ? `(The start is cut.)\n${shown}` : shown)
        if (why) parts.push(`(Stopped: ${why}.)`)
        else if (status !== 0) {
          const last = err.trim().split("\n").slice(-3).join("\n").slice(-1000)
          parts.push(`${last}\n(Failed: ${killedBy ?? `status ${status}`}.)`.trim())
        }
        // Only a program that ran to its end has an answer; of a long
        // printout, only one whose "ANSWER:" line is in the part kept.
        const done = !why && status === 0 && shown !== "" && (!cut || shown.includes("ANSWER:"))
        resolve({ done, output: parts.join("\n") || "(Nothing printed.)" })
      })
      child.stdin.end(code)
    })
  }
}
