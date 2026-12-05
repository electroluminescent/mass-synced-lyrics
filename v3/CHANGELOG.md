# Changelog (version 3)

## 3.0.0-alpha.3
- **Extract lyrics** (Edit, in the Heard timeline's colour): listens to the song and writes down the words sung,
  each with how sure it is, on the Heard timeline: brighter the surer. Speech recognition (faster-whisper) on the
  CPU, or an NVIDIA GPU when its libraries load; not tied to the GPU alignment add-on. Kept per file and model.
  New settings group *Extracting lyrics*: model, run on, language, hint with the chosen lyrics, **Confident from**.
- Heard words below *Confident from* are dimmed. Right-click a heard word: **Include it** / **Leave it out**
  sets *Confident from* just at / above that word.
- The Edited list: every bar is scaled so the longest one fits (no sideways scrolling). A word or bar longer than
  10 s is drawn 10 s long and marked with its real length. While playing, the word playing is highlighted, or the
  bar for lines without word times, and the list follows it (it holds still while you type, drag or scroll).
- Drag the edges in the list to change lengths, like on the timeline: a bar's start, a word's start (its length
  against the word before; the words it meets are pushed along), a bar's end (where the next starts).
- **Ctrl+Space** plays again from where playback last started.
- **Picks up where you left off:** the song list, the song you were editing and the place in it are reopened
  on the next start (Configuration ▸ Sessions ▸ On start: reopen, ask, or start empty).
- **Find opens, Edit adds:** *Open folder…*, *Open files…*, a pasted path or a drop on Find start a new song list
  (and open its first song in Edit); dropping files or folders on Edit adds them to the list you have.

## 3.0.0-alpha.2
- **A ready-to-launch app:** `MassSyncedLyrics3.exe` in the project folder (one portable file), rebuilt with
  every update by `v3\build.ps1`. `run.cmd` starts it. Running from source on a network drive works too now
  (Chromium's sandbox couldn't start its helper processes there: that was why `run.cmd` closed straight away).
- **Edited is editable.** Your edits are kept per version as a list of operations, saved with the song, with
  Undo / Redo (Ctrl+Z, Ctrl+Y) and *Start over*.
  - In the close-up, drag a bar's start or a word mark; the words it meets are pushed along, both ways.
  - The Edited list shows each line as a bar as long as in the close-up, with each word on its own segment.
    Click a bar or a word to type; Enter or clicking elsewhere keeps it, Esc puts it back. Emptying a word
    removes it; typing into a gap makes it a bar.
  - Right-click a bar (list or close-up): **Insert word here** divides it where you clicked, **Insert bar after**,
    Delete word, Delete bar, Play from this bar.
- Timelines broken down by word show each word on its own segment.

## 3.0.0-alpha.1
- New groundwork in `v3/`: Python engine `msl` + Electron app, built around processing one song.
- Find and Edit pages. Add a folder or files, paste a path, or drop anything on the window to open it in Edit.
- DSD (DSF, DFF) and other formats the player can't decode are played from a cached playback copy (FFmpeg via PyAV).
- Lyrics from the file and from `.lrc` files in the same folder (by name, optionally by title, optional `.txt`).
  The personal LRC collection is removed.
- Timelines: Heard (placeholder for alignment), Current, one per lyric file, Edited (the chosen version).
  Word marks, last-stop mark, close-up width setting.
- Configuration panel on Find: every setting grouped by purpose with descriptions, marked connected or not yet.
  2.x settings are carried over on the first start. Confidence sliders removed.
