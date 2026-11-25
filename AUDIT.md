# Audit of Prat011/free-cluely

Audited 25 Nov 2026 at upstream commit `712ddb3` (7 Apr 2026), branch `audit`. No code was installed, built or run; no code was changed.

## Verdict

**Build on this fork, but as a strip-down.** In its current state the app cannot do what the brief needs on a Mac: screenshots fail, Ollama cannot read images, the default sends data to Google, and the window hides itself from screen capture. All of that is fixable in about a dozen small commits, and the overlay window and chat screen are worth keeping. Roughly half the code is dead and should be deleted.

## How it was checked

| Method | Covered |
|---|---|
| Read in full | Every file in `electron/` (8 files, about 1,800 lines), `src/App.tsx`, `src/_pages/Queue.tsx`, `QueueCommands.tsx`, `ModelSelector.tsx`, all config files, `README.md` claims, `doc.md` |
| Searched, not read line by line | `src/_pages/Solutions.tsx`, `src/_pages/Debug.tsx`, `SolutionCommands.tsx` (for network, storage, IPC and risky calls) |
| `npm audit --package-lock-only` | The 826 packages in `package-lock.json` |
| GitHub | Titles of all 32 open issues and 14 open pull requests; bodies of 10 issues; full diffs of pull requests 44, 57, 61 and 63; file lists of 51 and 65 |
| Not checked | Anything that needs the app running: the close button, real answer times, packaging. The other 8 pull requests were judged from title and size only. |

## How the app works

It is an Electron app, which means two programs working together.

- **Main process** (`electron/`): a Node.js program with full access to the computer. It creates the window, registers the keyboard shortcuts, takes screenshots and talks to the AI model.
- **Renderer** (`src/`): a web page built with React, shown inside the window. It draws the bar, the chat and the settings panel.
- **Preload bridge** (`electron/preload.ts`): the list of things the web page may ask the main process to do.

The path a screenshot takes:

1. You press Cmd+H. `shortcuts.ts:18` catches it system-wide.
2. `ScreenshotHelper.ts:82-91` hides the window, waits 100 ms, and asks the `screenshot-desktop` library to save the screen to `~/Library/Application Support/interview-coder/screenshots/<random>.png`.
3. The main process sends the file path and a copy of the image to the web page (`shortcuts.ts:25`).
4. The web page immediately sends the path back, asking for analysis (`Queue.tsx:179`).
5. `LLMHelper.ts:236-254` reads the file, encodes it and sends it to **Google Gemini** with the prompt "Describe the content of this image".
6. The reply appears as a chat message.

Typed chat messages take a shorter path: `Queue.tsx:95` to `LLMHelper.ts:256`, which goes to Ollama if Ollama mode is on, otherwise to Gemini. Each message is sent alone, with no earlier messages and no system prompt.

## What the repo says against what it does

| Claim | Reality | Evidence |
|---|---|---|
| Licence is ISC (README, `package.json`) | **Apache-2.0 applies.** The `LICENSE` file is the full Apache-2.0 text, and that file is the legal grant. The ISC mentions are leftovers. | `LICENSE:1-3`, `package.json:107`, `README.md:261` |
| "Real-time transcription" | **Does not exist.** The Record button captures a clip, and when you press Stop the whole clip goes to Gemini with the prompt "Describe this audio clip". No transcription, not live, and it crashes in Ollama mode. | `QueueCommands.tsx:42-76`, `LLMHelper.ts:217-234` |
| "Screenshots auto-deleted after processing" | **False.** A screenshot is deleted only when a sixth one pushes it out, when you press Cmd+R, or when you delete it by hand. Nothing is deleted on quit, and files from earlier sessions are never cleaned up. | `ScreenshotHelper.ts:54-75`, `:94-102` |
| "No data tracking or storage" | **Partly true.** There is no analytics or telemetry code. But every launch calls Google Fonts, and by default every screenshot and recording goes to Google. | `index.html:8-11`, `ProcessingHelper.ts:31-36` |
| Ollama gives "100% private processing" | **Only for typed chat.** Every image and audio function calls the Gemini object, which is empty in Ollama mode, so screenshots crash. | `LLMHelper.ts:135, 158, 185, 207, 226, 246`; issues 41 and 43 |
| Windows and Linux "fixed" | **Contradicted** by open issues 1, 8, 14, 16, 21, 35, 42 and 66. Does not affect a Mac. | Issue tracker |
| Two lockfiles | **`package-lock.json` is authoritative.** It matches `package.json` exactly, was updated 10 Sep 2025, and the README uses npm. `pnpm-lock.yaml` dates from the first commit (4 May 2025) and resolves slightly different versions (Vite 5.4.19 against 5.4.20). Delete the pnpm one. | Both lockfiles |

What Apache-2.0 requires of this fork: keep the `LICENSE` file, keep any existing copyright notices, and say in changed files (or in the README) that they were changed. There is no `NOTICE` file to carry. The licence's own copyright line was never filled in (`LICENSE:189`).

## Findings

### High

| # | Finding | Evidence | Proposed fix |
|---|---|---|---|
| H1 | **Stealth is switched on.** The window is excluded from screen sharing and recordings, hidden from Mission Control, from the Dock and from the app switcher. The brief rules this out. | `WindowHelper.ts:102` (`setContentProtection(true)`), `:108`, `:119`; `main.ts:299` | Delete all four lines. Give the app a normal Dock icon and a visible tray icon. |
| H2 | **Screenshots fail on macOS.** The screenshot library strips every space from the file path, so "Application Support" becomes "ApplicationSupport", a folder that does not exist. | `ScreenshotHelper.ts:23, 91`; `screenshot-desktop` v1.15.2 `lib/darwin/index.js` ("Only allow safe characters in filename"); issue 53 | Drop the library. Call macOS's own `screencapture` command directly and save to a folder with no spaces. |
| H3 | **Ollama cannot read screenshots.** Only typed chat is routed to Ollama; all six image and audio functions crash with "Cannot read properties of null". | `LLMHelper.ts:135, 158, 185, 207, 226, 246` | Send images to Ollama in the `images` field of its API, as pull request 63 does. |
| H4 | **Cloud by default.** Without a Gemini key the app refuses to start, and with one it sends every screenshot and recording to Google. | `ProcessingHelper.ts:23-37`, `LLMHelper.ts:27-28` | Remove the Gemini code and both Google packages. Ollama becomes the only provider. |
| H5 | **A packaged build cannot work.** Four separate causes: the build script never compiles the main process; there is no Vite config, so the built page looks for its files at the wrong path; the `assets/` folder with the icons and the macOS entitlements file is missing; and `dotenv` is used but not declared, so it would be left out of the package. | `package.json:7`, `:44-45`; no `vite.config.ts` in any commit; `ProcessingHelper.ts:5`; issues 35 and 42 | Fix the build script, add a Vite config with a relative base path, add an icon, drop the entitlements line, and stop using `dotenv`. |
| H6 | **58 known vulnerabilities, and Electron is out of support.** 3 critical, 39 high, 13 moderate, 3 low. Electron is locked at 33.4.11; the current release is 45.5.0. Most of the rest are build tools or packages the app never uses. | `npm audit` on `package-lock.json` | Remove the unused packages (M6), upgrade Electron, Vite and electron-builder, then re-run the audit. |

### Medium

| # | Finding | Evidence | Proposed fix |
|---|---|---|---|
| M1 | **The web page has more power than it needs.** Node access is on, there is no sandbox, no content security policy, and no block on the window navigating elsewhere. The bridge also exposes a catch-all `invoke` that can call any main-process function. | `WindowHelper.ts:81-85`, `preload.ts:190`, `index.html` | `nodeIntegration: false`, `sandbox: true`, add a policy that allows only local content, block navigation, remove the catch-all. |
| M2 | **File functions accept any path.** The delete function will delete any file on the Mac it is given; the analyse functions will read any file. Today only the app's own page can call them, which is why this is medium. | `ipcHandlers.ts:16-18, 85, 96`; `ScreenshotHelper.ts:141-145` | Accept only paths inside the app's own screenshot folder. |
| M3 | **Google Fonts is fetched on every launch**, and the page carries a Google site-verification tag. | `index.html:6-11` | Delete both. Use the system font. |
| M4 | **Screenshots pile up on disk** (see the claims table). | `ScreenshotHelper.ts:54-75` | Delete each screenshot after its answer arrives, and empty the folder on start and on quit. |
| M5 | **The Ollama address can be changed to any server** from the settings panel, which would send prompts off the machine. | `ipcHandlers.ts:167-170`, `ModelSelector.tsx:189-195` | Fix the address to `127.0.0.1:11434` and remove the field. |
| M6 | **Install scripts and unused packages.** `npm install` runs a `postinstall` script and install scripts for `sharp` and `tesseract.js`. Neither package is used anywhere, nor are `axios`, `form-data`, `@google/genai` or `react-code-blocks`. The README's Sharp build errors come from a package the app does not need. | `package.json:9`; `package-lock.json` (`hasInstallScript`); no imports in `src/` or `electron/` | Remove the six packages, the `postinstall` line and `.npmrc`. Install with scripts off, then allow only Electron's and esbuild's. |
| M7 | **Shortcuts are taken from every other app.** While it runs, Cmd+H (hide), Cmd+R (reload), Cmd+B (bold), Cmd+Enter and Cmd+arrow keys (move the cursor to line start or end) stop working everywhere else on the Mac. | `shortcuts.ts:13-97` | Use combinations nothing else uses, for example Ctrl+Option+letter, and drop the arrow-key ones. |
| M8 | **Port 5180 is hard-coded in two places.** If another program holds it, Vite quietly moves to a different port while Electron still loads whatever is on 5180. | `package.json:13`, `WindowHelper.ts:9` | Read the port from one setting and make Vite fail loudly if it is taken. |
| M9 | **Chat has no memory and no instructions.** Each message goes to the model alone. Phase 3 and 4 cannot work without a conversation and a system prompt. | `LLMHelper.ts:256-262`, `Queue.tsx:95` | Move to Ollama's chat API with a message history. |

### Low

| # | Finding | Evidence | Proposed fix |
|---|---|---|---|
| L1 | Half the code is dead. The Solutions and Debug screens wait for a "solution ready" message the main process never sends; `renderer/` is an unused starter app; `worker-script/` is an empty template. | No sender for `SOLUTION_SUCCESS` in `electron/`; `renderer/`; `worker-script/` | Delete them. |
| L2 | The window-move shortcuts do nothing: the step size is 0 and never set. | `WindowHelper.ts:22` | Remove (the window can be dragged). |
| L3 | Screenshots are saved as JPEG data in files named `.png` and labelled PNG to the model. | `ScreenshotHelper.ts:91`; library default format | Fixed by H2. |
| L4 | Three different names (`interview-coder`, "Meeting Notes Coder", "Free Cluely") and a publish target pointing at a stranger's repo, `ibttf/interview-coder-frontend`. No auto-update code exists, so it is inert. | `package.json:2, 20, 99-105` | One name; delete the publish block. |
| L5 | Full model replies are printed to the terminal. | `LLMHelper.ts:163, 189` | Remove. |
| L6 | Model replies show raw Markdown symbols. | `Queue.tsx:279`; issue 47 | Render Markdown in the chat. |
| L7 | Licence stated three ways (see the claims table). | `LICENSE`, `package.json:107`, `README.md:261` | Say Apache-2.0 everywhere. |
| L8 | The README describes features that do not exist. | Claims table | Rewrite it in Phase 2. |

### Not confirmed

- **Close button.** The README says to quit with Cmd+Q or Activity Monitor. Reading the code, the red button calls `quitApp`, which calls `app.quit()` (`QueueCommands.tsx:239-245`, `ipcHandlers.ts:116`), and nothing looks broken. No issue reports it. Its tooltip says "Sign Out", which may be the whole confusion. To be tested when the app first runs.
- **Hard-coded keys or tokens.** None found. The only fixed addresses are `localhost:11434`, `localhost:5180` and Google Fonts.
- **Chat history on disk.** None is written. Chat lives in memory and is lost on quit.

## Network calls

| Destination | When | Where | Keep? |
|---|---|---|---|
| `localhost:11434` (Ollama) | Chat, model list, a "Hello" test at start | `LLMHelper.ts:55, 85, 285` | Yes |
| `localhost:5180` (Vite) | Development only | `WindowHelper.ts:9` | Yes |
| Google Gemini API | Every screenshot and recording; chat when not in Ollama mode | `LLMHelper.ts:27-28` through the Google package | Remove |
| `fonts.googleapis.com` | Every launch | `index.html:8-11` | Remove |
| `github.com/lovell/sharp-libvips` | During `npm install` | `.npmrc` | Remove |

## Issues and pull requests

Upstream has 1,716 stars and 473 forks, but only 2 pull requests were ever merged and 4 issues closed. The last commit that touched code was 18 Nov 2025 (a label change); the five since are README edits. **Upstream is effectively unmaintained.** No fork is more active: the most starred, `nanohit/prplx-overlay` (52 stars), was last pushed on 5 Dec 2025, and the forks pushed in 2026 have no stars.

**32 open issues**

| Group | Issues |
|---|---|
| Bugs that affect a Mac with Ollama (8) | 41, 43 (H3); 53 (H2); 10 (macOS screen-recording permission in development); 47 (L6); 6 (audio flow); 35, 42 (H5) |
| Bugs that do not (7) | 1, 8, 14, 16, 21, 66 (Windows and Linux); 26 (old Node version) |
| Requests for stealth, out of scope (5) | 30, 36, 52, 55, 67 |
| Feature requests (7) | 7, 24, 25, 50, 56, 62, 68 |
| Noise or support questions (5) | 2, 3, 11, 28, 33 |

**14 open pull requests**

| PR | Verdict | Reason |
|---|---|---|
| 63 | **Take.** | 130 lines, 3 files. Sends images to Ollama, moves screenshots out of the path with a space, compiles the main process in the build script, and reports a missing screen-recording permission. Fixes H3 and parts of H2 and H5. |
| 61 | Borrow the idea | Renders Markdown without a new package, escaping HTML first. It bundles PR 57's Gemini rename, so re-implement it, do not merge it. |
| 51 | Borrow the idea | Replaces the screenshot library with Electron's own screen capture. Overlaps PR 63. |
| 44 | Skip | Broken: it appends to a list that was never created, so it crashes on the first image. |
| 57 | Skip | Renames the Gemini model; Gemini is being removed. |
| 65 | Skip | 7,800 lines. Commits someone's CV as a PDF, a debug dump, a compiled Python file and speech-model binaries. |
| 34, 39, 40, 48, 59, 60, 64, 69 | Skip (title and size only) | Six are rewrites or new features of 1,300 to 21,000 changed lines; 34 adds a planning template and 40 rewrites the prompt. None was reviewed upstream. |

## Recommendation

Build on the fork, for three reasons.

1. **The fixes are small and known.** Every high and medium finding has a located cause, and most fixes delete code. A fresh project would need the same window, shortcut and screenshot code written again.
2. **The part worth keeping works by design.** The overlay window, the bridge and the chat screen are about 900 lines and sound in structure.
3. **Nothing is lost by diverging.** Upstream is not maintained, so there are no future updates to stay compatible with.

Everything Phases 3 to 5 need (retrieval, practice mode, speech) is new code either way.

**Stay on Electron.** A lighter framework such as Tauri would mean rewriting the main process in Rust to save about 200 MB of memory, on a machine where the models will use several gigabytes.

One thing to know: the fork is public and cannot be made private, because GitHub does not allow private forks of public repos. It sits on the `harpleen` profile under the name `free-cluely`, with upstream's description about an "invisible" assistant for interviews. Renaming it and rewriting the description takes one command.

## Proposed fix list for Phase 2, in order

1. Remove stealth: content protection, Mission Control hiding, taskbar skipping, Dock hiding (H1).
2. Delete dead code: `renderer/`, `worker-script/`, the Solutions and Debug screens, `pnpm-lock.yaml`, `.npmrc` (L1).
3. Remove unused packages and the `postinstall` script; remove Gemini and both Google packages (H4, M6).
4. Upgrade Electron, Vite and electron-builder; regenerate `package-lock.json`; re-run `npm audit` (H6).
5. First install, with scripts disabled, then allow Electron's and esbuild's only.
6. Lock down the window: no Node access, sandbox on, content security policy, no navigation, no catch-all bridge function, path checks on file functions (M1, M2).
7. Remove Google Fonts and the verification tag (M3).
8. Replace the screenshot library with macOS `screencapture`; delete screenshots after use and on start and quit (H2, M4, L3).
9. Rewrite the model code for Ollama only: chat API with history and a system prompt, images for a vision model, address fixed to localhost (H3, M5, M9).
10. Change the shortcuts to ones no other app uses (M7, L2).
11. One port setting, failing loudly if taken; test the close button and rename it "Quit" (M8).
12. Fix packaging: build script, Vite config, icon, one app name, no publish block (H5, L4).
13. Render Markdown in chat; stop logging replies (L5, L6).
14. Rewrite the README with the correct licence and real features (L7, L8).

Done when: with Wi-Fi off, a screenshot of a question returns an answer.
