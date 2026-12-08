# Changelog (version 3)

## 3.0.0-alpha.19
- **Save** (attached to the right of the group): saves the Edited lyrics into the song's file, with their word
  times (enhanced LRC). Where depends on Configuration → Writing → Write lyrics:
  - **Into the file** (the default), by format:
    - MP3, WAV, AIFF, DSF and DFF: USLT (any SYLT is removed);
    - FLAC, Ogg and Opus: LYRICS (any SYNCEDLYRICS and UNSYNCEDLYRICS is removed);
    - M4A: ©lyr;
    - WavPack, APE and Musepack: Lyrics;
    - WMA: WM/Lyrics.
  - **As an .lrc beside the file**.

  Each save is read back to check it. Under the button: "Not saved", or "In the file" once the file holds exactly
  what Edited shows.

  The rest of the Writing settings now work too:
  - **Keep file dates** (on by default).
  - **Keep the old lyrics**: what the file held is kept in the app's `backups` folder, the last 20 versions per
    file.
  - **After writing into the file**: keep, recycle or delete an .lrc beside the song.

  Writing can change a file's size. The song's cached work (lyrics interpreted, isolated vocals, versions found
  online, the playback copy) is named after its size and date, so it's renamed to stay with the file. If Edited
  was made from the lyrics in the file, those lyrics now include your edits, so Edited starts afresh from them.
- **Auto sync & Save**: a smaller button under Auto sync. It auto syncs, then saves.
- **The needle on the playing bar in the lyric list**: a red line on the bar, where the song is in that bar (as
  the bar is drawn), moving as it plays.
- Word times read from enhanced LRC are kept more faithfully:
  - a time with no word after it (`<00:13.10>` at a line's end, or between words) is a pause;
  - a word with no time of its own goes with the word before it, instead of being dropped from the line's words.

## 3.0.0-alpha.18
- **The steps are one group, with Auto sync attached to its right.** Isolate Vocals, Interpret Lyrics from audio,
  Find synced lyrics and Select Best Match | Word-sync sit inside one outlined group; the green **Auto sync** button
  joined to its right edge does every step the song still needs, in order: isolate the vocals (unless Interpret
  listens to the mix), interpret, find synced lyrics, select the best match and word-sync it. Steps already done
  are skipped. While it runs it reads "Stop", with the step under it; clicking it then stops. When it ends the
  line under it says how ("Synced", "Nothing found", "Stopped"…).
- In a narrow window the steps wrap onto a second row inside the group instead of pushing Auto sync off the card.

## 3.0.0-alpha.17
- **Word-sync uses the interpreted lyrics for where lines end, not only where words start.** A found version with a
  long silence inside a line (an instrumental it doesn't mark: "And you won't think that" at 6:12 in Let It Happen,
  with the next line 25 s later) had its words spread across the silence. Now:
  - words not matched to a word heard are spread over the time that's sung (the voiced stretches of the vocals),
    never over a silence;
  - each line ends where the singing of its last word ends; the silence until the next line becomes a gap (an
    empty line in the LRC, so it's kept when the lyrics are written);
  - a line's own expected end comes from where its last matched word's singing stops.
  Against Flower in a Hurricane's word-timed lyrics: words more than 1 s off 3 → 0 (NetEase versions), within
  0.3 s 91–95 % → 92–95 %.

## 3.0.0-alpha.16
- **Select Best Match | Word-sync** (top right, beside Find synced lyrics).
  - **Select Best Match** uses the found version that fits what was heard best (Edited starts from it). Clicking
    a found timeline's name uses that one instead. Either way the button then shows the version in use, e.g.
    "LRCLIB 96%", with "Select Best Match" under it.
  - **Word-sync** (once the song is interpreted) makes word-synced lyrics from the version in use (choosing the
    best match first if none is, and looking for synced lyrics first if none were found): its words and lines,
    each word timed from the song. A word gets the time of its twin among the words heard (matched by text, in
    order, only near its own line); every word is then aligned to where its letters are sung, within 0.6 s of
    that; the rest are placed between their neighbours. A line without words heard is moved by as much as the
    lines around it, and a line before an instrumental no longer stretches across it. The result is a new
    timeline, "Word-synced" (clock icon, one per song, kept), chosen for Edited, and saved as enhanced LRC.
  - Measured against the songs' own word-timed lyrics: Flower in a Hurricane, from any of its six found versions,
    172–194 of its 194 words placed (interpreting alone: 168), 72–75 % within 0.15 s, 91–95 % within 0.3 s; Let It
    Happen, from its best match (LRCLIB 96%), all 198 words (137), 54 % within 0.15 s, 78 % within 0.3 s. Where the vocals were hard to separate (Let It Happen's last minute) it's least exact.
- **The found timelines are grouped**: a bracket down their names, "Found" written along it. The names' column is
  a little wider so "LRCLIB 96%" fits.
- The letters the aligner hears are kept with each interpreted song, so word-syncing doesn't listen again.

## 3.0.0-alpha.15
- **Find synced lyrics** (Edit, top right, beside Interpret): searches LRCLIB and NetEase at once (Settings ▸
  Online lookup ▸ Services to search), ranks every result by title, artist and length (a result more than 8 s
  longer or shorter is another recording; remixes, live takes and edits the song isn't are marked down), counts
  copies of the same lyrics once (LRCLIB holds many), and keeps the best synced ones. **The dropdown on its side
  sets how many** (1–20; Versions per song). Each version is its own timeline (globe icon), and can be shown in
  the list or chosen for Edited like any other. What was found is kept per song and shown again when it's opened;
  searching again replaces it. NetEase's credit lines (作词 : …) are left out. Runs beside interpreting.
- **Versions are ranked by how well they fit what was heard** (when the song has been interpreted; Rank versions
  by what was heard): each version's line starts are compared with when their first words were heard, the best
  fitting first; its timeline is labelled with the service and the share of lines within 0.5 s ("LRCLIB 84%"), and its hover says how many lines
  were compared and whether it runs early or late.

## 3.0.0-alpha.14
Measured over whole songs against their own word-timed lyrics (Flower in a Hurricane, Let It Happen) and the
line-timed lyrics of five more songs, not tuned to particular words.
- **Word starts come where the word starts to sound, not where its letter is recognised.** The aligner
  recognises a letter a little after it starts: the first word of a sung stretch now starts when the singing
  starts (if that's within 0.4 s before its first letter, after a pause of 0.15 s or more), and a word starting on
  a vowel 0.06 s earlier.
- **The full-precision aligner** (378 MB, downloaded once; the 8-bit one was a little less exact).
- **Whisper's sign-offs heard in music are left out**: it was trained on subtitled videos, so instrumentals come out
  as "Thank you.", "Transcription by CastingWords" and the like (six "Thank you."s in Let It Happen's
  instrumentals). A segment saying only one of these, standing alone or that Whisper was unsure of, is dropped.
- **Words whose letters weren't found in the vocals count as not heard** (confidence 0: dimmed, and left out by
  Confident from).
- Results so far: within 0.15 s: Flower in a Hurricane 71 % → 75 % (49 % in alpha.12), Let It Happen 50 % → 61 %
  (53 %); five line-timed songs, line starts within 0.2 s 64 % → 72 % (67 %).
- `engine/tools/timing_eval.py SONG …` scores every timing method on songs that have timed lyrics.
- What timing can't fix: where Whisper mishears or misses words (Let It Happen's processed vocals at the end:
  "A friend of mine" for "Oh, but maybe I was ready all along"), there are no right words to place.
- Songs aligned before are aligned again (once) the next time they're opened.

## 3.0.0-alpha.13
- **Interpreted words are aligned to the sung letters** (new Word timing, now the default; English). Whisper
  hears the words well but times them loosely: its times come from where its attention looked, so a line's first
  word often lands in the held note before it ("hurricane We see", "pay Like a"), whatever rules are added on top.
  Now wav2vec2 (the forced aligner WhisperX uses; 96 MB, downloaded once, about half a minute a song on the CPU,
  done once and kept) is made to spell Whisper's words along the vocals, and each word gets the stretch where its
  letters are sung. Each word stays within 1 s of where Whisper heard it, a word whose letters weren't really
  heard keeps Whisper's time, and a word's letters are kept on one side of a breath (a word is sung in one go).
  Songs interpreted before are aligned automatically the next time they're opened (no listening again).
- Measured, rather than tuned to one song: against word-timed lyrics (Flower in a Hurricane) words within 0.15 s
  48 % → 71 %, within 0.3 s 84 % → 93 %; against line-timed lyrics from LRCLIB for five other songs (ABBA, Arctic
  Monkeys, Laufey, Men at Work, Tame Impala; each file's own offset removed) line starts within 0.3 s 79 % → 81 %,
  more than 1 s off 6 → 3 (Whisper alone: 59 %, 11).
- Everyone's Word timing moves to Aligned to the sung letters once (Snap to sung sounds and Whisper's own times
  are still there).

## 3.0.0-alpha.12
- **A line's first word no longer lands in the held last note of the line before.** Whisper moves on to the next
  word too soon when a note is held ("…to pay……" then "Like" timed at 1:11.5, in the middle of the held "pay";
  the line starts at 1:12.7, after the breath). When a line (a capital, a sentence end or a new segment, as in
  the list) starts in the middle of a sung stretch with a breath soon after, it now starts after the breath and
  the word before holds its note up to it. Measured against the word-timed lyrics in "Flower in a Hurricane":
  words more than 1 s off 7 → 0, within 0.3 s 69 % → 83 %, within 0.15 s 35 % → 47 % (Snap to sung sounds).
- Breaths are found a little more readily (13 dB below the singing around them, was 15). Results interpreted
  before are worked out again the next time the song is opened (no listening again).

## 3.0.0-alpha.11
- **Interpreted lines start with the right word.** The list cut the interpreted words into a new line every 10
  words (Whisper's words touch, so there were no pauses to cut at), so lines started mid-sentence and a line's
  first word ended up at the end of the one before. Lines now start where Whisper writes them: at a capital
  (other than I, I'm…), after a sentence ends, at a new segment of what it heard, or after a pause of 0.6 s; a
  line of more than 14 words is split at its longest pause.
- **A word Whisper starts during a held note moves after the breath.** E.g. "I" was timed from the middle of a
  held "hurricane"; where a word reaches over a pause and the singing before the pause is mostly the word
  before's, that word keeps it and this one starts after the pause. This is sorted out on Whisper's own times,
  before snapping to sung sounds (which could move it back).
- New interpretations keep Whisper's segments with the words (used for the lines).

## 3.0.0-alpha.10
- **Interpreted words have the gaps that are sung.** Whisper gives each word until the next one starts, so its
  words touched even across a breath (185 of 195 in a test song). From the isolated vocals, each word now ends
  where the singing stops and starts where it starts again (a dip of 15 dB below the singing around it), and a
  pause inside a word that touches its neighbour becomes the boundary between them. In a test song (195 words,
  Snap to sung sounds) the gaps of 0.1 s or more went from 33 to 43, e.g. "hesitates · Only" and "Like · a";
  words sung legato still touch. Setting: Interpreting
  lyrics ▸ Gaps where the singing stops (on; vocals only; switching doesn't listen again). Earlier results get it
  the next time the song is opened.
- **The close-up waveform is in time with the timelines again.** Its peaks were made a whole number of samples
  apart, so at most zoom levels the waveform drifted further from the lyrics the later in the song (about 1.6 s
  by one minute). Checked by a test at several resolutions and sample rates.

## 3.0.0-alpha.9
- **Interpreting on an NVIDIA GPU works:** the first time NVIDIA GPU is chosen, NVIDIA's CUDA libraries (cuBLAS and
  cuDNN, about 1.2 GB, from NVIDIA's packages on PyPI, checksums checked) are downloaded into the cache, with
  progress; no more "cublas64_12.dll is not found". Automatic uses the GPU once they're there. If the GPU still
  can't be used, it carries on on the CPU and says why in Activity. Every model (Tiny … Large v3) was checked to
  download, load and listen on the GPU.
- **Mix / Vocals is one small switch under Isolate Vocals**, where its progress was, once the vocals are isolated
  (the one beside the volume is gone).
- **The song list can be resized:** drag the handle between it and the rest (double-click: the usual width);
  remembered.
- The song's card is never squeezed by the timelines, so both buttons and what they're doing always show; in a short
  window the right side scrolls instead of squeezing the lyric list away.
- No turquoise: the timelines' colours skip those hues, and a colour darkened over the timelines' background keeps
  its hue (it used to drift from green to turquoise). Checked by a test.
- Closing the app no longer shows "write after end": where you were is saved before the engine stops.
- The view button no longer reads "Edited null".

## 3.0.0-alpha.8
- **Isolate Vocals is its own button**, beside Interpret Lyrics from audio, with its own progress under it. Vocals in
  the Mix / Vocals switch is available once the vocals are isolated; switching no longer starts the separation.
- More models for interpreting: **Distil large v3** (English, about as accurate as large v3 and much faster) and
  **Large v3** (most accurate, slowest), beside Tiny … Large v3 turbo.

## 3.0.0-alpha.7
- **Colours in OKLCH:** every colour in the stylesheet and the timelines is written in OKLCH, and every change
  between colours is worked out in OKLCH (`color.js`): bars over the background, interpreted words by how sure they
  are, the flash when a word starts (on the timelines and in the list), mixes and gradients. A test checks that no
  other colour notation creeps back in.
- The word playing is never bold (no jump); as it flashes the bar gets brighter and its words darker, so they stay
  readable (list and timelines).
- Every timeline's colour has the same OKLCH lightness and chroma (78%, 0.12); only the hue differs (checked by a test).
- **A progress bar along the bottom of the song's card** (inside its rounded corners) for whatever is going on:
  loading, converting DSD, separating the vocals, interpreting; the one that moved last shows, in its colour.
- Interpret Lyrics from audio has a fixed width, and what it's doing fits under it, in shorter words
  ("Vocals 34%", "Model 120/485 MB", "Listening 42% · 85 words"); the full text is in its tooltip.
- The close-up's ruler no longer flickers between word ticks and regular ticks while playing: which labels show is
  decided from the times, not from where the pixels fall.

## 3.0.0-alpha.6
- **Shift+drag** an edge or a divide (list or close-up): it separates instead of moving: the side you drag away
  from stays, a gap fills the space, and nothing else is pushed.
- Right-click a divide: **Separate into a new bar here**; a bar's start or end: **Merge with the previous / next bar**
  (also in a bar's menu). Merged parts keep their timing, as words.
- **Scrubbing holds playback:** while the mouse is held on a waveform, short snatches of the song follow it; playback
  carries on from there when you let go.
- The close-up has a tick (and its time) under every word of the Edited timeline; they win over the regular ticks
  where they'd overlap. The timelines' "Whole song" / "Close-up" headers are gone.
- Hovering a word or bar (list or timeline) shows it in full with its length.
- The close-up's waveform is drawn at your screen's resolution (one column per device pixel, from peaks made for
  its width and zoom).

## 3.0.0-alpha.5
- **Interpret Lyrics from audio no longer hangs on "Starting…".** On Windows, a library loading its DLL (numpy's OpenBLAS)
  waited for the engine's standard input, which another thread was reading: the engine now reads its requests from
  a private copy and points standard input at NUL. The build's end-to-end check now interprets lyrics too.
- **Progress while extracting:** a progress bar and what it's doing (separating the vocals, downloading the model in
  MB, listening %, words so far), the words appearing on the Interpreted timeline as they are recognised, and every step in
  Activity and the header.
- **Mix / Vocals** in Edit: the vocals are separated from the music (MDX-Net Kim_Vocal_2 with ONNX Runtime, on the
  CPU; the 66 MB model is downloaded once), kept per song, played, and drawn (purple waveform).
- **Interpreting listens to the vocals** by default (Configuration ▸ Interpreting lyrics ▸ *Listen to*).
- **Word timing** (Configuration ▸ Extracting lyrics), switchable without listening again: *Snap to sung sounds*
  (default: each word's start moved to the nearest onset in the vocals) or *Whisper's own times*.
- The word (or bar) playing is highlighted on the timelines too; when a word or line starts it flashes bright and
  eases back over its length (on the timelines and in the list).
- Timelines sit closer together.
- **Interpreted** (was Heard) for the timeline and the button, now **Interpret Lyrics from audio**, with an ear icon.
  Every timeline's name has its icon: Interpreted (ear), Current (disc), lyric files (file), Edited (pencil).
- The list's header is a bright button in the colour of the timeline it shows: **Edited** (to edit), or, from its
  menu, any other timeline to look at (view only; the one shown is bold on the timelines). *Start Edited from*
  (same menu, or a timeline's right-click menu) picks the version Edited starts from; the version buttons are gone.
- No descriptions written on the interface (on empty timelines, under the list, in the player, in placeholders):
  they're in tooltips. The file format is no longer shown beside the song (it's in the title's tooltip).
- What Interpret Lyrics from audio is doing (progress bar and text) sits under its button, so more buttons can go
  beside it.
- With Vocals selected, both waveforms show the vocals (checked by the build's end-to-end check).
- The Edited list draws bars at the close-up's scale; a line longer than the list is squeezed to fit it and marked
  with its real length (before, the longest line set the scale for all).
- **Space / Ctrl+Space can be swapped** (Space plays again from where playback last started; Ctrl+Space plays and
  pauses): in Configuration ▸ Edit & playback, and in the new *Controls* section of the menu you get by
  right-clicking anywhere on the timelines.
- Engine fix for checks: the copy started by the build's checks has its own profile, so a copy you have open isn't
  brought to the front instead.
- The Edited list: **Ctrl+click** edges and divides to select them (two selected: everything between);
  **drag** a selected one to move them all, **Ctrl+drag** to stretch them from the selected edge furthest away;
  **drag across a bar** (from a word, not its edge) to draw a box that selects the edges and divides in it;
  click elsewhere to let go. Each move is one Undo step.

## 3.0.0-alpha.4
- **Starts properly, and fast.** `MassSyncedLyrics3.exe` is now a small launcher: the app is set up on this
  computer once per build (a progress window shows it), then starts in about a second. Before, the portable .exe
  unpacked 170 MB on every start, which took ~15 s with nothing on screen.
- **Checks on every build** (`build.ps1`, skipped only with `-SkipChecks`): the engine's tests, the window's tests,
  the whole built app end to end (open music, play, edit, undo, the DSD copy, restart and resume, no emoji), and
  starting `MassSyncedLyrics3.exe` the way you do. The .exe in the project folder is replaced only when all pass.
- Icons are SVGs in one style; no emoji.
- The Edited list marks where a line runs straight into the next (no gap), at the end of one and the start of the other.
- **Revert to Original** (was *Start over*). The −5s / +5s buttons are gone (← / → still work). Explanatory subtitles removed.
- The song list groups by **Artist · Album** (folder names stand in for missing tags) or by **Folders**; the choice is kept.
- Configuration: each group collapses (and stays so); *Collapse all*, *Expand all*. One control shows how many
  settings are connected or not yet, and filters by it.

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
