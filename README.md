# Free Cluely (local fork)

A small desktop overlay for practising interview questions on a Mac. You screenshot or type a question and a model running on your own computer answers it. Nothing is sent to a cloud service.

This is a personal fork of [Prat011/free-cluely](https://github.com/Prat011/free-cluely), cut down and changed. See [AUDIT.md](AUDIT.md) for what was wrong with the original and [Changes from upstream](#changes-from-upstream) for what is different.

## What it does

- **Chat.** Type a question; the reply streams in and is shown as formatted text. The conversation is remembered until you reset it.
- **Screenshot a question.** Press Ctrl+Option+S. The app captures the main screen, sends the image to the local model and shows the answer.
- **Choose the model.** The Models button lists whatever is installed in Ollama.

## What it does not do

- No cloud models and no API keys. The only network address the app talks to is Ollama on `127.0.0.1:11434`, and that address is fixed in the code.
- No audio, recording or transcription.
- No telemetry, analytics or update checks.
- It does not answer from your own notes yet. That is the next phase.

## Visibility

The window keeps upstream's behaviour here, unchanged:

- It is excluded from screen sharing, screenshots and screen recordings (`setContentProtection`).
- It is hidden from Mission Control and has no Dock icon.

Its only visible handle is the **FC** item in the menu bar, which can show the window and quit the app.

## Requirements

- macOS on Apple Silicon (built and tested on an M1 with 8 GB of memory)
- [Node.js](https://nodejs.org) 22.12 or newer
- [Ollama](https://ollama.com) with at least one vision-capable model

## Setup

```bash
brew install ollama
brew services start ollama
ollama pull gemma3:4b
```

```bash
npm install --ignore-scripts
node node_modules/electron/install.js
```

`--ignore-scripts` stops packages running their own code during install. The second command is Electron's own downloader, which fetches the Electron program and checks it against checksums shipped in the package.

## Running

```bash
npm start
```

This compiles the main process, starts the page server on port 5180 and opens the app. If the port is taken it stops and says so; choose another with `FREE_CLUELY_PORT=5190 npm start`.

The first screenshot makes macOS ask for Screen Recording permission. Allow it under System Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen the app. In development the permission belongs to the program you started `npm start` from (for example Terminal).

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+Option+Space | Show or hide the window |
| Ctrl+Option+S | Screenshot the screen and answer the question in it |
| Ctrl+Option+R | Reset the chat (also stops a reply in progress) |
| Ctrl+Option+Q | Quit |

Drag the bar to move the window.

## Privacy

- Screenshots are written to a temporary file, read into memory and deleted at once. The temporary folder is also emptied when the app starts and when it quits.
- The chat lives in memory and is gone when you reset it or quit.
- The one file the app keeps is `settings.json` in its data folder, holding the name of the chosen model.
- The page shown in the window has no access to Node.js or the file system, runs in Chromium's sandbox, cannot navigate anywhere, and in a built app is restricted by a content security policy to its own files.

## Building an app bundle

```bash
npm run dist
```

The app is written to `release/mac-arm64/Free Cluely.app`.

## Project layout

| Path | What it is |
|---|---|
| `electron/main.ts` | Starts the app; shortcuts, menu-bar item, the list of things the page may ask for |
| `electron/WindowHelper.ts` | Creates and positions the window |
| `electron/OllamaClient.ts` | Talks to Ollama; holds the conversation |
| `electron/ScreenshotHelper.ts` | Captures the screen with macOS `screencapture` |
| `electron/preload.ts` | The bridge between the page and the main process |
| `electron/config.ts` | Ollama address, default model, system prompt, shortcuts |
| `src/App.tsx` | The page: bar, model picker, chat |
| `scripts/dev.mjs` | What `npm start` runs |

## Changes from upstream

This fork is modified from Prat011/free-cluely at commit `712ddb3`.

- Removed Google Gemini and every cloud call; Ollama on localhost is the only provider.
- Screenshots now work on macOS and are read by the local model (upstream crashed in Ollama mode and wrote to a path that did not exist).
- Removed the audio recording feature, which sent clips to Gemini.
- Removed the unused Solutions and Debug screens, a starter app and a worker template.
- Dependencies cut from 47 to 13; Electron upgraded from 33 to 45.
- The page no longer has Node.js access; the bridge exposes named functions only.
- Keyboard shortcuts changed so they no longer take Cmd+H, Cmd+R, Cmd+B, Cmd+Enter and Cmd+arrow keys away from other apps.
- Google Fonts and a Google site-verification tag removed.

## Licence

Apache License 2.0. See [LICENSE](LICENSE). Upstream's README and `package.json` said ISC, but the licence file it ships is Apache-2.0, and that is what applies.
