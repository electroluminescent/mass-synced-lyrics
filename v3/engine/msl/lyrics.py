"""Lyrics as data: parse LRC (with enhanced word times), ID3 SYLT and plain text into one model.

A Lyrics object is a list of Lines. A synced line has a start time; its end is the next line's start (an empty
line in the LRC is a gap, so the line before it ends there). Words have times when the source had them
(enhanced LRC <mm:ss.xx>, or SYLT with one entry per word).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

TS = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
WORD_TS = re.compile(r"<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>")
TAG = re.compile(r"^\[([a-zA-Z#]+):(.*)\]\s*$")
LAST_LINE = 5.0          # an end for the last line when the song's length isn't known


def _secs(m: re.Match) -> float:
    mm, ss, frac = m.group(1), m.group(2), m.group(3) or "0"
    return int(mm) * 60 + int(ss) + int(frac) / (10 ** len(frac))


@dataclass
class Word:
    start: float | None
    text: str

    def to_json(self):
        return [None if self.start is None else round(self.start, 3), self.text]


@dataclass
class Line:
    start: float | None
    text: str
    words: list[Word] = field(default_factory=list)
    end: float | None = None

    def to_json(self) -> dict:
        d = {"start": None if self.start is None else round(self.start, 3),
             "end": None if self.end is None else round(self.end, 3), "text": self.text}
        if self.words and any(w.start is not None for w in self.words):
            d["words"] = [w.to_json() for w in self.words]
        return d


@dataclass
class Lyrics:
    lines: list[Line]
    tags: dict = field(default_factory=dict)
    synced: bool = False
    words: bool = False          # word times present

    def to_json(self) -> dict:
        return {"synced": self.synced, "words": self.words, "tags": self.tags,
                "lines": [ln.to_json() for ln in self.lines]}

    def text_lines(self) -> list[str]:
        return [ln.text for ln in self.lines]


def decode_bytes(data: bytes) -> str:
    """Text of a lyric file: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252."""
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", "replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")


def parse(text: str | None, duration: float | None = None) -> Lyrics:
    """LRC (synced, possibly with word times) or plain text."""
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    tags: dict = {}
    timed: list[tuple[float, int, str]] = []        # (time, order, body)
    plain: list[str] = []
    order = 0
    for raw in text.split("\n"):
        line = raw.strip()
        m = TAG.match(line)
        if m and not TS.match(line):
            tags[m.group(1).lower()] = m.group(2).strip()
            continue
        stamps = []
        pos = 0
        while True:
            m = TS.match(line, pos)
            if not m:
                break
            stamps.append(_secs(m))
            pos = m.end()
        if stamps:
            body = line[pos:].strip()
            for t in stamps:                         # [00:10.00][00:40.00]Chorus: the same line twice
                timed.append((t, order, body))
                order += 1
        elif line:
            plain.append(line)
    if not timed:
        lines = [Line(None, _strip_word_tags(p)) for p in plain]
        return Lyrics(lines, tags, synced=False)
    offset = 0.0
    try:
        offset = int(tags.get("offset", "0")) / 1000.0  # [offset:+500]: lyrics 0.5 s earlier
    except ValueError:
        pass
    timed.sort(key=lambda x: (x[0], x[1]))
    lines = []
    for t, _, body in timed:
        start = max(0.0, t - offset)
        words = _words(body, offset)
        lines.append(Line(start, _strip_word_tags(body), words))
    _set_ends(lines, duration)
    has_words = any(any(w.start is not None for w in ln.words) for ln in lines)
    return Lyrics(lines, tags, True, has_words)           # empty lines stay: they are the gaps


def _strip_word_tags(body: str) -> str:
    return re.sub(r"\s{2,}", " ", WORD_TS.sub("", body)).strip()


def _words(body: str, offset: float) -> list[Word]:
    """Enhanced LRC: <00:12.00>Paper <00:12.50>boats. Words before the first tag have no time of their own. A tag
    with no word after it (<00:13.10> at the end, or before the next tag) is where the singing stops: an empty word."""
    if not WORD_TS.search(body):
        return []
    out: list[Word] = []
    pos, t = 0, None

    def take(chunk):
        nonlocal t
        words = chunk.split()
        if not words and t is not None:
            out.append(Word(t, ""))
        for w in words:
            out.append(Word(t, w))
            t = None                                 # only the first word after a tag takes its time
        t = None

    for m in WORD_TS.finditer(body):
        take(body[pos:m.start()])
        t = max(0.0, _secs(m) - offset)
        pos = m.end()
    take(body[pos:])
    return out


def _set_ends(lines: list[Line], duration: float | None) -> None:
    """A line ends where the next starts; an empty line is a gap (it ends the line before it)."""
    for i, ln in enumerate(lines):
        nxt = lines[i + 1].start if i + 1 < len(lines) else None
        if nxt is None:
            nxt = duration if duration and duration > (ln.start or 0) else (ln.start or 0) + LAST_LINE
        ln.end = nxt


def from_sylt(entries: list[tuple[str, int]], fmt: int = 2) -> Lyrics:
    """ID3 SYLT: [(text, time)], time in ms (format 2) or MPEG frames (format 1, not supported: skipped).
    Entries starting with a newline start a new line; others continue it (word by word)."""
    if fmt != 2 or not entries:
        return Lyrics([], {}, synced=False)
    lines: list[Line] = []
    for text, ms in sorted(entries, key=lambda e: e[1]):
        t = ms / 1000.0
        new_line = text.startswith(("\n", "\r")) or not lines
        piece = text.strip("\r\n")
        if new_line:
            lines.append(Line(t, piece.strip(), [Word(t, piece.strip())] if piece.strip() else []))
        else:
            ln = lines[-1]
            ln.text = (ln.text + piece).strip() if piece.startswith(" ") or not ln.text else ln.text + piece
            if piece.strip():
                ln.words.append(Word(t, piece.strip()))
    has_words = any(len(ln.words) > 1 for ln in lines)
    if not has_words:
        for ln in lines:
            ln.words = []
    _set_ends(lines, None)
    return Lyrics(lines, {}, synced=True, words=has_words)


def to_lrc(lyrics: Lyrics) -> str:
    """Back to LRC text (enhanced when there are word times)."""
    out = []
    for k, v in lyrics.tags.items():
        out.append(f"[{k}:{v}]")
    for ln in lyrics.lines:
        if ln.start is None:
            out.append(ln.text)
            continue
        if ln.words and any(w.start is not None for w in ln.words):
            body = " ".join((f"<{fmt_ts(w.start)}>" if w.start is not None else "") + w.text for w in ln.words)
        else:
            body = ln.text
        out.append(f"[{fmt_ts(ln.start)}]{body}")
    return "\n".join(out)


def fmt_ts(t: float) -> str:
    cs = int(round(max(0.0, t) * 100))
    return f"{cs // 6000:02d}:{(cs // 100) % 60:02d}.{cs % 100:02d}"


def set_duration(lyrics: Lyrics, duration: float | None) -> Lyrics:
    """Once the song's length is known, the last line ends with the song."""
    if lyrics.synced and lyrics.lines and duration:
        last = lyrics.lines[-1]
        if last.start is not None and duration > last.start:
            last.end = duration
    return lyrics
