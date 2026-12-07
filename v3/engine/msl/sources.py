"""Lyric sources: every version of a song's lyrics, wherever it comes from, as a Candidate.

Connected now:   in the file (embedded), lyric files in the same folder.
Planned:         online services, searched together like Feishin does (see ONLINE below and the notes in
                 the v3 README): each service answers a search with several results; all of them are merged,
                 ranked by how well title and artist match (synced first), and each becomes a Candidate.
"""
from __future__ import annotations

import os
import re
import unicodedata
from dataclasses import dataclass

from . import lyrics as lyr
from .tags import Info

SOURCES = (
    # key, label, status — shown in the window; online ones follow the "Services to search" setting
    ("embedded", "In the file", "live"),
    ("folder", "Same folder", "live"),
    ("lrclib", "LRCLIB", "live"),
    ("netease", "NetEase", "live"),
    ("simpmusic", "SimpMusic", "planned"),
    ("genius", "Genius", "planned"),
)


@dataclass
class Candidate:
    key: str             # unique per song: "embedded:SYLT", "folder:Song.lrc", later "lrclib:123"
    source: str          # embedded | folder | lrclib | …
    label: str
    lyrics: lyr.Lyrics
    path: str = ""       # the file it came from (folder)
    detail: str = ""     # one line shown on hover
    fit: float | None = None    # found online: the share of its lines within 0.5 s of what was heard
    base: str = ""       # word-synced: the version it was made from

    def to_json(self) -> dict:
        return {"key": self.key, "source": self.source, "label": self.label, "path": self.path,
                "detail": self.detail, "fit": self.fit, "base": self.base, **self.lyrics.to_json()}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").casefold()
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w]+", " ", s).split())


def _core(stem: str) -> str:
    """The title part of a file name: "03 - Artist - Title" → "title", "03. Title" → "title"."""
    part = re.split(r"\s+-\s+|_-_", stem)[-1]
    part = re.sub(r"^\s*\d{1,3}(?:[\s._-]+|$)", "", part)
    return _norm(part)


def same_folder_files(song: str, title: str = "", *, loose: bool = True, txt: bool = False,
                      listing: list[str] | None = None) -> list[str]:
    """Lyric files beside the song: same name first (Song.lrc, Song.en.lrc), then (loose) by title."""
    folder, name = os.path.split(song)
    stem = os.path.splitext(name)[0]
    if listing is None:
        try:
            listing = os.listdir(folder or ".")
        except OSError:
            return []
    exts = {".lrc"} | ({".txt"} if txt else set())
    s_low = stem.casefold()
    exact, variants, by_title = [], [], []
    titles = {t for t in (_norm(title), _core(stem)) if len(t) >= 2}
    for f in sorted(listing):
        fs, fe = os.path.splitext(f)
        if fe.lower() not in exts:
            continue
        fl = fs.casefold()
        if fl == s_low:
            exact.append(f)
        elif fe.lower() == ".lrc" and fl.startswith(s_low + ".") and len(fl) - len(s_low) <= 8:
            variants.append(f)                    # Song.en.lrc, Song.ja-latn.lrc
        elif loose and fe.lower() == ".lrc" and titles and (_core(fs) in titles or _norm(fs) in titles):
            by_title.append(f)
    return [os.path.join(folder, f) for f in exact + variants + by_title]


def local_candidates(song: str, info: Info, opts: dict, listing: list[str] | None = None) -> list[Candidate]:
    """The versions found in the file and beside it, in that order."""
    out: list[Candidate] = []
    dur = info.duration or None
    if opts.get("src_embedded", True):
        seen = set()
        for e in info.embedded:
            parsed = lyr.parse(e.text, dur)
            sig = tuple(parsed.text_lines()), parsed.synced
            if not parsed.lines or sig in seen:   # USLT holding the same LRC as SYLT: shown once
                continue
            seen.add(sig)
            kind = "synced" if parsed.synced else "plain"
            out.append(Candidate("embedded:" + e.key, "embedded", f"In the file ({e.key.split(':')[0]})", parsed,
                                 path=song, detail=f"Stored in the file's {e.key} tag · {kind}"))
    if opts.get("src_same_folder", True):
        for p in same_folder_files(song, info.title, loose=opts.get("same_folder_loose", True),
                                   txt=opts.get("same_folder_txt", False), listing=listing):
            try:
                with open(p, "rb") as fh:
                    text = lyr.decode_bytes(fh.read(4_000_000))
            except OSError:
                continue
            parsed = lyr.parse(text, dur)
            if not parsed.lines:
                continue
            name = os.path.basename(p)
            out.append(Candidate("folder:" + name, "folder", name, parsed, path=p,
                                 detail=f"{name} in the song's folder · " + ("synced" if parsed.synced else "plain")))
    return out


def summary(cands: list[Candidate]) -> dict:
    """For the song list: which sources have lyrics, and whether any is synced."""
    return {"embedded": next((("synced" if c.lyrics.synced else "plain") for c in cands if c.source == "embedded"), ""),
            "folder": sum(1 for c in cands if c.source == "folder"),
            "synced": any(c.lyrics.synced for c in cands)}


# ---------------------------------------------------------------- online (planned)
# Each service will implement:
#   search(title, artist, album, duration) -> [Result(id, name, artist, album, duration, synced)]
#   get(id) -> LRC text
# All enabled services are searched at once; results are merged and ranked by fuzzy title/artist match
# (synced results first, then by score), and each result is fetched as its own Candidate.
ONLINE = {
    "lrclib": {"search": "https://lrclib.net/api/search?track_name=&artist_name=&album_name=  (or q=)",
               "get": "https://lrclib.net/api/get/{id}", "synced": True},
    "netease": {"search": "https://music.163.com/api/search/get?s=&type=1&limit=",
                "get": "https://music.163.com/api/song/lyric?id={id}&lv=-1&kv=-1&tv=-1", "synced": True},
    "simpmusic": {"search": "https://api-lyrics.simpmusic.org/v1/search?q=", "get": "…/v1/{videoId}",
                  "synced": True},
    "genius": {"search": "https://genius.com/api/search/song?q=", "get": "song page", "synced": False},
}
