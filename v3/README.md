# Mass Synced Lyrics 3 (alpha)

A new start, built around how **one song** is processed: add it, open it in **Edit**, see and hear every
version of its lyrics on the timeline, choose one. Finding online, aligning on the GPU and writing come back
on top of this, step by step. Version 2 (`../desktop`, `../src`) stays as it is until 3 does everything it did.

## What works in 3.0.0-alpha.5

**Launch:** `MassSyncedLyrics3.exe` in the project folder (or `v3\run.cmd`, which starts it). It's a small
launcher: the first time after an update it sets the app up on this computer (from `.app3\` beside it, with a
progress window), then it starts straight away. `v3\build.ps1` rebuilds it, after checking it (below).

**Interpret Lyrics from audio** (Edit, orange like the Interpreted timeline, ear icon): separates the vocals, listens to them (speech
recognition on the CPU, or an NVIDIA GPU when it can) and puts the words on the Interpreted timeline as they're
heard, brighter the surer, with a progress bar and each step in Activity. Word timing: snapped to sung sounds, or
Whisper's own times (switch without listening again). **Mix / Vocals** plays the separated vocals. Words below
*Confident from* (Configuration ▸ Extracting lyrics) are dimmed; right-click a heard word to include it or leave
it out.

**Editing (Edited):** drag a bar's start or a word mark in the close-up (the words it meets are pushed along).
In the list below, the bars are drawn at the close-up's scale; a line longer than the list is squeezed to fit and
marked, and a part longer than 10 s is drawn 10 s long. Each word is on its own segment: click to type, Enter or click elsewhere to keep it, Esc to cancel; drag
an edge to change a length; Ctrl+click edges and divides (or drag a box across a bar) to select them and
everything between, then drag to move them together or Ctrl+drag to stretch them. The word (or bar) playing is
highlighted, in the list and on the timelines, and followed. Right-click a bar for **Insert word here** (divides it where
you clicked), **Insert bar after**, Delete word, Delete bar. Undo / Redo (Ctrl+Z, Ctrl+Y), *Revert to Original*. Edits are
saved per song and per version, as a list of operations.

- **Two pages: Find, then Edit** (Edit was *Review & player*).
- **Opening music:** *Open folder…*, *Open files…*, a pasted path, or a file or folder dropped on **Find** starts a
  new song list and opens its first song in Edit as soon as it's read (Configuration ▸ Adding music ▸ *Open new
  music in Edit*). Dropped on **Edit**, files and folders are added to the list you have.
- **Picks up where you left off:** the song list, the song you were editing and the place in it come back on the
  next start, until you open new music on Find (Configuration ▸ Sessions ▸ *On start*).
- **Formats:** MP3, FLAC, M4A (AAC, ALAC), Ogg, Opus, WAV, AIFF, WMA, WavPack, APE, Musepack, and **DSD (DSF, DFF)**.
  Tags and embedded lyrics are read from all of them (DSF and DFF carry ID3 tags). What the player can't decode
  itself (DSD and the others) is decoded once into a playback copy in the cache (`%LOCALAPPDATA%\mass-synced-lyrics-3\cache`):
  DSD is filtered down to PCM at the *Playback copy* rate (44.1 kHz, 24-bit by default). The original file is
  never touched.
- **Lyrics sources (local):** the lyrics in the file (Current), and `.lrc` files in the **same folder**: same name
  (`Song.lrc`, `Song.en.lrc`), and optionally by title (`01 - Title.lrc`, `Artist - Title.lrc`) or plain `.txt`.
  The personal LRC collection from 2.x is gone.
- **Edit:** the whole-song overview and a close-up (8 s, scrolling past the needle), each with its timelines:
  - **Interpreted**: the words interpreted from the song, brighter the surer (top),
  - **Current**: the lyrics in the file,
  - one per **lyric file** beside the song,
  - **Edited**: your copy of the version chosen (click a timeline's name or a version button).
  Word times (enhanced LRC, SYLT) are marked inside each bar. The chosen version's lines follow playback below;
  click a line to jump there. A dashed mark stays where playback last stopped; **Backspace** goes back to it.
  Keys: Space, Ctrl+Space (again from where playback last started), ← / → (5 s, Shift: 1 s), ↑ / ↓ previous / next
  song. The song list groups by Artist · Album or by Folders.
- **Configuration** (a quarter of Find): every setting, grouped by what it's for, with a description. A green
  dot means **connected** (it changes what the app does now); a hollow dot means **not connected yet** (kept, and
  carried over from 2.x, for when that step is built). Search, or show connected ones only. The confidence
  sliders are gone; the thresholds are plain numbers under *Matching*.

## Running from source

Windows: `build.ps1` builds and checks the app in `%TEMP%\msl3-build`, then puts `MassSyncedLyrics3.exe` and
`.app3\` in the project folder. Checks: engine tests (pytest), window tests (node), the built app end to end
(`app\test\e2e.test.js`: open music, edit, play, the DSD copy, restart and resume), and starting the .exe.
`-SkipChecks` skips them. Without the .exe, `run.cmd` runs from source; elsewhere `./run.sh`.

## How it's built

```
v3/
  engine/msl/        Python engine (python -m msl): JSON lines over stdin/stdout
    settings.py      every setting: group, description, type, default, status (live / planned)
    library.py       adding files and folders: scan, tags, where lyrics are
    tags.py          tags and embedded lyrics for every format (mutagen)
    lyrics.py        one model for LRC, enhanced LRC (words), SYLT and plain text
    sources.py       versions of a song's lyrics (Candidates): in the file, same folder; online next
    decode.py        playback copies (FFmpeg via PyAV, including DSD), cache size limit
    backend.py       the methods the window calls, and the events it gets
    server.py        transport; a method can answer later (Deferred) for long work
  engine/tests/      pytest
  app/               Electron: main.js, preload.js (drag and drop paths), backend.js
    renderer/        model.js, edits.js (pure, tested with node), timeline.js, edit.js, find.js, config.js, songlist.js
```

Tests: `engine/tests` (pytest), `app/test/*.test.js` (node), `app/test/e2e.test.js` (the app, with Playwright).

## How Feishin offers many lyrics for one song

From Feishin's source (`src/main/features/core/lyrics/`):

1. Each **provider** has two calls: `search(name, artist, album, duration)` → several results (id, title,
   artist, synced or not), and `get(id)` → the lyrics. Providers: **LRCLIB** (`/api/search?q=`, then
   `/api/get/{id}`), **NetEase** (`music.163.com/api/search/get?type=1&limit=5`, then `/api/song/lyric?id=&lv=-1&kv=-1&tv=-1`,
   which also returns a translation), **SimpMusic** (`api-lyrics.simpmusic.org/v1/search?q=`), **Genius** (unsynced).
2. Every enabled provider is **searched at the same time** (`Promise.allSettled`); one failing doesn't stop the rest.
3. All results are **merged and ranked** with fuzzy matching (Fuse.js) on title and on artist separately; the
   worse of the two scores counts. **Synced results first**, then by score.
4. Automatic: the best result is fetched if its score is good enough (≤ 0.55 on Fuse's 0–1 scale, 0 = exact).
   **Search lyrics** dialog: all results are listed by provider; the one picked is fetched by id and remembered
   as that song's override.

So the number of options comes from searching (not exact lookup) across several services at once. 2.1.0
only used LRCLIB; 3 has a place for each service (`sources.py`, *Online lookup ▸ Services to search*), and every
result becomes a Candidate with its own timeline, ranked by what the GPU heard once alignment is connected.

## Next steps, from what 2.x taught

- **Edits as a list of operations** (move line, set word time, insert, delete), applied to a version. Undo/redo,
  sessions and "apply my edits to another version" fall out of it; 2.x copied whole snapshots for undo and kept
  pins, overrides and word marks in separate places.
- **Drags in the window, data in the engine.** 2.x sent every mouse move to the backend and waited for the
  answer; editing in 3 will change the timeline locally and send one operation when the drag ends.
- **A song document**: one record per song (file signature, versions with provenance and scores, chosen
  version, edits, written state), saved in SQLite. 2.x spread this over rows, review sessions, choices and caches.
- **Incremental rescans** by file signature (path, size, modified time) instead of reading everything again.
- **Interpreted as the reference**: interpret once, keep the words with their times (the Interpreted timeline), and score
  every version against it (heard %, line offsets), instead of ranking inside a hidden step.
- **Online sources searched in parallel**, cached per service, with polite rate limits (Feishin's pattern above).
- **Writers per tag type** (ID3 SYLT+USLT for MP3, DSF, DFF, AIFF, WAV; Vorbis LYRICS; MP4 ©lyr; APE Lyrics;
  `.lrc`), each with a backup of what was there, so restoring doesn't depend on a session.
- **Settings from one schema** (done): the panel, defaults, validation and the 2.x carry-over come from
  `settings.py`, and each says whether it's connected.
- **Tests that don't depend on pixels**: 2.x's window test clicked at fixed offsets; 3 keeps the data in pure
  modules (`model.js`) and will expose lane geometry to tests.
- **Packaging** (PyInstaller engine + electron-builder) comes back once the Edit page edits.
