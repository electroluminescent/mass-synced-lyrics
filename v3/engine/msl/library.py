"""The songs that were added: scanning files and folders, reading their tags, noting where lyrics are.

Adding is cheap per song (tags, and the names of lyric files beside it); the lyrics themselves are read
when a song is opened in Edit.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from dataclasses import dataclass, field

from . import formats, sources, tags


def track_id(path: str) -> str:
    return hashlib.sha1(os.path.normcase(os.path.abspath(path)).encode("utf-8")).hexdigest()[:16]


def natural_key(s: str):
    return [int(p) if p.isdigit() else p.casefold() for p in re.split(r"(\d+)", s)]


@dataclass
class Track:
    id: str
    path: str
    info: tags.Info
    lyrics: dict = field(default_factory=dict)   # sources.summary(): embedded kind, folder files, synced

    @property
    def folder(self) -> str:
        return os.path.dirname(self.path)

    def to_json(self) -> dict:
        i = self.info
        name = os.path.basename(self.path)
        return {"id": self.id, "path": self.path, "name": name, "folder": self.folder,
                "title": i.title or os.path.splitext(name)[0], "artist": i.artist, "album": i.album,
                "albumartist": i.albumartist, "track": i.track, "duration": round(i.duration or 0, 2),
                "format": formats.label(self.path), "native": formats.native(self.path),
                "dsd": formats.ext(self.path) in formats.DSD, "sample_rate": i.sample_rate, "bits": i.bits,
                "lyrics": self.lyrics, "error": i.error}


def track_from_json(row: dict) -> Track:
    """A song as it was listed last time (from the saved session), without reading the file again."""
    info = tags.Info(title=row.get("title", "") if row.get("title") != os.path.splitext(row.get("name", ""))[0] else "",
                     artist=row.get("artist", ""), album=row.get("album", ""), albumartist=row.get("albumartist", ""),
                     track=row.get("track", ""), duration=float(row.get("duration") or 0),
                     sample_rate=int(row.get("sample_rate") or 0), bits=int(row.get("bits") or 0))
    return Track(row["id"], row["path"], info, row.get("lyrics") or {})


def _hidden(name: str) -> bool:
    return name.startswith(".") or name.lower() in ("$recycle.bin", "system volume information", "@eadir")


def walk(paths: list[str], opts: dict, cancel: threading.Event | None = None):
    """Audio files under the given files and folders, in a natural order, with their folder's file names
    (to find lyric files beside them without listing the folder again). Yields (path, listing)."""
    fmts = opts.get("formats")              # None: every format; []: none
    sub = opts.get("include_subfolders", True)
    skip_hidden = opts.get("skip_hidden", True)
    for p in paths:
        if cancel is not None and cancel.is_set():
            return
        p = os.path.abspath(p)
        if os.path.isfile(p):
            if formats.is_audio(p, fmts):
                yield p, None
            continue
        if not os.path.isdir(p):
            continue
        for root, dirs, files in os.walk(p):
            if cancel is not None and cancel.is_set():
                return
            if skip_hidden:
                dirs[:] = [d for d in dirs if not _hidden(d)]
            dirs.sort(key=natural_key)
            if not sub:
                dirs[:] = []
            names = sorted(files, key=natural_key)
            for f in names:
                if skip_hidden and _hidden(f):
                    continue
                if formats.is_audio(f, fmts):
                    yield os.path.join(root, f), names


class Library:
    def __init__(self):
        self.tracks: dict[str, Track] = {}
        self.order: list[str] = []
        self._lock = threading.Lock()

    def read_track(self, path: str, opts: dict, listing: list[str] | None = None) -> Track:
        info = tags.read(path, with_lyrics=True)
        summ = {"embedded": "", "folder": 0, "synced": False}
        if opts.get("src_embedded", True) and info.embedded:
            from . import lyrics as lyr
            kinds = [lyr.parse(e.text).synced for e in info.embedded]
            summ["embedded"] = "synced" if any(kinds) else "plain"
            summ["synced"] = any(kinds)
        if opts.get("src_same_folder", True):
            files = sources.same_folder_files(path, info.title, loose=opts.get("same_folder_loose", True),
                                              txt=opts.get("same_folder_txt", False), listing=listing)
            summ["folder"] = len(files)
            summ["synced"] = summ["synced"] or any(f.lower().endswith(".lrc") for f in files)
        return Track(track_id(path), path, info, summ)

    def add(self, t: Track) -> bool:
        """False when the song was already in the list (it's updated)."""
        with self._lock:
            new = t.id not in self.tracks
            self.tracks[t.id] = t
            if new:
                self.order.append(t.id)
            return new

    def get(self, tid: str) -> Track | None:
        return self.tracks.get(tid)

    def clear(self) -> None:
        with self._lock:
            self.tracks.clear()
            self.order.clear()

    def remove(self, ids: list[str]) -> None:
        with self._lock:
            for i in ids:
                self.tracks.pop(i, None)
            self.order = [i for i in self.order if i in self.tracks]

    def rows(self) -> list[dict]:
        return [self.tracks[i].to_json() for i in self.order if i in self.tracks]

    # the list is kept between runs (session.json), so the app opens where you left off
    def save(self, path: str) -> None:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"rows": self.rows()}, fh, ensure_ascii=False)
        os.replace(tmp, path)

    def load(self, path: str) -> int:
        try:
            with open(path, encoding="utf-8") as fh:
                rows = json.load(fh).get("rows") or []
        except (OSError, ValueError, AttributeError):
            return 0
        n = 0
        for r in rows:
            try:
                if os.path.exists(r["path"]):
                    self.add(track_from_json(r))
                    n += 1
            except (KeyError, TypeError, ValueError):
                continue
        return n
