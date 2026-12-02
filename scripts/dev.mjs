// Runs the app in development: `npm start`.
//
// 1. Builds the native helper if it is missing or out of date.
// 2. Compiles the main process (electron/*.ts -> dist-electron/).
// 3. Starts the Vite server for the page on one port, and fails loudly if
//    that port is taken instead of quietly moving to another.
// 4. Starts Electron, pointed at that server.
//
// Change the port with: FREE_CLUELY_PORT=5190 npm start

import { execFileSync, spawn } from "node:child_process"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"

const require = createRequire(import.meta.url)
const port = Number(process.env.FREE_CLUELY_PORT || 5180)
const here = path.dirname(fileURLToPath(import.meta.url))

execFileSync(process.execPath, [path.join(here, "build-native.mjs")], { stdio: "inherit" })
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "electron/tsconfig.json"], {
  stdio: "inherit"
})

const server = await createServer({ server: { port, strictPort: true, host: "127.0.0.1" } })
try {
  await server.listen()
} catch (error) {
  console.error(`\nPort ${port} is in use. Close what is using it, or run: FREE_CLUELY_PORT=${port + 1} npm start\n`)
  process.exit(1)
}
const url = `http://127.0.0.1:${port}`
console.log(`Page server: ${url}`)

// The `electron` package exports the path of the Electron program.
const electron = spawn(require("electron"), ["."], {
  stdio: "inherit",
  env: { ...process.env, FREE_CLUELY_DEV_URL: url }
})

const stop = async () => {
  await server.close()
  process.exit(0)
}
electron.on("exit", stop)
process.on("SIGINT", () => electron.kill())
process.on("SIGTERM", () => electron.kill())
