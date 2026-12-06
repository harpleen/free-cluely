// Installs the app that `npm run dist` built, in place of the copy in
// Applications, and then removes the build output. Left there, the built
// copy is a second Free Cluely that Spotlight and Launchpad list beside
// the installed one.
//
//   npm run install-app                 (with Free Cluely quit)
//   npm run install-app -- --to <dir>   (somewhere other than /Applications)
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const built = path.join(root, "release", "mac-arm64", "Free Cluely.app")
const at = process.argv.indexOf("--to")
const folder = at >= 0 && process.argv[at + 1] ? path.resolve(process.argv[at + 1]) : "/Applications"
const installed = path.join(folder, "Free Cluely.app")
const lsregister =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

if (!fs.existsSync(built)) {
  console.error("There is no built app. Run `npm run dist` first.")
  process.exit(1)
}
// Replacing an app while it runs leaves it half old, half new.
if (spawnSync("/usr/bin/pgrep", ["-f", `${installed}/Contents/MacOS/Free Cluely`]).status === 0) {
  console.error("Free Cluely is open. Quit it (Ctrl+Option+Q), then run this again.")
  process.exit(1)
}

fs.rmSync(installed, { recursive: true, force: true })
execFileSync("/usr/bin/ditto", [built, installed])
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", installed])

// Tell macOS the built copy has gone, then take it away.
spawnSync(lsregister, ["-u", built])
fs.rmSync(path.join(root, "release"), { recursive: true, force: true })

console.log(`Installed ${installed}.`)
console.log("Signed with the same certificate as before, macOS keeps its permissions; signed ad hoc, it asks again (see README).")
