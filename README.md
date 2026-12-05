# Mass Synced Lyrics

> **Version 3 is being rebuilt in [`v3/`](v3/README.md)** (alpha: add music, open it in Edit, play its lyrics along). Everything below describes 2.x.

Walks a music folder and adds **time-synced (LRC) lyrics** to each song. It has a desktop app with a review player, plus a command line.

The desktop app is an Electron window (drawing and playback on the GPU, smooth at 60 fps even with tens of thousands of songs listed) with a Python engine behind it that finds, aligns and writes the lyrics. Light and dark themes: switch with **Dark mode** in the header. Hover over any button, switch or field for a short explanation.

The app works in three steps:

1. **Find lyrics** (Find lyrics tab). The app scans the folder and finds lyrics. **Nothing is written yet.**
2. **Review** (optional, Review & player tab). Listen, compare old and new lyrics, re-time them, and make per-file choices.
3. **Apply** (the bar fixed to the bottom of both tabs, which appears once files are loaded). Choose the final action:
   - **Overwrite files (embed lyrics)**, the default, writes the lyrics into each audio file's tags.
   - **Save .lrc beside each file** writes `<song name>.lrc` next to each song and leaves the audio files untouched.

Lyrics are taken from these sources, in this order:

1. **A sidecar `.lrc` file in the same folder.** It is matched by file name or title, including loose matches like `Song.lrc` ↔ `03 - Artist - Song (Remastered).flac`. A sidecar **wins** even over synced lyrics already embedded in the file. After it is embedded and verified, the `.lrc` is moved to the Recycle Bin by default.
2. **Your own LRC collection.** These are any folders or individual `.lrc` files you add. Each file is identified by its `[ar:]`/`[ti:]` headers or by an `Artist - Title.lrc` name. Collection files are never removed.
3. **[LRCLIB](https://lrclib.net).** Lookups use title, artist, album and duration, where LRCLIB accepts a duration difference of up to ±2 s. If nothing matches, a search is scored by name similarity.

Files that lack title/artist tags are identified first. The tool uses the MusicBrainz recording ID when the file has one; otherwise it uses an **AcoustID** fingerprint (made with `fpcalc`, which is bundled in the Windows build). AcoustID needs an *application* API key, which you register at acoustid.org/new-application. A personal user key is rejected.

## Behaviour

| Situation | Result |
|---|---|
| Matching sidecar `.lrc` exists | Used, replacing whatever is there. On Apply, the `.lrc` is recycled, deleted or kept, as configured. A sidecar that is already the `<song>.lrc` output is never removed. |
| File already has synced lyrics, no sidecar | Left alone. In *.lrc* mode, synced lyrics already embedded in the file are saved out as the `.lrc`. |
| File already has synced lyrics embedded | No online requests are sent for it (LRCLIB or AcoustID) while **No online requests for songs with synced lyrics embedded** is on, which is the default. A sidecar `.lrc` or your collection can still replace its lyrics. |
| File has plain lyrics only | Replaced if synced lyrics are found. |
| Only plain lyrics found online | Left alone. |
| Instrumental on LRCLIB | Left alone, and recorded so it isn't looked up again. |
| Two or more `.lrc` files match equally well | Not applied; reported as *ambiguous*. |
| LRC timestamps run past the end of the track | Rejected (wrong version/edit). |

Other behaviour:

- File **modified dates are restored** after writing (an option), so cloud sync and library scanners don't treat the files as changed.
- Each write is **verified** by re-reading the tags before any `.lrc` is removed.
- Progress is stored in SQLite. Stopping and re-running **resumes**: finished files are skipped, and earlier misses are not looked up again unless *Retry* is ticked. Earlier misses are still re-checked against your collection on every run.
- Every run writes a **CSV log**: status, source, path, artist/title/album, the `.lrc` used, match score and details.

## Review & player tab

As soon as **Find lyrics** finds the first song with new lyrics, the app switches here. Drag the handle between the song list and the player to resize them.

**Song list:** songs are grouped **Artist ▸ Album ▸ song**, using the tags or the folder names when tags are missing.

- **Status:** what happened to the song.
- **Local:** sidecar `.lrc`, collection, or embedded lyrics (in `.lrc` mode).
- **Online:** found, plain lyrics only, instrumental, or not found.
- **Choice:** what Apply will do. Click a Choice cell to cycle **Local → Online → Don't change**. On an artist or album row, the click sets every song in that group.
- **Match:** how sure it is that the lyrics in Choice belong to this song. **yours** means you chose or edited the lyrics.
  - 100 %: exact title, artist, album and length on LRCLIB, an exact sidecar file name, or embedded lyrics.
  - 97 %: LRCLIB matched without the album. 92 %: matched by the primary artist. 88 %: matched by a simplified title.
  - Up to 90 %: found by LRCLIB search. Sidecar and collection files score by how closely the names match.
  - The score drops by up to 10 points as the recording's length drifts from the song's (2 s at most), and by 5 for songs identified by AcoustID.
- **Fit:** how well those lyrics fit this recording. It starts at 100 % and loses points for:
  - lyrics timed for a longer or shorter version;
  - lines after the end of the song;
  - lyrics that end before 45 % of the song, or start after half of it;
  - with the audio checked: lines that start on silence, and lyrics that run into the silence at the end.

  Songs opened in the player are always checked against the audio. **Check lyrics against the audio (slower)** on the Find lyrics tab does it for every song while finding. The New pane shows each candidate's fit and what lowered it.

**Progress columns:**
- **Find**, **Align** and **Save** show ↻ while a song is being worked on, then:
  - ✓ done;
  - – nothing to do, or kept as found;
  - ✗ error.
- Group rows show how many are done.
- Songs being worked on are highlighted, and stay visible whatever the filters.
- Every operation still running also has a row at the top of the window, with a progress bar and **Stop**.

**Columns:** right-click a column header, or use **Columns** under the list, to show or hide columns. **Right-click → Remove from the list** (or the Delete key) takes songs, albums, artists or folders out of the list without touching their files. Starting **Find lyrics** begins a new list.

Click the **Match** or **Fit** header for two sliders, both in 5 % steps. One hides songs below a chosen % (songs without a score stay listed). The other sets the level that counts as **High confidence** or **Good fit**, the same setting as on the Find lyrics tab. The box at the top left arranges the list by **Artist ▸ Album** (from the tags) or by **Folders** on disk. Right-click a song for **Open file location**, or a group row for **Open folder**.

**Filters** (above the list): **Lyrics found** shows only songs with lyrics to write. It is on by default; the **List only songs with lyrics found** switch on the Find lyrics tab sets the default for each run. **Hide saved** hides songs already written or up to date. **Hide low confidence** hides songs below the **High confidence** (95 %) or **Good fit** (80 %) level set on the Find lyrics tab.

**Several songs at once:** Ctrl+click and Shift+click select several songs, and an artist or album row counts as all its songs. Clicking a Choice cell on a selected row changes them all. **Right-click** for:

- **Save now:** writes just these songs immediately.
- **Use Local / Use Online / Don't change** and **Reset to default.**
- **Restore original lyrics:** gives files this app wrote to back the lyrics or `.lrc` they had before.

**Row colours** show what will be written: **Found** (green, the found timing), **⚡ Aligned** (purple, the GPU's timing), **✎ Edited** (blue, your Edited timeline), **Not changed** (grey), **Saved** (written by this app), **Check** (amber, ⚠: the GPU heard too little to be sure, or its timing is far from the found one) and **Problem** (red). The song in the player is **bold with ▶**. Filter and search sit above the list; *Load earlier results* and *Open file…* add more songs.

**Keys:** **Up / Down** or **W / S** go to the previous / next song in the list (and open it in the player), unless you're typing in a box.

**The song you select goes first:** while Find, Align or Save is running, selecting a song moves it to the front of their queues, so you can deal with it straight away.

**Player:**

- **Overview waveform** of the whole song, with the timelines under it (see *Timelines* below). Each bar spans the time its line is shown. Word timings appear as divisions inside a bar, and the playing line lights up.
- **Scrolling waveform** that moves past a fixed red playhead (8 s view), with line text, progress through the line, and the current word.
- Seeks and scrubbing glide with a 0.2 s ease.
- **Where you stopped:** pausing (or the song ending) leaves a dashed blue mark at the needle in both waveforms. It stays when you scrub or click elsewhere, until you play and stop again; **Backspace** jumps back to it.
- **Time rulers** under both waveforms show where you are.
- **Hovering** over a waveform shows the current and new lyric at that point.
- **Click a waveform to jump there; drag it to scrub.**
- **Above the needle** in the scrolling waveform, two small buttons (hover for a hint): the **target** (a ring with cross hairs) moves the next lyric (the first one after the needle) to the needle; the **copy** button (two sheets) copies the needle's time, to paste into a lyric's timestamp (click the timestamp, Ctrl+V).
- **Checkpoints:**
  - **Ctrl+click** the overview's waveform to add one; **Ctrl+click** on an existing one removes it. Right-click a checkpoint or its ▶ button also deletes it.
  - Checkpoints are **numbered in the order you made them**, not by their place in the song, and keep their numbers when others are deleted.
  - Keys **1–9** play checkpoint N. A number that isn't set yet **sets that checkpoint at the needle**. **0** plays the next one by number.
  - **`** (or **~**) plays the next checkpoint in the song after the needle, then wraps round to the first.
  - Each plays ± the checkpoint length (default 1.0 s), then stops, or repeats if *Loop* is ticked.
  - Defaults are the start of the first and of the last lyric. Your own checkpoints are saved per song; *Reset points* restores the defaults.
- **Mix / 🎤 Vocals:** play the song as it is, or only its vocals: easier to hear where each line and word starts. The vocals are the ones the GPU aligner isolated (Demucs), kept for the player (Opus, about 3 MB per song, in `%LOCALAPPDATA%\mass-synced-lyrics\vocals`), so the switch is available for songs aligned on the GPU from 2.0.0 on. The timing is the same as the song's, and the waveforms show the vocals (purple) while they play. *Clear cached data* removes them.
- **Volume slider** next to the play button, on a logarithmic (decibel) scale so most of its travel covers the quieter range. Click the **%** to type a level, or use the mouse wheel over the slider. **Space** plays and pauses. Number keys and Space work unless you are typing in an editable box.

**Lyrics panes:** current lyrics on the left, a choice of new lyrics on the right: what Find found, sidecars, collection matches, LRCLIB, the alternatives (see below), the current lyrics (to re-time them), the original lyrics, or *No lyrics*. The panes scroll together, keep the playing line centred, and animate smoothly. Click a line to jump to it.

- **What to write**, under the Edited pane: **Keep current**, **Use found** (with its Match %), **⚡ Use aligned** (with the % of words the GPU heard) or **✎ Use edited**. The one Apply will use is **green with a ✓**. By default it's the most worked-on level: Edited once you change something there (it becomes the choice by itself, a moment after you stop), else Aligned if the song was aligned, else Found.
- *Reset to default* removes your choice for the song.
- **Undo / Redo** (beside Offset, or **Ctrl+Z** and **Ctrl+Y** / **Ctrl+Shift+Z**): every change to the timing — moving, stretching, typing a time, pins, word times, inserting or deleting lines, bringing lyrics down, Auto-align — can be undone, up to 200 steps per song. Typing an offset or stretch counts as one step. Choosing other lyrics in the box above starts the history over.
- **Right-click a line** in the Edited pane to **insert a line before / after** it or **delete** it. This changes only the Edited lyrics; Found keeps the lines as found.

**Word timing** (word-synced lyrics): in the scrolling waveform, each word of an Edited line is marked with a small white handle at its start.

- **Drag a word mark** to move where that word starts. Dragging it into the next word **pushes** that word (and the ones after it) along, keeping a small gap, instead of stopping at it; dragging back brings them back to where they were. Words stay inside their line; the words you placed are marked yellow, and a line with word times of yours shows *·w* in the Edited pane.
- Words move with their line when the line is moved, stretched or re-timed.
- **Right-click a line** (in the Edited pane or the Edited timeline) → **Time this line's words** gives every word a time of its own, shared out by length over the line, to adjust from there. This also works for lyrics that were never word-synced. **Clear my word times on this line** goes back to the aligner's word times (or none).
- **Shift+click the target button** above the needle (or right-click the Edited timeline → *Next word starts at the needle*): the next word in the line being sung starts at the needle. Play, pause where a word starts, press it.
- Your word times are kept with the song and written by **✎ Use edited**.

**The lyric panes:** the song's **Current** lyrics are collapsed by default; **▸ Current** shows them beside the Edited ones and **◂ Hide** collapses them again (remembered).

**Timing of the new lyrics** (the controls under the waveforms):

- **Offset** (ms) and **Stretch** (%).
- **Stretch to song length:** scales the lyrics to this song's length, using the length of the LRCLIB version or the `[length:]` tag. If neither is known, the app asks for it.
- **Line to playhead:** aligns the selected line to the playhead. One aligned line sets the offset; two set offset and stretch together.
- **📌 Pin column:** pin a line at its current time. Pinned lines keep their time whatever else changes.
- **Click a timestamp to edit it.** Enter or clicking anywhere else saves, and Esc cancels; clearing the box resets it. **Right-click a line** for *Edit time*, *Set to playhead*, *Pin/Unpin* and *Reset this timestamp*.
- **Timestamp colours:**
  - **Yellow:** pinned and edited times (edited ones in bold).
  - **Purple:** times set by the aligner.
  - **Amber text:** times that moved because of interpolation or ripple.
- **Interpolate:** re-times every line you have not pinned or edited by stretching the original timing between your pins. The ends follow the nearest stretch.
- **Ripple changes:** when a time is edited, by you or by the aligner, the lines around it move too.
  - Lines between two pinned or edited lines are stretched to fit.
  - Lines before the first or after the last move by the same amount, squeezed so they stay within 0 and the song's length.

  Interpolate and Ripple are mutually exclusive: with Ripple on, the Interpolate button shows *✓ Ripple*.
- **Auto-align (GPU):** locates the lyrics in this song's vocals (needs the NVIDIA add-on; see below). The result becomes the **Aligned** timeline and is brought down into Edited:
  - The lines it was sure of get those times and the others interpolate or ripple. Times you set yourself are kept.
  - If fewer lyric words were heard being sung than **Aligned lyrics must match**, it still does this but says *Partly aligned*, so check those lines.
  - Otherwise nothing changes, and a note says why.
  - The **▾** beside it chooses **Auto-align lines** or **Auto-align lines and words (word-synced)**. The button itself follows the **Synced lyrics** setting. With words, each word gets a time too, and the words move with their line when you edit it.
- **Clear pins** removes the pins.
- **⇣ Found → Edited** starts Edited over from the found timing (clears offset, stretch, pins and edited times). **⇣ Aligned → Edited** brings the GPU's whole timing down into Edited, keeping the times you set yourself.

**Timelines under the waveforms** (named on the left), top to bottom:
- **Current:** the song's lyrics now (gold).
- **Found:** the lyrics as found (green).
- **⚡ Aligned:** where the GPU placed them (purple, brighter where it heard them more surely). Shown once the song was aligned (while finding, from the Align menu, or with Auto-align).
- **Alt 1, Alt 2, …:** alternative versions of the lyrics (teal), best aligned first; see *Alternative lyrics*.
- **✎ Edited:** what *Use edited* writes (blue): everything you moved, stretched, typed or brought down. Lines taken from Aligned are indigo, times you set light blue, lines that only moved along mid blue. It is the only timeline you can change.

**Selecting lyrics in a timeline:** click a bar to select it (and jump there), **Ctrl+click** to add or remove bars, or **drag along a timeline** to select every bar in that range. A selection is always in one timeline. Ctrl+click on a bar selects; Ctrl+click on the overview's waveform still adds a checkpoint.

**Bringing lyrics down:** drag selected bars from **Found** or **Aligned** down onto **Edited**: those lyrics take the times (and the aligner's gaps) of the timeline they came from.

**In Edited:** drag selected bars left or right to move them: each moves whole (start and end), the lyrics attached after it (no gap in between) are stretched or squeezed up to the next gap or the end of the song, which stay put, and the lyric before ends where the moved one now starts. A gap right after a moved lyric moves with it. **Stretch** a lyric by its handles in the scrolling waveform (the cursor changes on a handle):
- Every lyric has a handle at its **start**: dragging it moves only that lyric's start (its words keep their distance from it).
- Hold **Ctrl** while you start dragging a handle to **scale** the lyric instead: its words are spread over the new length in the same proportions.
- A lyric has a handle at its **end** only when a gap (an empty line) or the end of the song follows it: dragging it moves the gap. Nothing after it moves until the gap is used up.

**Alternative lyrics** (like Feishin's lyric sources): several versions of a song's lyrics from LRCLIB, each with a timeline of its own, ranked by how well it lines up with the song. With what the GPU heard (any alignment of the song), by how many of the lyric's words were heard being sung and how close each line is to when it was heard; otherwise by Fit and Match. The scores show on hover and in the menus (*heard 92% ±0.3s · fit 95% · match 97%*).
- **Find:** set **Alternative lyrics per song** (0–10, Options on the Find lyrics tab) to pull that many for every song found online. 0 (the default) pulls none.
- **One song or a selection:** right-click it in the list → **Pull alternative lyrics…** and give the number, or in the player type the number beside **Pull lyrics** and press it. When GPU alignment is on and the song hasn't been heard yet, the GPU listens to it once to rank them.
- **Choose one:** **Alternatives ▾** (beside *Use edited*) or right-click its timeline or label: **Use as they are** writes it with its own timing; **✎ Edit these lyrics** puts it in Edited to adjust (its timing shows in Found); **⚡ Auto-align these** does that and aligns it on the GPU. They're also in the box above the Edited pane. The chosen one shows **✓ Alt N**.
- **Show alternatives** (beside *Pull lyrics*) hides or shows their timelines. *Clear cached data* forgets them.

The timelines and the Edited list follow every change live, whether it comes from you or from the aligner. Hover over a timeline to see each one's line there, the aligner's certainty, and how the Edited line got its time.

Pins, edits, added or deleted lines, the Aligned timeline and checkpoints are saved per song. A song aligned on the GPU after you last opened it shows that alignment, and the times you set yourself are kept.

**Apply confident** (bottom bar, beside Apply) writes the found lyrics at or above both the **High confidence** and **Good fit** levels straight away, without asking. Songs with your own choices or edits are left for **Apply**.

**Per-file choices** are recorded here and written by the bottom bar's **Apply**. They take precedence over the saved settings and the current run's options, and later runs keep them.

On Windows, sound is played through the default output device. Without an output device, playback still runs silently so the waveform and lyrics keep moving.

## Align low-confidence lyrics (NVIDIA GPU, optional)

Off by default. Switch it on under **Scores and alignment** on the Find lyrics tab.
- **⚡ Align every song, not only low-confidence ones** (off by default): sends every song with found lyrics to the GPU while finding. **⚡ Align (GPU) → Align all songs in the list** does the same for the songs listed now.
- **Synced lyrics: To the line / ⚡ To the word** (to the line by default). To the word writes enhanced LRC: every word gets a time (`[00:12.00]<00:12.00>Paper <00:12.50>boats`), for karaoke-style players.
  - Online lyrics are almost never timed to the word, so the word times come only from the GPU aligner listening to the song. They are less accurate, and there is little to check them against. Words it can't hear clearly are spread out between the ones it can.
  - Every song with found lyrics is aligned. Songs aligned before are judged again from what the GPU heard, without the GPU.
  - The first time, a warning explains this. Review every song in the player before saving; saving word-synced songs asks you to confirm and recommends that review.
  - For particular songs: **right-click → ⚡ Align on the GPU → Lines** or **Lines and words (word-synced)**.
- **⚡ Keep the GPU models loaded** (on by default): the aligner and its models stay in GPU memory (about 3 GB) between songs and runs, so aligning starts at once. Switched off, they're released after 2 minutes without work.
- **Requirements:** an NVIDIA graphics card with its driver installed. Without one, the option can't be switched on.
- **First use:** the app offers to install a one-time add-on into `%LOCALAPPDATA%\mass-synced-lyrics\aligner`. It needs Python 3.10–3.12 from python.org.
  - The add-on is PyTorch with CUDA, Whisper (via stable-ts) and Demucs, about 3 GB.
  - The speech and vocal-separation models, about 1.6 GB more, download the first time it runs.

While **Find lyrics** runs, songs whose found lyrics are below **High confidence** or **Good fit** (and have no per-file choice) are queued and aligned one at a time on the GPU. Finding carries on meanwhile, and low-confidence songs from earlier runs are added when Find finishes. For each song:
1. Demucs isolates the vocals.
2. Whisper writes down what was actually sung or said, word by word, and also locates each lyric word.
3. The lyrics are matched to the words heard, in order. Words that aren't in the lyrics (talk between songs, band introductions, ad-libs) are skipped, so lyrics aren't placed on them. This is what makes live recordings work.
4. Lines that were clearly heard are placed where they were sung. The rest are interpolated between them, the same as *Interpolate*. Where the performer talks or plays without singing for a while, a gap is inserted.
5. The result is **verified**: the share of the lyric's words heard being sung, compared with **Aligned lyrics must match** (70 % by default, steps of 5 %).

**At or above Aligned lyrics must match:**
- Its found lyrics are replaced by the re-timed version, shown as **⚡ Aligned** (⚡✓) in the list.
- Its Match becomes at least the verify score, and its Fit is recomputed against the audio.
- The original timing stays available in the player as **Original timing**.

**Below it:** the lines it was sure of are still placed and the rest interpolated, since that is usually far better than the found timing. The song is marked **⚡≈ partly aligned**. Its Match isn't raised, so it stays low confidence: *Apply confident* leaves it for you to check in the player.

**Nothing changes** when less than 30 % of the words were heard (probably not these lyrics), or fewer than 2 lines could be placed with confidence. The activity log says why.

**Progress:** the row at the top of the window shows the song number, the current step (starting the worker, loading the models, isolating the vocals, placing the lyric words, listening to what was sung, checking and saving, and so on), that step's % and the time left. Each step gets a share of the bar sized by its estimate, from the song's length and this PC's measured speed. On an RTX 3070 a 3.6-minute song takes about 26 s, plus about 9 s the first time to start the worker and load the models. The **Align** column shows the current song's progress (↻ 42%).

**Icons:** ⚡ marks everything done on the GPU: ⚡✓ re-timed, ⚡≈ partly aligned (check it), ⚡– kept as found, ⚡✗ error. ✎ marks songs whose timing you changed yourself in the player and saved. An empty Align cell means the song wasn't aligned.

**If the aligner fails** (for example the GPU runs out of memory, the add-on is damaged, or the GPU can't be found), alignment pauses and a window explains the error. Finding carries on, and songs that need aligning keep queueing. The song that failed keeps its found lyrics. Choose:
- **Ignore and keep aligning:** skip that song, restart the aligner, and work through the queue.
- **Stop using alignment:** switch the option off. Finding carries on, and queued songs keep their found lyrics.
- **Cancel the run:** stop finding and aligning.

If 3 songs in a row fail on their own (unreadable files, say), the same window appears.

To align particular songs regardless of their scores, select them and use **right-click → ⚡ Align on the GPU → Lines** (or **Lines and words**). Songs with your own choice are skipped, and the log says so.

**Nothing is worked out twice:**
- A song already aligned on the GPU is skipped, also when you ask for it (unless you ask for it to the word and it was aligned to the line, or the other way round).
- What the GPU heard is kept per song and set of lyric lines, for as long as the audio file is unchanged. Aligning the same lyrics again (in a batch, from the right-click menu or with Auto-align) reuses it instantly, judged against the current settings.
- Find skips songs it handled before, and online lookups are reused.

**To redo songs:**
- Select them and use **Clear cached data**, under the list or on the right-click menu. This forgets their online lookup, what the GPU heard and Find's record, and undoes their GPU alignment (back to the found timing). Your choices, edits and the backups of original lyrics are kept, and no files are changed.
- Or switch on **Ignore cached results** (Find lyrics tab, off by default) to work everything out again.

If the GPU worker crashes or stops answering, it is restarted and the song is tried once more before alignment pauses. **Stop** stops the alignment after the current song.

## Cleaning up lyrics

Two options on the Find lyrics tab tidy every lyric the app writes. Both are off by default.

- **Trim spaces from each lyric line:** removes spaces at the start and end of each line, after its timestamp.
- **Straighten smart quotes and punctuation:** turns typographic characters into plain ones: ‘ ’ → `'`, “ ” → `"`, … → `...`, – — → `-`. Unusual or invisible spaces become normal spaces or are removed.

The player's New pane shows the cleaned-up text. On the command line, use `--trim` and `--straighten`.

## Sessions and restoring

The review list is saved automatically while you work and when you close the app. At the next start the app offers to **load the last session**:

- **Remember my choice** skips the question next time, along with your choice for the box below. Change it later under *When the app starts* on the Find lyrics tab.
- **Also include songs that were already saved** (off by default) brings back songs whose lyrics were already written, shown as **Saved**. Their files are not changed. Otherwise only songs still waiting to be saved come back.

Before its first write to a file, the app keeps a copy of the original lyrics or `.lrc`. To put those originals back, select songs and right-click → **Restore original lyrics**. The app asks before doing it. Sidecar `.lrc` files that were moved to the Recycle Bin can be restored from the Recycle Bin.

## Where lyrics are written

| Format | Tag |
|---|---|
| MP3, WAV, AIFF, DSF (ID3v2) | `USLT` (keeps the file's ID3 version, 2.3 or 2.4) |
| FLAC, Ogg Vorbis, Opus, Speex | `LYRICS` |
| M4A / ALAC | `©lyr` |
| WMA | `WM/Lyrics` |
| APE, WavPack, Musepack, TAK, OptimFROG | APEv2 `Lyrics` |

The LRC text, timestamps included, goes into the normal lyrics field. That is what foobar2000 (OpenLyrics), MusicBee, Poweramp, Navidrome, Jellyfin, Plex and most other players read for synced lyrics.

## Using it

**Windows:**

- **Installer:** run `MassSyncedLyrics-Setup-<version>.exe`. It installs for your user only (no admin rights) with a Start menu shortcut, and starts fastest.
- **Portable:** `MassSyncedLyrics-<version>-portable.exe` runs without installing. It unpacks itself on every start, so it takes a few seconds longer to open.

Choose your music folder and press **Find lyrics**. Nothing is changed until you press **Apply** in the bar at the bottom.

The app isn't code-signed, so the first launch may show *Windows protected your PC*. Click **More info → Run anyway**. Settings, sessions, your choices and edits carry over from 1.x.

`mass-synced-lyrics-cli.exe` is the same engine for scripts and scheduled tasks, for example `mass-synced-lyrics-cli.exe "D:\Music" --dry-run`.

**From source** (Python 3.10+, Node.js 20+):

```
pip install .
cd desktop && npm install && npm start   # desktop app (runs the Python engine from ../src)
mass-synced-lyrics "D:\Music" --dry-run  # command line
```

Command line options: `--output embed|lrc`, `--lookup-synced` (also look up files that already have synced lyrics embedded), `--trim`, `--straighten`, `--collection PATH` (repeatable), `--offline`, `--dry-run` (find only; the app's Apply button can write the results later), `--lrc-action recycle|delete|keep`, `--no-restore-mtime`, `--threshold 90`, `--no-acoustid`, `--acoustid-key KEY`, `--fpcalc PATH`, `--retry-misses`, `--rpm 80`, `--workers 6`, `--log-dir DIR`, `--state-db FILE`.

Settings, the state database and logs are stored in `%APPDATA%\mass-synced-lyrics\`.

## Speed

LRCLIB allows about 90 requests/minute for identified clients, and this tool uses 80 by default. Most tracks need 1–2 requests, so a 40,000-track library takes roughly 8–16 hours on the first pass. Sidecar and collection matches are instant. Stopping and resuming is safe.

Songs are processed in parallel (6 workers by default; `--workers N`, or `"workers"` in `settings.json`). Saving uses the same number of workers. All lookup workers share the one LRCLIB rate limit, and a "slow down" reply from LRCLIB pauses all of them. AcoustID lookups run one at a time.

The app switches to the **Review & player** tab as soon as the first song with new lyrics is found. You can play, edit and save songs there while the rest are still being looked up; the list keeps growing as results come in.

GPU alignment runs alongside Find, one song at a time on the GPU (the GPU is the bottleneck: on an 8 GB card a second song at once would not fit or go faster). Only the model in use is kept on the GPU (the vocal model while isolating the vocals, the speech model after), so it needs about 3–4 GB instead of 4.5–5 GB.

**If aligning crawls** (minutes per song), the GPU has run out of memory and Windows is lending it system memory, which is many times slower. Other programs use GPU memory too: games, video and audio editors (Adobe Audition), browsers with many tabs, Discord. The log says so, with how much memory other programs use. Close them; or in NVIDIA Control Panel → Manage 3D settings → *CUDA - Sysmem Fallback Policy* choose *Prefer No Sysmem Fallback*, so aligning stops with a message instead of crawling. Everything around it overlaps: while the GPU works on a song, the worker already reads the next song's audio, and the finished song is judged, scored against the audio and stored on another thread. Songs already aligned, or whose GPU result is cached, take no GPU time at all.

## Building

```
.\build.ps1          # Windows: runs the tests, downloads fpcalc, builds the engine (PyInstaller) and the
                     # window (electron-builder): installer, portable .exe, command-line tool and the zip
```

GitHub Actions (`.github/workflows/build.yml`) does the same on every push. Pushing a tag such as `v2.0.0` publishes a Release with the installer, the portable app and the zip attached.

Tests: `python -m pytest` (the engine, no window needed), `npm test` in `desktop` (the song list), and `node --test test/e2e.test.js` in `desktop` (the real window, driven like a person would; set `MSL_PYTHON` to the Python to use). See `PUBLISHING.md` for the one-time GitHub setup. Set the repository secret **`ACOUSTID_API_KEY`** to build a default AcoustID key into the app. Locally, `python scripts/write_buildinfo.py --key YOURKEY` does the same. The key is never committed.

## Limitations

- An edit or remaster can have the same duration as the version on LRCLIB but a different lead-in, which leaves the lyrics offset by a few seconds. This can't be detected automatically.
- LRCLIB lyrics are community-submitted, so their timing quality varies.
- If the library is in a cloud folder with files-on-demand (OneDrive and similar), reading tags downloads the files.

## License

GPL-3.0-or-later (required by mutagen). See `LICENSE` and `THIRD_PARTY_NOTICES.md`.
