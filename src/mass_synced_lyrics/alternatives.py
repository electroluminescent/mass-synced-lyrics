"""Alternative lyrics: several versions of a song's synced lyrics (like Feishin offers), each shown as its own
timeline in the player and offered as a choice, ranked by how well they line up with the song.

Ranking, best first:
  - with what the GPU heard (any earlier alignment of the song): how many of the lyric words were heard being
    sung, and how close each line's time is to when its first word was heard;
  - otherwise: how well the lyrics fit the recording (Fit) and how well the names match (Match)."""
from __future__ import annotations

import statistics
from dataclasses import asdict, dataclass

from . import fit as fitmod
from . import lrc as lrcmod
from .names import primary_artist, similarity
from .providers import _loose_title, match_confidence

MAX_ALTS = 10


@dataclass
class Alt:
    key: str                     # "lrclib:<id>"
    label: str
    text: str
    source: str = "lrclib"
    length: float = 0.0          # the length of the version the lyrics were timed for
    match: float = 0.0           # names (and length) match, 0–100
    fit: float | None = None     # fit to this recording, 0–100
    heard: float | None = None   # % of lyric words the GPU heard being sung (None: not aligned yet)
    offset: float | None = None  # typical distance (s) between a line's time and when it was heard
    score: float = 0.0

    def to_dict(self) -> dict:
        return asdict(self)

    def scores(self) -> str:
        parts = []
        if self.heard is not None:
            parts.append(f"heard {self.heard:.0f}%" + (f" ±{self.offset:.1f}s" if self.offset is not None else ""))
        if self.fit is not None:
            parts.append(f"fit {self.fit:.0f}%")
        parts.append(f"match {self.match:.0f}%")
        return " · ".join(parts)


def search_records(client, meta) -> list[dict]:
    """LRCLIB records with synced lyrics for this song (a few searches), without duplicates."""
    title, artist = meta.title or "", meta.artist or ""
    if not title:
        return []
    pa = primary_artist(artist)
    loose = _loose_title(title)
    queries = [(title, artist)]
    if pa and pa != artist:
        queries.append((title, pa))
    if loose and loose != title:
        queries.append((loose, pa or artist))
    seen, out = set(), []
    for t, a in queries:
        for rec in client.search(t, a):
            rid = rec.get("id")
            if rid in seen or not rec.get("syncedLyrics") or not lrcmod.is_synced(rec.get("syncedLyrics") or ""):
                continue
            seen.add(rid)
            out.append(rec)
    return out


def match_score(rec: dict, meta, duration: float | None) -> float:
    ts = similarity(meta.title, rec.get("trackName") or rec.get("name"))
    ars = max(similarity(meta.artist, rec.get("artistName")),
              similarity(primary_artist(meta.artist), primary_artist(rec.get("artistName"))))
    exact = ts >= 98 and ars >= 98 and (not meta.album or similarity(meta.album, rec.get("albumName")) >= 90)
    base = 100.0 if exact else min(95.0, (ts + ars) / 2)
    return match_confidence(base, duration, rec.get("duration"))


def heard_score(text: str, transcript) -> tuple[float | None, float | None]:
    """(% of lyric words heard being sung, typical line-start error in seconds) against a GPU transcript."""
    from .ai_align import _tokens, lyric_lines, match_transcript

    if not transcript:
        return None, None
    items = lyric_lines(text)
    if len(items) < 2:
        return None, None
    bodies = [b for _, b in items]
    total = sum(len(_tokens(b)) for b in bodies)
    if not total:
        return None, None
    heard = match_transcript(bodies, transcript)
    got = sum(len(h) for h in heard)
    errs = [abs(h[0][1] - t) for (t, _), h in zip(items, heard) if h and h[0][0] == 0]
    return round(100.0 * got / total, 1), (round(statistics.median(errs), 2) if errs else None)


def rank(alts: list[Alt]) -> list[Alt]:
    for a in alts:
        if a.heard is not None:
            off = min(5.0, a.offset) if a.offset is not None else 2.0
            a.score = 1000 + a.heard - 8.0 * off + 0.1 * (a.fit or 0)
        else:
            a.score = 0.6 * (a.fit if a.fit is not None else 50.0) + 0.4 * a.match
    alts.sort(key=lambda a: -a.score)
    return alts


def pull(client, meta, duration: float | None, n: int, peaks=None, transcript=None, exclude=()) -> list[Alt]:
    """Up to n versions of the song's synced lyrics from LRCLIB, best aligned first. `exclude`: lyrics already
    offered (the found ones), left out."""
    n = max(0, min(MAX_ALTS, int(n)))
    if not n:
        return []
    alts: list[Alt] = []
    for rec in search_records(client, meta):
        text = lrcmod.clean_text(rec["syncedLyrics"])
        if any(e and lrcmod.same_lyrics(e, text) for e in exclude) or \
                any(lrcmod.same_lyrics(a.text, text) for a in alts):
            continue
        length = float(rec.get("duration") or 0)
        diff = (length - duration) if duration and length else 0.0
        album = f" [{rec.get('albumName')}]" if rec.get("albumName") else ""
        a = Alt(f"lrclib:{rec.get('id')}", f"LRCLIB #{rec.get('id')}: {rec.get('artistName')} – "
                f"{rec.get('trackName')}{album} ({diff:+.1f}s)", text, "lrclib", length, match_score(rec, meta, duration))
        a.fit = fitmod.fit_score(text, duration, length or None, peaks)[0]
        a.heard, a.offset = heard_score(text, transcript)
        alts.append(a)
    return rank(alts)[:n]


def rerank(alts: list[Alt], transcript) -> list[Alt]:
    """Score again against what the GPU heard (after the song was aligned)."""
    for a in alts:
        a.heard, a.offset = heard_score(a.text, transcript)
    return rank(alts)


def from_dicts(rows) -> list[Alt]:
    out = []
    for d in rows or []:
        try:
            out.append(Alt(**{k: d[k] for k in Alt.__dataclass_fields__ if k in d}))
        except TypeError:
            continue
    return out
