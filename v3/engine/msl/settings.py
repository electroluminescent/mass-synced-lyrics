"""Every setting, in one place: what it is for, what it does, and whether it is connected yet.

The window draws the Configuration panel from SCHEMA, so a setting added here shows up there with its
description. `status` says whether anything uses it yet:
  live     connected: changing it changes what the app does now
  planned  kept and shown, so nothing is lost from 2.x, but the step that uses it isn't built yet
Settings from 2.x are carried over on the first start (same names where the meaning is the same).
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field

from . import V2_APP_NAME, app_dir

LIVE, PLANNED = "live", "planned"


@dataclass(frozen=True)
class Group:
    key: str
    title: str
    purpose: str            # one line: what this group of settings is for
    step: str               # the step of the workflow it belongs to: add, find, align, edit, write, app


@dataclass(frozen=True)
class Setting:
    key: str
    group: str
    label: str
    description: str
    type: str               # bool | int | float | choice | multi | text | path | secret
    default: object
    status: str = PLANNED
    choices: tuple = ()     # choice / multi: ((value, label), ...)
    min: float | None = None
    max: float | None = None
    step: float | None = None
    unit: str = ""
    from_v2: str | None = field(default=None)   # the 2.x name, when it differs

    def to_json(self) -> dict:
        d = {k: getattr(self, k) for k in ("key", "group", "label", "description", "type", "default", "status",
                                             "min", "max", "step", "unit")}
        d["choices"] = [list(c) for c in self.choices]
        return d


GROUPS: tuple[Group, ...] = (
    Group("add", "Adding music", "Which files are taken in when you add or drop a file or folder.", "add"),
    Group("sources", "Lyric sources", "Where the versions of a song's lyrics come from. Every version found is a "
          "timeline of its own in Edit.", "find"),
    Group("online", "Online lookup", "Searching lyric services for more versions (like Feishin: several services "
          "searched at once, every result offered).", "find"),
    Group("matching", "Matching", "How sure the app must be that found lyrics belong to the song, and fit this "
          "recording, before using them on its own.", "find"),
    Group("heard", "Interpreting lyrics", "Listening to the song to write down the words sung, each with how sure "
          "it is of it: the Interpreted timeline (Interpret Lyrics from audio, in Edit). Runs on the CPU; a GPU only "
          "makes it faster.",
          "align"),
    Group("align", "Alignment (GPU)", "Timing a version of the lyrics to the song, using the words heard.", "align"),
    Group("edit", "Edit & playback", "The Edit page: timelines, playing, and the copy made of files the player "
          "can't play directly (DSD and others).", "edit"),
    Group("tidy", "Clean-up", "Small fixes applied to lyric text before it's written.", "write"),
    Group("write", "Writing", "How and where the chosen lyrics are saved.", "write"),
    Group("sessions", "Sessions", "Picking up where you left off.", "app"),
    Group("app", "App", "Look and storage.", "app"),
)

FORMAT_CHOICES = (("mp3", "MP3"), ("flac", "FLAC"), ("m4a", "M4A / MP4 (AAC, ALAC)"), ("ogg", "Ogg Vorbis"),
                  ("opus", "Opus"), ("wav", "WAV"), ("aiff", "AIFF"), ("wma", "WMA"), ("wv", "WavPack"),
                  ("ape", "Monkey's Audio"), ("mpc", "Musepack"), ("dsf", "DSD (DSF)"), ("dff", "DSD (DFF)"))

SCHEMA: tuple[Setting, ...] = (
    # ---------------------------------------------------------------- adding music
    Setting("include_subfolders", "add", "Include subfolders",
            "Adding a folder also takes in every folder inside it.", "bool", True, LIVE),
    Setting("skip_hidden", "add", "Skip hidden files and folders",
            "Leave out files and folders whose names start with a dot, and system folders.", "bool", True, LIVE),
    Setting("formats", "add", "Audio formats",
            "Which kinds of audio file are taken in. DSD (DSF, DFF) and other formats the player can't decode "
            "itself are played from a copy made on this computer (see Edit & playback).", "multi",
            [c[0] for c in FORMAT_CHOICES], LIVE, choices=FORMAT_CHOICES),
    Setting("open_on_drop", "add", "Open new music in Edit",
            "Opening music on Find (Open folder, Open files, a pasted path, or dropping it on Find) starts a new "
            "song list and opens its first song in Edit. Off: you stay on Find. Dropping music on Edit always "
            "adds it to the list instead.", "bool", True, LIVE),

    # ---------------------------------------------------------------- lyric sources (local)
    Setting("src_embedded", "sources", "Lyrics in the file",
            "Read the lyrics stored in the audio file itself (ID3 USLT/SYLT in MP3, DSF, DFF, AIFF and WAV; "
            "LYRICS in FLAC/Ogg; ©lyr in M4A; APE tags). Shown as the Current timeline.", "bool", True, LIVE,
            from_v2=None),
    Setting("src_same_folder", "sources", "Lyric files in the same folder",
            "Use .lrc files next to the song with the same name (Song.flac → Song.lrc, also Song.en.lrc). "
            "Each is a version of its own.", "bool", True, LIVE),
    Setting("same_folder_loose", "sources", "… also by title",
            "Also use .lrc files in the song's folder whose name contains the song's title (for example "
            "\"01 - Title.lrc\" or \"Artist - Title.lrc\" for \"Title.flac\").", "bool", True, LIVE),
    Setting("same_folder_txt", "sources", "… and plain .txt lyrics",
            "Also use a .txt file with the song's name, as lyrics without timing.", "bool", False, LIVE),

    # ---------------------------------------------------------------- online
    Setting("online_sources", "online", "Services to search",
            "Each one is searched at the same time and every result is offered as a version, best match first. "
            "LRCLIB has the most synced lyrics; NetEase has many Asian songs and word timing; Genius has "
            "unsynced lyrics only. Find synced lyrics (Edit) uses LRCLIB and NetEase; SimpMusic and Genius aren't "
            "connected yet.", "multi", ["lrclib", "netease"], LIVE,
            choices=(("lrclib", "LRCLIB"), ("netease", "NetEase"), ("simpmusic", "SimpMusic"), ("genius", "Genius"))),
    Setting("alt_lyrics", "online", "Versions per song",
            "How many synced versions Find synced lyrics keeps for a song, across all services, best match first. "
            "Each is a timeline in Edit. Also set beside the button.", "int", 5, LIVE,
            min=1, max=20, step=1),
    Setting("skip_synced_online", "online", "Skip songs that already have synced lyrics",
            "Don't look online for songs with synced lyrics in the file or beside it.", "bool", True),
    Setting("use_acoustid", "online", "Identify untagged songs (AcoustID)",
            "Fingerprint songs whose tags are missing or don't match anything, to find their title and artist.",
            "bool", True),
    Setting("acoustid_key", "online", "AcoustID key", "Your own AcoustID application key (optional).",
            "secret", ""),
    Setting("fpcalc_path", "online", "fpcalc", "Where fpcalc (Chromaprint) is, if it isn't found by itself.",
            "path", ""),
    Setting("requests_per_minute", "online", "Requests per minute",
            "Upper limit on requests to each service, to stay polite.", "int", 80, LIVE, min=10, max=300, step=10),
    Setting("workers", "online", "Songs at the same time", "How many songs are looked up at once.", "int", 6,
            min=1, max=16, step=1),
    Setting("retry_misses", "online", "Look again for songs not found before",
            "Normally a song that wasn't found isn't searched again for a while.", "bool", False),
    Setting("ignore_cache", "online", "Ignore earlier results",
            "Look everything up (and align) again instead of reusing what was found before.", "bool", False),

    # ---------------------------------------------------------------- matching
    Setting("match_threshold", "matching", "Names must match at least",
            "Lyrics found for a different title or artist below this are not used on their own.", "int", 90,
            min=0, max=100, step=1, unit="%"),
    Setting("confident_threshold", "matching", "Confident match",
            "At or above this match (and the fit below), lyrics can be written without review.", "int", 95,
            min=0, max=100, step=1, unit="%"),
    Setting("confident_fit", "matching", "Confident fit",
            "How well the lyrics must fit the recording (length, lines on silence) to count as confident.",
            "int", 80, min=0, max=100, step=1, unit="%"),
    Setting("fit_audio", "matching", "Check lyrics against the audio while finding",
            "Decode each song to check whether lines start on silence (slower). Songs opened in Edit are always "
            "checked.", "bool", False),

    # ---------------------------------------------------------------- extracting lyrics (Heard)
    Setting("heard_model", "heard", "Speech model",
            "Larger hears sung words better and takes longer. Downloaded the first time it's used: tiny 75 MB, "
            "base 145 MB, small 485 MB, medium 1.5 GB, distil large v3 1.5 GB, large v3 turbo 1.6 GB, large v3 3.1 GB.", "choice", "small", LIVE,
            choices=(("tiny", "Tiny"), ("base", "Base"), ("small", "Small"), ("medium", "Medium"),
                     ("distil-large-v3", "Distil large v3 (English, fast)"), ("large-v3-turbo", "Large v3 turbo"),
                     ("large-v3", "Large v3 (most accurate, slowest)"))),
    Setting("heard_device", "heard", "Run on",
            "NVIDIA GPU: much faster; the first time, NVIDIA's CUDA libraries are downloaded (about 1.2 GB). "
            "Automatic uses the GPU once they're downloaded, and the CPU otherwise.", "choice",
            "auto", LIVE, choices=(("auto", "Automatic"), ("cpu", "CPU"), ("cuda", "NVIDIA GPU"))),
    Setting("heard_source", "heard", "Listen to",
            "The vocals alone (separated from the music first, once per song: about a minute on the CPU) hear far "
            "fewer wrong words and time them more exactly than the whole mix.", "choice", "vocals", LIVE,
            choices=(("vocals", "The vocals (separated)"), ("mix", "The whole mix"))),
    Setting("heard_timing", "heard", "Word timing",
            "How the words heard are placed in time. Whisper hears the words well but times them loosely (a line's "
            "first word often lands in the held note before it). Aligned to the sung letters makes wav2vec2 spell "
            "Whisper's words along the vocals and gives each word where its letters are sung: the most exact, "
            "English only (a 378 MB model, downloaded once; about half a minute a song, done once and kept). "
            "Snap to sung sounds moves Whisper's starts to nearby onsets; Whisper's own times are as heard. "
            "Switching doesn't listen again.", "choice", "align", LIVE,
            choices=(("align", "Aligned to the sung letters"), ("onsets", "Snap to sung sounds"),
                     ("whisper", "Whisper's own times"))),
    Setting("heard_gaps", "heard", "Gaps where the singing stops",
            "Whisper gives each word until the next one starts, so its words touch. With this on, each word ends "
            "where the vocals go quiet and starts where they start again, leaving the gaps that are sung. Needs "
            "Listen to: the vocals. Switching doesn't listen again.", "bool", True, LIVE),
    Setting("heard_language", "heard", "Language",
            "The language sung, as a code (en, ja, es…). Empty: detected from the song.", "text", "", LIVE),
    Setting("heard_hint", "heard", "Hint with the chosen lyrics",
            "Give the recogniser the start of the lyrics chosen in Edit. It hears those words more easily, but "
            "it may also \"hear\" them where they aren't sung.", "bool", False, LIVE),
    Setting("heard_min_confidence", "heard", "Confident from",
            "Words interpreted less surely than this are dimmed on the Interpreted timeline, and options that use them "
            "(ranking versions, timing them) leave them out. Right-click an interpreted word to set this so it's "
            "included or left out.", "int", 50, LIVE, min=0, max=100, step=1, unit="%"),

    # ---------------------------------------------------------------- alignment
    Setting("ai_align", "align", "Align on the GPU",
            "Time the lyrics to the song with the GPU (NVIDIA, optional add-on), using the words heard.", "bool",
            False),
    Setting("ai_align_all", "align", "Align every song", "Not only songs whose lyrics are uncertain.", "bool", False),
    Setting("ai_align_min", "align", "Interpreted at least",
            "Keep the GPU's timing only when this many of the lyric words were heard being sung.", "int", 70,
            min=0, max=100, step=1, unit="%"),
    Setting("ai_align_model", "align", "Speech model", "Larger is more accurate and slower.", "choice", "medium",
            choices=(("small", "Small"), ("medium", "Medium"), ("large-v3", "Large v3"),
                     ("large-v3-turbo", "Large v3 turbo"))),
    Setting("sync_words", "align", "Synced to the word",
            "Write a time for every word (enhanced LRC), not only every line.", "bool", False),
    Setting("ai_keep_loaded", "align", "Keep the models loaded",
            "Keep the GPU worker ready between songs (uses GPU memory).", "bool", True),
    Setting("rank_by_heard", "align", "Rank versions by what was heard",
            "Order the versions of a song's lyrics by how many of their words were heard being sung, and how "
            "close each line is to when it was heard. Connected for versions found online (Find synced lyrics): "
            "the best fitting first, and each says how well it fits.", "bool", True, LIVE),

    # ---------------------------------------------------------------- edit & playback
    Setting("show_heard", "edit", "Show the Interpreted timeline",
            "The words interpreted from the song (Interpret Lyrics from audio), above Current, brighter the surer.", "bool", True,
            LIVE),
    Setting("space_replays", "edit", "Space plays again from the start of the last play",
            "Swap Space and Ctrl+Space: Space plays again from where playback last started, and Ctrl+Space plays and "
            "pauses. Also in the timelines' right-click menu.", "bool", False, LIVE),
    Setting("view_seconds", "edit", "Close-up width",
            "How many seconds the scrolling close-up of the waveform shows.", "int", 8, LIVE, min=3, max=30,
            step=1, unit="s"),
    Setting("playback_volume", "edit", "Volume", "Player volume.", "int", 80, LIVE, min=0, max=100, step=1,
            unit="%"),
    Setting("decode_rate", "edit", "Playback copy: sample rate",
            "Files the player can't decode itself (DSD, WavPack, APE, WMA, ALAC…) are converted once for "
            "playing and kept in the cache. DSD is filtered down to this rate. The player plays at your output "
            "device's rate anyway, so higher rates mostly cost space.", "choice", 44100, LIVE,
            choices=((44100, "44.1 kHz"), (48000, "48 kHz"), (88200, "88.2 kHz"), (96000, "96 kHz"))),
    Setting("decode_bits", "edit", "Playback copy: bits", "Sample size of the playback copy.", "choice", 24, LIVE,
            choices=((16, "16-bit"), (24, "24-bit"))),
    Setting("checkpoint_seconds", "edit", "Checkpoint length", "Play ± this around a checkpoint.", "float", 1.0,
            min=0.2, max=10, step=0.1, unit="s"),
    Setting("loop_checkpoints", "edit", "Loop checkpoints", "Repeat a checkpoint until stopped.", "bool", False),
    Setting("ripple", "edit", "Ripple changes", "Moving a line moves the lines around it too.", "bool", False),

    # ---------------------------------------------------------------- clean-up
    Setting("tidy_trim", "tidy", "Trim spaces", "Trim spaces at the start and end of each line.", "bool", False),
    Setting("tidy_quotes", "tidy", "Straighten quotes", "Straighten smart quotes and similar punctuation.", "bool",
            False),

    # ---------------------------------------------------------------- writing
    Setting("output_mode", "write", "Write lyrics", "Into the audio file, or as an .lrc file beside it.",
            "choice", "embed", LIVE, choices=(("embed", "Into the file"), ("lrc", ".lrc beside the file"))),
    Setting("lrc_action", "write", "After writing into the file",
            "What to do with an .lrc file beside the song once its lyrics are in the file.", "choice", "keep", LIVE,
            choices=(("keep", "Keep it"), ("recycle", "Move to the Recycle Bin"), ("delete", "Delete it"))),
    Setting("restore_mtime", "write", "Keep file dates", "Writing lyrics doesn't change the file's modified date.",
            "bool", True, LIVE),
    Setting("backups", "write", "Keep the old lyrics", "Remember the lyrics each file had before they were replaced (the last 20 versions "
            "per file, in the app's backups folder).", "bool", True, LIVE),

    # ---------------------------------------------------------------- sessions
    Setting("session_restore", "sessions", "On start",
            "Reopen the song list and the song you were editing, where you left off (until you open new music on "
            "Find).", "choice", "load", LIVE,
            choices=(("load", "Reopen where I left off"), ("ask", "Ask"), ("fresh", "Start empty"))),

    # ---------------------------------------------------------------- app
    Setting("theme", "app", "Theme", "Light or dark.", "choice", "light", LIVE,
            choices=(("light", "Light"), ("dark", "Dark"))),
    Setting("cache_max_mb", "app", "Cache size",
            "Playback copies are removed, oldest first, when the cache grows past this.", "int", 4000, LIVE,
            min=200, max=100000, step=100, unit="MB"),
    Setting("cache_dir", "app", "Cache folder", "Where playback copies are kept (empty: the default).", "path", "",
            LIVE),
)

BY_KEY = {s.key: s for s in SCHEMA}
# window-only state kept with the settings (not shown in Configuration)
UI_STATE_DEFAULTS = {"split": 0, "last_folder": "", "tab": "find", "last_track": "", "last_pos": 0.0, "list_view": "artist", "cfg_collapsed": []}


def settings_path() -> str:
    return os.path.join(app_dir(), "settings.json")


def coerce(s: Setting, value):
    """The value as the setting's type, within its range; the default when it can't be."""
    try:
        if s.type == "bool":
            return bool(value)
        if s.type in ("int", "float"):
            v = int(round(float(value))) if s.type == "int" else float(value)
            if s.min is not None:
                v = max(s.min, v)
            if s.max is not None:
                v = min(s.max, v)
            return int(v) if s.type == "int" else v
        if s.type == "choice":
            allowed = [c[0] for c in s.choices]
            for a in allowed:
                if a == value or str(a) == str(value):
                    return a
            return s.default
        if s.type == "multi":
            allowed = [c[0] for c in s.choices]
            vals = value if isinstance(value, (list, tuple)) else []
            return [a for a in allowed if a in vals]
        return "" if value is None else str(value)
    except (TypeError, ValueError):
        return s.default


class Store:
    """The settings values, saved as JSON. Unknown keys from older versions are kept but not used."""

    def __init__(self, path: str | None = None):
        self.path = path or settings_path()
        self.values: dict = {s.key: s.default for s in SCHEMA}
        self.ui: dict = dict(UI_STATE_DEFAULTS)
        self.extra: dict = {}
        self.migrated = False
        self.load()

    def load(self) -> None:
        data = _read_json(self.path)
        if data is None:
            data = self._from_v2()
        for k, v in (data or {}).items():
            if k in BY_KEY:
                self.values[k] = coerce(BY_KEY[k], v)
            elif k == "_ui" and isinstance(v, dict):
                self.ui.update(v)
            else:
                self.extra[k] = v
        if data is not None and self.extra.get("_timing_v", 1) < 2:
            # alpha.13: words aligned to the sung letters is the new way of timing; earlier choices were between
            # two looser ones, so everyone moves to it once (and can choose again)
            self.values["heard_timing"] = "align"
            self.extra["_timing_v"] = 2
            try:
                self.save()
            except OSError:
                pass
        elif data is None:
            self.extra["_timing_v"] = 2

    def _from_v2(self) -> dict | None:
        """First start: carry the 2.x settings over (those with the same meaning)."""
        old = _read_json(os.path.join(app_dir(V2_APP_NAME), "settings.json"))
        if not old:
            return None
        out = {}
        for s in SCHEMA:
            name = s.from_v2 or s.key
            if name in old:
                out[s.key] = old[name]
        if "show_alts" in old and "alt_lyrics" in old and not old.get("alt_lyrics"):
            out["alt_lyrics"] = 5
        self.migrated = True
        return out

    def get(self, key: str):
        return self.values[key] if key in self.values else self.ui.get(key)

    def set(self, key: str, value) -> object:
        if key in BY_KEY:
            self.values[key] = coerce(BY_KEY[key], value)
        elif key in UI_STATE_DEFAULTS:
            self.ui[key] = value
        else:
            raise KeyError(f"no setting {key}")
        self.save()
        return self.get(key)

    def to_json(self) -> dict:
        return {**self.values, "_ui": dict(self.ui)}

    def save(self) -> None:
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({**self.extra, **self.values, "_ui": self.ui}, fh, indent=2)
        os.replace(tmp, self.path)


def schema_json() -> dict:
    return {"groups": [g.__dict__ for g in GROUPS], "settings": [s.to_json() for s in SCHEMA]}


def _read_json(path: str):
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None
