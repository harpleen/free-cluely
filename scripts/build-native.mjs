// Builds the app's small native helper (native/helper, in Swift) into
// dist-native/fc-helper, when it is missing or older than its source.
//
//   npm run build:native            build if needed
//   npm run build:native -- --force build regardless
//
// The helper reads text off screenshots and listens to the Mac's sound.
// It needs Apple's compiler, which comes with Xcode or its command-line
// tools (`xcode-select --install`). Without the compiler this script says
// so and carries on: the app still works, reading screenshots with the
// model instead (slower) and with listening unavailable.

import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sourceDir = path.join(root, "native", "helper")
const out = path.join(root, "dist-native", "fc-helper")

const sources = fs
  .readdirSync(sourceDir)
  .filter((name) => name.endsWith(".swift"))
  .sort()
  .map((name) => path.join(sourceDir, name))
const newest = Math.max(...sources.map((file) => fs.statSync(file).mtimeMs))

if (!process.argv.includes("--force") && fs.existsSync(out) && fs.statSync(out).mtimeMs >= newest) {
  process.exit(0)
}

if (process.platform !== "darwin" || spawnSync("/usr/bin/xcrun", ["--find", "swiftc"]).status !== 0) {
  console.warn(
    "\nThe native helper was not built: Apple's Swift compiler was not found.\n" +
      "Install it with `xcode-select --install` and run `npm run build:native`.\n" +
      "Until then screenshots are read by the model (slower) and listening is off.\n"
  )
  process.exit(0)
}

fs.mkdirSync(path.dirname(out), { recursive: true })
// The deployment target is the oldest macOS the helper will start on.
// Reading screenshots works from there up; listening checks for macOS 26
// when it is asked for.
execFileSync("/usr/bin/xcrun", ["swiftc", "-O", "-target", "arm64-apple-macosx14.0", ...sources, "-o", out], {
  stdio: "inherit"
})
console.log(`Built ${path.relative(root, out)}`)
