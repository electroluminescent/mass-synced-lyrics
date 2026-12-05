# Changelog (version 3)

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
