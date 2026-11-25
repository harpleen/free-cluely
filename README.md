# Free Cluely (local fork)

A small desktop overlay for practising interview questions on a Mac. You screenshot or type a question and a model running on your own computer answers it. Nothing is sent to a cloud service.

This is a personal fork of [Prat011/free-cluely](https://github.com/Prat011/free-cluely), cut down and changed. See [AUDIT.md](AUDIT.md) for what was wrong with the original and [Changes from upstream](#changes-from-upstream) for what is different.

## What it does

- **Chat.** Type a question; the reply streams in and is shown as formatted text. The conversation is remembered until you reset it.
- **Screenshot a question.** Press Ctrl+Option+S. The app captures the main screen, sends the image to the local model and shows the answer.
- **Choose the model.** The Models button lists whatever is installed in Ollama.
- **Answer from your own notes.** Questions about you ("tell me about yourself", "what did you study") are answered from files in your Obsidian vault, and each answer lists the notes it used. See [Your notes](#your-notes).

- **Practise an interview.** The Practice button runs a mock interview for a role you describe and critiques each answer against your notes. See [Practice mode](#practice-mode).

## What it does not do

- No cloud models and no API keys. The only network address the app talks to is Ollama on `127.0.0.1:11434`, and that address is fixed in the code.
- No audio, recording or transcription.
- No telemetry, analytics or update checks.
- It never writes to the vault.

## Your notes

The Notes button opens a panel where you choose what the answers may draw on.

- **Vault folders.** Tick a folder to include the files directly inside it (not its subfolders). Markdown, plain text and Word files are read; PDFs are not.
- **Files.** Untick a file to leave it out. Logs and trackers are worth leaving out: they crowd the search without saying anything about you.
- **Pin.** A pinned file, such as a CV, is sent to the model in full with every question about you. Other files are searched, and the three closest passages are sent.
- **Voice.** A file marked Voice describes how you speak: your openers, your connectors, how long your answers run. It is sent with every question about you as the rules for wording the answer, and is never used for facts. Keep it short, around a dozen rules and one example. A long style note with raw transcripts makes a small model copy the habits you wanted to lose, and every line adds to the wait.
- **Rebuild index.** Throws the index away and builds it again. Otherwise only changed files are re-read, when the app starts or when you change a tick.

**Prepared answers.** A note of questions and answers written as a bold question on its own line (`**Why energy?**`) followed by the answer is split one question per passage. When a question matches a passage's heading, that passage is favoured, and the model is told to give your prepared answer close to its wording rather than write a new one.

**Start-up.** When the app starts, the model reads the fixed part of the prompt (the rules, the Voice file and the pinned files) once. This takes around 20 seconds and means a question asked after that starts in 5 to 14 seconds instead of up to 40.

How it works: each file is split into passages by heading, and each passage is turned into a list of numbers by a small local model (`nomic-embed-text`). A question is turned into numbers the same way, and the passages whose numbers are closest are the ones sent. A question gets your notes only if it contains "you", "your", "I" or "my"; a coding or general-knowledge question is answered without them.

The index is stored in `.index/` in this folder, which git ignores. It contains the text of your notes, so do not share it. The vault path is set in `electron/config.ts`; your choices are saved in `~/Library/Application Support/free-cluely/settings.json`.

**Check the answers against your notes.** A small model follows "use only the notes" imperfectly, and the model matters. Two were compared on an 8 GB M1 with the same ten questions (25 Nov 2026), each answer checked by hand against the source files:

| Model | Size | Errors against the notes | First word | Finished |
|---|---|---|---|---|
| `bonsai-2:9b` (default) | 3.2 GB | None found. Said "Your notes do not cover this" for both questions the notes could not answer. | 5 to 8 s | 10 to 23 s |
| `gemma3:4b` | 3.4 GB | Said "the last few years" for a four-month job; padded both unanswerable questions into a claim of experience. In earlier runs it also invented a degree class and attached a project to the wrong employer. | 3 to 4 s | 5 to 17 s |

Ten questions is a small sample, so "none found" is not "never". The line under each answer shows which notes to check.

Setup needs one more model:

```bash
ollama pull nomic-embed-text
```

## Practice mode

Press **Practice** on the bar (the button then reads **Chat**, which takes you back).

1. **Describe the role.** A few words, or paste the advert. The model writes up to six questions for it, using your pinned notes to choose ones you have something to say about: an opener, why this role, three "tell me about a time" questions and one on what the role needs. This takes about 20 seconds.
2. **Answer one question at a time.** Type or paste your answer; Cmd+Return sends it. Skip passes a question.
3. **Read the critique.** Each answer is checked against your pinned notes and the three closest passages, and comes back in five parts: Accuracy and Structure with a score out of 5, Gaps (what your notes have that the answer left out), Change first (the one change that would help most), and Length. The notes used are listed under it. The first words arrive in about 12 seconds and the whole critique in about 30.
4. **Review it later.** The session is saved after every answer as a Markdown file in `sessions/` in this folder, named by date, time and role. Past sessions opens that folder. Git ignores it, because it holds your own answers. Nothing is written to the vault.

**How far to trust a critique.** It is written by a small model, so treat it as a prompt to check, not a mark. In three test runs on an 8 GB M1 with `bonsai-2:9b` (25 Nov 2026), using an answer with four planted errors:

- a wrong degree class and an invented team size were caught every time, with the notes' own wording quoted;
- an invented revenue claim was caught twice;
- a wrong length of service ("three years" for a job of a few months) was never called wrong;
- the scores wobbled: the same accurate answer was given 3, 5 and 4 out of 5 for Accuracy, twice being marked down for things it left out.

The Length line is counted by the app, not the model, and is exact.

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
ollama pull bonsai-2:9b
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
| Ctrl+Option+S | Screenshot the screen, read the question in it, and answer it |
| Ctrl+Option+R | Reset the chat (also stops a reply in progress) |
| Ctrl+Option+Q | Quit |

Drag the bar to move the window.

## Privacy

- Screenshots are written to a temporary file, read into memory and deleted at once. The temporary folder is also emptied when the app starts and when it quits.
- The chat lives in memory and is gone when you reset it or quit.
- The app keeps three things on disk: `settings.json` in its data folder (the chosen model and your Notes choices), the search index in `.index/`, and your practice sessions in `sessions/`. The last two hold your own text, stay in this folder and are ignored by git.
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
| `electron/NotesIndex.ts` | Reads the chosen vault folders, builds the search index, finds passages for a question |
| `electron/Practice.ts` | Practice mode: writes the questions, critiques answers, saves the session |
| `electron/preload.ts` | The bridge between the page and the main process |
| `electron/config.ts` | Ollama address, default model, prompts, shortcuts |
| `src/App.tsx` | The page: bar, model picker, notes panel, chat |
| `src/Practice.tsx` | The practice screen |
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
