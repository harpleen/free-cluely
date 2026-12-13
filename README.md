# Free Cluely (local fork)

A small desktop overlay for interview questions on a Mac. It hears the questions asked on a call, or you screenshot or type one, and a model running on your own computer answers from your own notes. As it comes, nothing is sent to a cloud service and it costs nothing to run. You can choose [Gemini](#gemini-optional-and-paid) instead, which is paid and sends each question over the internet.

This is a personal fork of [Prat011/free-cluely](https://github.com/Prat011/free-cluely), cut down and changed. See [AUDIT.md](AUDIT.md) for what was wrong with the original and [Changes from upstream](#changes-from-upstream) for what is different.

## What it does

- **Listen to a call.** Press Listen (Ctrl+Option+L). The app hears the sound the Mac is playing, which on a video call is the other person, turns it into text on the Mac, and answers each question as it is asked. See [Listening](#listening).
- **Screenshot a question.** Press Ctrl+Option+S. macOS reads the text on the main display and the model answers from the text. For a chart or a diagram, Ctrl+Option+Shift+S shows the model the picture as well.
- **Pick the model for a question.** A row under the bar has a button for each Gemini model, with its keys shown: Fast (Gemini 3.5 Flash-Lite, Ctrl+Option+1), Hydrogen (Gemini 4 Hydrogen, Ctrl+Option+2) and Neon (Gemini 4 Neon, Ctrl+Option+3). Press one and that model answers this one question, whatever kind of question it is; the next question goes back to the app's own choice. It answers, in this order: what you have typed and not sent; what was just heard and not yet answered (or is being answered, which is stopped and asked again); the question being answered now; or the last question answered, asked again, with the new answer taking the earlier one's place. Fast starts in about 2 seconds; Hydrogen is stronger on puzzles and probability and starts in about 4 seconds, sometimes 10; Neon is the strongest and slowest, often 10 to 20 seconds. If the model picked does not begin in time on a new question, the everyday model answers instead and a notice says so. The buttons need a Gemini model chosen under Models.
- **Think harder.** When an answer looks wrong or a question is hard, press Ctrl+Option+T, which is the Neon button on a question already answered. The last question goes again, with the chat before it, to a stronger Gemini model, which is slower to start (15 to 30 seconds) and about 5 cents a question. Its answer takes the earlier one's place in the chat that follow-ups build on. It needs a Gemini key; the model on this Mac does not stand in for it.
- **Chat.** Type a question; the reply streams in. The last few exchanges are remembered (up to six, then cut back to two) so that a follow-up makes sense; Reset clears them.
- **Check a sum.** Under a worked sum or puzzle the app can add the figure printed by a short program it has run. See [Checking sums](#checking-sums).
- **Answer from your own notes.** Questions about you ("tell me about yourself", "what did you study") are answered from files in your Obsidian vault, and each answer lists the notes it used. See [Your notes](#your-notes).
- **Practise an interview.** The Practice button runs a mock interview for a role you describe and critiques each answer against your notes. See [Practice mode](#practice-mode).
- **Choose the model.** The Models button lists whatever is installed in Ollama, and Google's Gemini once you have saved a key of your own.

## What it does not do

- No cloud model unless you choose one. The app talks to Ollama on `127.0.0.1:11434` and, only while a Gemini model is chosen, to Google at `generativelanguage.googleapis.com`; both addresses are fixed in the code. Ollama can also offer models that run on its own cloud service through its local address; the app leaves them out of the Models list, and `OLLAMA_NO_CLOUD=1` (see [Setup](#setup)) switches them off in Ollama itself.
- No microphone. Listening takes the Mac's own sound output, so your voice is never heard.
- Nothing heard is written to disk: no sound and no transcript. While listening, the last 120 words heard are held in memory (the strip shows the last 40) and dropped when listening stops; a question passed to the model stays in the chat until you reset it or quit.
- No telemetry, analytics or update checks.
- It never writes to the vault.

Apart from Gemini, while it is chosen, one command can use the network, and only when you run it yourself: `fc-helper install-speech` downloads Apple's speech model from Apple if the Mac does not have it (see [Listening](#listening)).

## How fast it is

Measured on a Mac mini M4 Pro with 24 GB, `gemma4:12b`, a CV and a story bank pinned (5,600 tokens with the rules), on 1 December 2026:

| Step | Time |
|---|---|
| Start-up: load the model and have it read the pinned notes, once | 25 s |
| A typed question: first word of the answer | 0.28 s (worst of 25: 0.78 s) |
| A follow-up question | 0.3 to 0.5 s |
| A question spoken through the Mac's speakers: from the last word to the question being passed to the model | 0.66 to 0.74 s |
| The same, to the first word of the answer | 1.0 to 1.4 s |
| A whole answer | 1.5 s typical, 4.3 s for 120 words |
| A screenshot: reading the text | 0.3 s typical, 1.3 s for a dense 5K screen |

Four things account for it, and each is easy to undo by accident:

1. **Every request begins with the same text.** The rules, the pinned notes and a fixed opening exchange come first, word for word, in every request. The model reads them once at start-up, and a question costs only its own words. Before this, each question re-read about a thousand tokens, and with `bonsai-2:9b` the first word took 3 seconds. See `OPENING` in `electron/config.ts`.
2. **The model reads its own answer back while you are speaking.** Ollama remembers the model's place at the end of what it was sent, not at the end of what it wrote. Without help, each follow-up waits while the model reads its last answer again (0.7 s for a 170-token answer). So every answer is followed by a fixed linking exchange, and as soon as an answer is finished the conversation is sent again up to that point, in the background. See `LINK` in `electron/config.ts`.
3. **The model is kept in memory.** Ollama lets a model go after a while without requests, and the next question would then wait 25 seconds. While the app is open it renews the model every five minutes, and when it quits it lets the model go at once.
4. **Screenshots are read by macOS, not by the model.** Reading a picture took `bonsai-2:9b` 8.7 seconds; macOS's text recogniser takes a third of a second.

`npm run bench` times the app's own requests against any installed models; see [Tests](#tests-and-timing).

## Listening

Press **Listen** on the bar, or Ctrl+Option+L. A strip under the bar shows the last words heard.

- **What it hears.** Everything the Mac plays through its speakers or headphones: the other people on a call, but also a video or a notification sound. It does not hear you. The call has to be running on this Mac.
- **Auto.** With Auto ticked, a question is answered as soon as it has been asked. Unticked, nothing is answered until you press **Answer now** (Ctrl+Option+A), which answers whatever was last said, question or not.
- **Your own question comes first.** A typed question or a screenshot stops an answer to something heard and takes its place. A question heard while your own is being answered waits its turn, for up to half a minute.
- **A follow-up before the answer is done.** The answer is stopped, and the two questions are asked as one, since "And what did you learn from it?" means nothing alone.
- **Language.** British English (`en-GB`), which also copes with other English accents. The app always uses it; `--locale` is for running the helper by hand.

How it works, briefly. A small native helper (`native/helper`, Swift) taps the Mac's sound output with Core Audio and feeds it to the speech recogniser built into macOS 26 (`SpeechAnalyzer`), which runs on the Mac. When the speaker has been silent for 0.6 s, the helper hands the recogniser two more seconds of silence in one go, so that it settles its text at once instead of one to two seconds later. The app then looks at what the speaker ended on (`electron/questions.ts`): a sentence with a question mark, a request such as "Tell me about...", or a question the recogniser left without its question mark. Greetings and housekeeping ("Can you hear me?") are ignored. A question that stops on "Tell me about a time" is held for a second and a half, in case the speaker is only drawing breath.

**Permission.** The first time you press Listen, macOS asks whether Free Cluely may record this computer's audio. Click Allow, and listening starts by itself within a few seconds. It can be changed later under System Settings > Privacy & Security > Screen & System Audio Recording, in the list headed "System Audio Recording Only". If the strip says macOS has not allowed it, switch it on there and press Listen again.

Answer that question when it appears; do not leave it sitting on screen. Found the hard way on macOS 26.6: while it waits unanswered, a second request from the app leaves the Mac's audio service unable to serve any program, and sound comes back only when the question is answered. For the same reason the app never asks a second time by itself, and if you switch Listen off and on again before it has begun to hear, it says so before it asks.

Once the permission is given, the app can be started already listening: `open -a "Free Cluely" --args --listen`.

**The speech model.** macOS keeps one copy of Apple's speech model for the whole Mac, and English is normally already there. If it is not, the strip says so and gives the command to fetch it (about 140 MB, from Apple, once):

```bash
"/Applications/Free Cluely.app/Contents/Resources/fc-helper" install-speech
```

**What can go wrong.**

- If the people on the call sound far away or talk over one another, words will be wrong. The strip shows what was heard, so you can see it before you trust the answer.
- A statement is sometimes taken for a question, and a question without its question mark is sometimes missed. Answer now covers the second case.
- Steady background noise louder than quiet speech hides the pauses. The app then falls back on waiting for the words to stop changing, which is two seconds slower.

## Your notes

The Notes button opens a panel where you choose what the answers may draw on.

- **Notes folder.** The Obsidian vault the app reads. Change picks another one; the app restarts, and the choices below start again.
- **Vault folders.** Tick a folder to include the files directly inside it (not its subfolders). Markdown (.md), plain text (.txt) and Word (.docx) files of up to 2 MB are read. Older Word files (.doc) and PDFs are not, and nor are files named CLAUDE.md, SKILL.md or MEMORY.md, which hold instructions for an AI. A file over 2 MB is listed as such, and can be unticked.
- **Files.** Untick a file to leave it out. Logs and trackers are worth leaving out: they crowd the search without saying anything about you.
- **Pin.** A pinned file, such as a CV, is sent to the model in full with every question, and is read once, at start-up. Other files are searched, and the three closest passages are sent with a question about you, which adds about a second to that answer. Pinned files may take 28,000 characters between them on a Mac with 16 GB or more, and 8,000 on a smaller one; a file that does not fit is marked "Too long" and searched instead. A field that records nothing yet, such as `**Reflection:** To be written by you.` or `**Reflection:** Suggested, confirm in your own words: ...`, is sent as "Not recorded", so a suggested lesson is never given as yours.
- **Voice.** A file marked Voice describes how you speak: your openers, your connectors, how long your answers run. It is sent with every question as the rules for wording the answer, and is never used for facts. Keep it short, around a dozen rules. A section whose heading says it is an example is not sent: the model gave an example answer's facts as yours. A long style note with raw transcripts makes a small model copy the habits you wanted to lose.
- **Rebuild index.** Throws the index away and builds it again. Otherwise only changed files are re-read, when the app starts or when you change a tick.

**Prepared answers.** A note of questions and answers written as a bold question on its own line (`**Why energy?**`) followed by the answer is split one question per passage. When a question matches a passage's heading, that passage is favoured, and the model is told to give your prepared answer close to its wording rather than write a new one.

How it works: each file is split into passages by heading, and each passage is turned into a list of numbers by a small local model (`nomic-embed-text`). A question is turned into numbers the same way, and the passages whose numbers are closest are the ones sent. The search is made for a question that addresses you ("you", "your"), is written as you ("I", "my"), or is a short question about a person ("Why energy?", "Why this firm?") or asks for a story ("Describe a time when..."). A general-knowledge question ("Why do power prices go negative?", "What is contango?") is answered without it. A coding problem that says "you" is searched as well, which costs a moment and puts a line of notes it did not need under the answer.

The index holds the text of your notes, so do not share it. The installed app keeps it in `~/Library/Application Support/free-cluely/index/`; run from source, the app keeps its own in `.index/` in this folder, which git ignores. Your choices are saved in `~/Library/Application Support/free-cluely/settings.json` either way.

If the notes folder, or a ticked folder in it, has been moved or renamed, the app says so in the chat and goes on answering from the notes as they were last indexed. It looks for the notes folder again every 15 seconds. A ticked folder or a marked file that has gone is listed as "not found" in the Notes panel, so that its tick or mark can be taken off.

## Which model

**Check the answers against your notes.** A model follows "use only the notes" imperfectly, and the model matters more than anything else here. Three were compared on the M4 Pro with the same 25 questions (15 about the user, 5 the notes cannot answer, 5 on markets, sums and code), the same pinned notes and the same rules. Each answer was marked by two independent readers against the notes and an answer key, and the harsher mark stands (1 December 2026):

| Model | Wrong | Minor faults | Sound | First word | Memory |
|---|---|---|---|---|---|
| `gemma4:12b` | 1 | 7 | 17 | 0.28 s | 8 GB, rising to 16 GB |
| `nemotron-3.5-bolt:e4b` | 4 | 2 | 19 | 0.10 s | 9 GB |
| `bonsai-2:9b` | 6 | 8 | 11 | 0.18 s | 3 GB |

- `gemma4:12b` got every market, sums and code question right and admitted every gap in the notes. Its one wrong answer added a closing sentence that claimed an outcome the notes do not record. The rules were then tightened against that and against its smaller habits (padding, bullet points, answering half a question), and the same 25 questions run again: see the note under this list.
- `nemotron-3.5-bolt:e4b` made no mistake about the user but got four of the five knowledge questions wrong.
- `bonsai-2:9b` is the only one of the three that fits an 8 GB Mac. It invented or muddled facts in six answers.

With the tightened rules, on the final build, `gemma4:12b` gave no wrong answer on the same 25 questions: 21 sound and 4 with minor faults (an emphasis the notes do not give, a decision described as the user's where the notes say they appraised and recommended, a weaker pointer than the notes offered, and "expected future price" where a trader says the futures price). The other two models were not run again, so the table shows all three under the earlier rules.

A model's sums deserve a second look before they are read out. With no randomness at all in its choice of words (`temperature` 0), `gemma4:12b` led one sum with a figure ten times too small; at the setting the app uses (0.2) it showed its working and got it right. The rules now make it show the working before the figure.

The default is `gemma4:12b` on a Mac with 24 GB or more and `bonsai-2:9b` on a smaller one; pick another under Models at any time. Twenty-five questions is a small sample, so a low count is not "never". The line under each answer shows which notes to check.

**Memory.** `gemma4:12b` takes 8 GB when it loads. Ollama 0.40 then keeps up to 8 GB of the model's saved places as a conversation goes on, a fixed limit in Ollama that no setting changes, so the total climbs to about 16 GB over the first dozen questions and stays there. On a 24 GB Mac that leaves room for a browser and a call. Quitting the app frees all of it at once.

## Gemini (optional, and paid)

The Models button can also offer Gemini 3.5 Flash-Lite, one of Google's models, which runs on Google's computers and is charged for by use. Choose it and the app asks it instead of the model on this Mac, for answers and in practice mode. The notes are still searched on this Mac, and the program that checks a sum is still written there, so Ollama is still needed.

**Why it is offered.** On 115 typed maths and reasoning questions, the model on this Mac with its sum check and Gemini Flash-Lite got about the same number right in the end (103 and 100). The difference is time: Gemini had 97 right answers on screen within 2 seconds, against 31 for the model on this Mac, whose answers start with working and whose check can take a minute. On the 25 questions about the user's notes (see [Your notes](#your-notes)), marked side by side with an answer of `gemma4:12b`'s on 6 December, none of Gemini's was marked wrong (four had minor faults) against one of `gemma4:12b`'s, and every one of Gemini's came within 2 seconds. Marks vary between runs and markers: the final build's earlier marking above found no wrong answer from `gemma4:12b` either. With a CV and a story bank pinned, a question costs about $0.002.

**What goes to Google.**

- With each question: the app's rules, your voice note, your pinned notes, passages found in your other notes, the recent chat and the question (for a call, the words heard, never the sound). With a screenshot, the text read from it; with Ctrl+Option+Shift+S, or when no text can be read, the picture as well. The screen text, passages and any picture go again with each follow-up until the chat is cut back or reset (a picture also until another takes its place). A question that picks up the last answer also carries the figure its check printed.
- In practice mode: the role, the question, the answer you type, your pinned notes and passages found in your other notes.
- Nothing ahead of a question, and nothing to check a sum: the question goes to the model on this Mac for that.

Each request asks Google not to keep the conversation (`store: false`). Check Google's terms for the Gemini API, which treat free and paid use differently, for how long it keeps what is sent and whether it may use it.

**How much it thinks.** Flash-Lite thinks a little ("low") before sums, puzzles and questions about you, and more ("medium") before estimates and other questions such as definitions. On the 265-question practice test of 7 December this got more right than its least thinking on probability, worked steps, energy definitions and answers about you, and put first words up about 2.8 s after the question (median; 0.7 s with the least thinking).

**When Gemini cannot answer** (no key, no network, a spending limit, an error, an empty reply, or no words of an answer within 12 seconds), the model on this Mac answers instead and a note says why (in practice mode, in the practice panel and the saved session). A request given up after 12 seconds may still be charged. If Gemini stops part-way through an answer in the chat, what it had written stays, with the reason under it, and you ask again; in practice mode the half-written critique is dropped and your answer stays in its box, to send again.

**Setting it up.**

1. In [Google AI Studio](https://aistudio.google.com), create an API key in a Google Cloud project with billing set up, and set a spending limit for the project.
2. Save the key in the Mac's Keychain. Run this in Terminal and paste the key when asked, twice (it does not show as you paste, and it never appears on a command line):

```bash
security add-generic-password -U -a "$USER" -s gemini-trial -w
```

3. Press Models in the app and pick Gemini 3.5 Flash-Lite.

The app never writes the key to a file. As with a key kept in a file, any program run on this Mac under your account could read it (with Apple's `security` tool, which the app uses); if in doubt, delete the key in AI Studio. To remove it from the Mac:

```bash
security delete-generic-password -s gemini-trial
```

The app reads the Keychain again each time the Models panel opens, so a key removed or replaced there is dropped or taken up from then on; quit the app to be certain.

## Checking sums

When a typed or heard question has figures to work with and the answer shows its working, the app asks the model, in a second request, for a short Python program that solves the question on its own. It runs the program and puts what it prints under the answer: **Checked by running code:** `1200`. The line can differ from the answer above it, and it can be wrong too, since the model wrote the program.

- **When there is no line.** Questions it takes to be about you, requests worded like "write a function" or "write a program", questions that say "time complexity", screenshot questions and many follow-ups are never checked (a request for code worded another way, such as "Create a function ..." or "Implement FizzBuzz ...", can still get a line). A question needs two or more figures, or one beside a word such as "root" or "per cent" (some chance and integral questions qualify without any). A program that fails, runs too long or cannot be started adds nothing.
- **Waiting.** The check starts after the answer has finished and can take most of a minute. Asking the next question stops it.
- **What the program may do.** macOS's sandbox (`sandbox-exec`) runs it with no network, no writing and no other programs, for at most 8 seconds and about 1 GB of memory. It can read only Python, what Homebrew has installed (not Python add-on packages) and the system's libraries. It is passed to Python directly and not saved to a file.
- **Which Python.** Homebrew's, else the one in Apple's command line tools. The app finds it and tries it once, so quit and reopen the app after installing or upgrading Python.

## Practice mode

Press **Practice** on the bar (the button then reads **Chat**, which takes you back).

1. **Describe the role.** A few words, or paste the advert. The model writes up to six questions for it, using your pinned notes to choose ones you have something to say about: an opener, why this role, three "tell me about a time" questions and one on what the role needs.
2. **Answer one question at a time.** Type or paste your answer; Cmd+Return sends it. Skip passes a question.
3. **Read the critique.** Each answer is checked against your pinned notes and the three closest passages, and comes back in five parts: Accuracy and Structure with a score out of 5, Gaps (what your notes have that the answer left out), Change first (the one change that would help most), and Length. The notes used are listed under it.
4. **Review it later.** The session is saved after every answer as a Markdown file named by date, time and role: in `~/Library/Application Support/free-cluely/sessions/` by the installed app, and in `sessions/` in this folder (which git ignores) when run from source. Past sessions opens the folder. Nothing is written to the vault.

**How far to trust a critique.** On this Mac it is written by a small model, so treat it as a prompt to check, not a mark. In three test runs on an 8 GB M1 with `bonsai-2:9b` (25 November 2026), using an answer with four planted errors:

- a wrong degree class and an invented team size were caught every time, with the notes' own wording quoted;
- an invented revenue claim was caught twice;
- a wrong length of service ("three years" for a job of a few months) was never called wrong;
- the scores wobbled: the same accurate answer was given 3, 5 and 4 out of 5 for Accuracy, twice being marked down for things it left out.

The Length line is counted by the app, not the model, and is exact.

## Visibility

The window asks macOS to leave it out of screen sharing, screenshots and recordings (`setContentProtection`), is hidden from Mission Control, and has no Dock icon. Its only visible handle is the **FC** item in the menu bar, which can show the window and quit the app.

**Do not rely on that without testing it.** Electron's own documentation says that on macOS an app that captures the screen with ScreenCaptureKit, the current way of doing it, will capture the window in spite of the setting. Which meeting apps that covers changes with their versions, and it has not been tested here. Before a call that matters, with the window open:

1. Record the screen for ten seconds with Cmd+Shift+5 and play it back.
2. Start a meeting with yourself in the app you will be using, share your whole screen, and look at what the other side sees (a second device, or the meeting's own recording).

If the window shows in either, share a single window instead of the whole screen, or keep the overlay on a second display that is not shared.

## Requirements

- A Mac with Apple Silicon. For `gemma4:12b`, 24 GB of memory; for `bonsai-2:9b`, 8 GB.
- macOS 26 for listening (it uses the speech recogniser that arrived in that version). Everything else works on macOS 14.
- [Node.js](https://nodejs.org) 22.12 or newer.
- [Ollama](https://ollama.com) 0.40 or newer.
- Apple's command line tools (`xcode-select --install`), to compile the native helper.

## Setup

```bash
brew install ollama
brew services start ollama
ollama pull gemma4:12b
ollama pull nomic-embed-text
```

On an 8 GB Mac pull `bonsai-2:9b` instead of `gemma4:12b`.

```bash
npm install --ignore-scripts
node node_modules/electron/install.js
```

`--ignore-scripts` stops packages running their own code during install. The second command is Electron's own downloader, which fetches the Electron program and checks it against checksums shipped in the package.

**Settings for Ollama.** Put these in `~/.homebrew/services/ollama.env` and run `brew services restart ollama`. The second matters most:

```bash
OLLAMA_NUM_PARALLEL=1
OLLAMA_NO_CLOUD=1
LLAMA_ARG_CACHE_RAM=1024
```

The first gives the model one conversation at a time, so that what it has read is not split between several. The second switches off Ollama's own cloud models and web search. The third caps the memory that models run by Ollama's older engine (such as `bonsai-2:9b`) keep for prompts they have seen; it has no effect on `gemma4:12b`.

## Running

Build the app once, and after any change to the code:

```bash
npm run dist
```

Then, with Free Cluely quit, install it:

```bash
npm run install-app
```

This copies the app from `release/mac-arm64/` into Applications, in place of the copy there, and removes the build folder: left there, it would show in Spotlight and Launchpad as a second Free Cluely. Open the app from Applications. It appears as **FC** in the menu bar. Keep one copy open at a time (not the installed app and `npm start` together). macOS would hand the same shortcuts to both, so a second copy says so and leaves its shortcuts off; its FC menu still works.

macOS asks for up to three permissions, each the first time it is needed:

- **Files in your Documents folder**, when the app first opens, if your notes folder is in Documents, Desktop or Downloads. Until you click Allow the app says so in the chat and answers from your notes as they were last indexed; on a first run there are none yet, and a question about you gets "Your notes do not cover this". It looks again every 15 seconds, so the notes load by themselves once you have clicked.
- **System Audio Recording**, at the first press of Listen. Listening starts by itself once you have clicked Allow.
- **Screen Recording**, at the first screenshot. After allowing it, quit and reopen the app.

**The permissions last across rebuilds.** The build is signed with the Apple Development certificate in the login keychain (`"identity"` in `package.json` names it by the code at the end of its name), and macOS remembers each permission against the app's ID and that certificate, not against one build. Tested on macOS 26.6.2: a rebuilt and reinstalled app heard and answered a spoken question with no macOS question. Without that certificate, set `"identity"` back to `"-"`: the build is then signed ad hoc, macOS treats each build as a different app, and the permissions have to be given again after every rebuild.

If macOS has old answers it no longer asks about, clear them and it will ask again:

```bash
tccutil reset ScreenCapture local.free-cluely
```

```bash
tccutil reset AudioCapture local.free-cluely
```

```bash
tccutil reset SystemPolicyDocumentsFolder local.free-cluely
```

To run from source instead, with the page reloading as you edit it:

```bash
npm start
```

This compiles the helper and the main process, starts the page server on port 5180 and opens the app. If the port is taken it stops and says so; choose another with `FREE_CLUELY_PORT=5190 npm start`. Run this way, the permissions belong to the program you started it from (for example Terminal), not to Free Cluely.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+Option+Space | Show or hide the window |
| Ctrl+Option+L | Listen to the call: on or off |
| Ctrl+Option+A | Answer what was just said, question or not |
| Ctrl+Option+S | Screenshot the main display, read the text in it, and answer |
| Ctrl+Option+Shift+S | The same, showing the model the picture too (charts, diagrams; several seconds slower) |
| Ctrl+Option+R | Reset the chat (also stops a reply in progress) |
| Ctrl+Option+1 | Fast: ask Gemini 3.5 Flash-Lite this question (typed, just heard, being answered, or the last one again) |
| Ctrl+Option+2 | Hydrogen: the same, of Gemini 4 Hydrogen (about 4 s to start, sometimes 10; about 1.5 cents) |
| Ctrl+Option+3 | Neon: the same, of Gemini 4 Neon (often 10 to 20 s to start; about 3 to 5 cents) |
| Ctrl+Option+T | Think harder: ask the last question again of Gemini 4 Neon (needs a Gemini key; starts in 15 to 30 s, about 5 cents) |
| Ctrl+Option+Q | Quit |

Drag the bar to move the window.

## Privacy

- With Gemini chosen, your questions, text from your notes, the recent chat and text or pictures from the screen go to Google: the full list is under [Gemini](#gemini-optional-and-paid). The points below are about the app's own copies. Resetting the chat or quitting clears those, not what Google has received.
- Sound from the Mac's output goes to the helper process and no further. The words it becomes are held in memory, the last 120 of them, and are dropped when listening stops; questions passed to the model stay in the chat until you reset it or quit.
- Screenshots are written to a temporary file, read and deleted at once. The temporary folder is also emptied when the app starts and when it quits.
- The chat lives in memory and is gone when you reset it or quit.
- The app keeps three things on disk: `settings.json` (the chosen model and your Notes choices), the search index, and your practice sessions. The installed app keeps all three in `~/Library/Application Support/free-cluely/`. Run from source, it keeps the last two, which hold your own text, in `.index/` and `sessions/` in this folder, and git ignores them.
- The page shown in the window has no access to Node.js or the file system, runs in Chromium's sandbox and cannot navigate anywhere. Every request it makes to anything but its own files is refused, pictures and links in an answer are not drawn as pictures or links, and a built app is further restricted by a content security policy.
- `.bench/`, where `npm run bench` keeps questions and answers, holds text from your notes. Git ignores it; keep it that way.

## Tests and timing

```bash
npm test
```

Builds the helper and runs 159 tests: the question rules, the logic that turns heard words into questions, how notes are split into passages, how maths is shown, the check of sums and its sandbox, Gemini (against a stand-in for Google on this Mac: no key is read and nothing is charged), the part of the app that runs the helper, and hearing itself. The last of these speaks questions with macOS's `say`, plays them into the helper's recogniser at the speed of speech, and checks that each question comes out once, word for word, and how soon. It needs no call, no microphone and no permission.

Starting the capture of the Mac's sound can make macOS ask for its permission, so the test that the helper's capture starts, stays up and stops is separate and off by default. It skips the permission check, so it does not show that sound is heard. Run it at the Mac, and if macOS asks, answer it at once:

```bash
FREE_CLUELY_TEST_CAPTURE=1 node --test scripts/test-capture.mjs
```

To time models on your own questions (a JSON list of `{ "id": "...", "text": "..." }`), with the app quit:

```bash
npm run bench -- --questions .bench/questions.json --models gemma4:12b,bonsai-2:9b
```

The helper prints what it is doing to standard error when `FC_HELPER_DEBUG=1` is set.

## Project layout

| Path | What it is |
|---|---|
| `electron/main.ts` | Starts the app; shortcuts, menu-bar item, the list of things the page may ask for, and the rule that the model does one thing at a time |
| `electron/OllamaClient.ts` | Talks to Ollama; holds the conversation; keeps requests in the shape that makes them fast; passes questions to Gemini when it is chosen |
| `electron/Gemini.ts` | Asks Google's Gemini, with the key from the Keychain |
| `electron/gather.ts` | Works out which notes go with a question |
| `electron/NotesIndex.ts` | Reads the chosen vault folders, builds the search index, finds passages for a question |
| `electron/Listener.ts` | Starts and stops the native helper and reads what it prints |
| `electron/Hearing.ts` | Turns the stream of heard words into questions to answer |
| `electron/questions.ts` | The rules for what counts as a question, and which are checked |
| `electron/Calculator.ts` | Runs the model's checking program in macOS's sandbox |
| `electron/plainMaths.ts` | Shows the model's maths markup as plain text |
| `electron/ScreenshotHelper.ts`, `electron/Helper.ts` | Capture the screen and have macOS read its text |
| `electron/Practice.ts` | Practice mode: writes the questions, critiques answers, saves the session |
| `electron/WindowHelper.ts` | Creates and positions the window |
| `electron/preload.ts` | The bridge between the page and the main process |
| `electron/config.ts` | Ollama and Google addresses, the Keychain name of the Gemini key, the default and Gemini models, prompts, shortcuts |
| `native/helper/` | The Swift helper: sound capture, speech to text, text from images |
| `src/App.tsx`, `src/Practice.tsx` | The page: bar, listening strip, panels, chat; the practice screen |
| `scripts/` | `npm start`, the helper's build, the tests and the benchmark |

## Changes from upstream

This fork is modified from Prat011/free-cluely at commit `712ddb3`.

- Removed every cloud call made by default. Ollama on localhost is the default; Gemini can be chosen instead, with your own key.
- Listening is new and local: upstream recorded the microphone and sent clips to Gemini. This hears the Mac's output and turns it into text on the Mac.
- Screenshots now work on macOS; their text is read by macOS (upstream crashed in Ollama mode and wrote to a path that did not exist).
- Answers come from your own notes, with the notes used listed under each answer.
- Removed the unused Solutions and Debug screens, a starter app and a worker template.
- Dependencies cut from 47 to 13; Electron upgraded from 33 to 45.
- The page no longer has Node.js access; the bridge exposes named functions only.
- Keyboard shortcuts changed so they no longer take Cmd+H, Cmd+R, Cmd+B, Cmd+Enter and Cmd+arrow keys away from other apps.
- Google Fonts and a Google site-verification tag removed.

## Licence

Apache License 2.0. See [LICENSE](LICENSE). Upstream's README and `package.json` said ISC, but the licence file it ships is Apache-2.0, and that is what applies.
