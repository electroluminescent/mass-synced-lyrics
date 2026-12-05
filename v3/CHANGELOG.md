# Changelog (version 3)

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
