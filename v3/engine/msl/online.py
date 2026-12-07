"""Synced lyrics from online services, searched together (like Feishin): every service's results are merged,
ranked by how well they match the song, and the best few become versions (Candidates), each its own timeline.

Services (Settings ▸ Online lookup ▸ Services to search):
  lrclib   https://lrclib.net/api/search: synced LRC in the search results themselves; the most synced lyrics.
  netease  NetEase Cloud Music: search, then each song's LRC; many Asian songs. Its credit lines
           ("作词 : …") are left out.
Ranking: title and artist (fuzzy; a remix, live or edit the song isn't is marked down), and the length: a result
more than 8 s longer or shorter than the song is another recording and left out; the closer the better.
Copies of the same lyrics (LRCLIB holds many) count once. What was found is kept per song, so opening it again
shows the same versions without searching.
"""
from __future__ import annotations

import difflib
import json
import os
import re
import threading
import time
import unicodedata
import urllib.parse
import urllib.request

from . import cache_root, user_agent
from . import lyrics as lyr
from .sources import Candidate

SERVICES = {"lrclib": "LRCLIB", "netease": "NetEase"}
MAX_LENGTH_DIFF = 8.0            # seconds
TIMEOUT = 20
_last: dict[str, float] = {}
_last_lock = threading.Lock()


class Cancelled(Exception):
    pass


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").casefold()
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w]+", " ", s).split())


_VERSION_WORDS = ("remix", "live", "edit", "acoustic", "instrumental", "karaoke", "demo", "version", "mix",
                  "remaster", "cover", "sped up", "slowed", "extended")


def _core_title(t: str) -> str:
    """The title without what's in brackets or after " - " (versions, features)."""
    t = re.sub(r"[\(\[].*?[\)\]]", " ", t or "")
    t = re.split(r"\s+-\s+", t)[0]
    t = re.sub(r"\b(feat|ft)\.?\s.*$", " ", t, flags=re.I)
    return _norm(t)


def _artists(a: str) -> set[str]:
    return {x for x in (_norm(p) for p in re.split(r"[,;&/]|\bfeat\.?|\bft\.?|\band\b|\bx\b", a or "", flags=re.I)) if x}


def match_score(title: str, artist: str, duration: float, r_title: str, r_artist: str, r_duration: float) -> float:
    """0–1: how well a result matches the song (None-like 0 when it's another recording)."""
    if duration and r_duration and abs(duration - r_duration) > MAX_LENGTH_DIFF:
        return 0.0
    t = difflib.SequenceMatcher(None, _core_title(title), _core_title(r_title)).ratio()
    mine, theirs = _artists(artist), _artists(r_artist)
    if mine and theirs:
        a = max(difflib.SequenceMatcher(None, x, y).ratio() for x in mine for y in theirs)
    else:
        a = 0.5
    s = 0.6 * t + 0.3 * a
    if duration and r_duration:
        s += 0.1 * max(0.0, 1 - abs(duration - r_duration) / MAX_LENGTH_DIFF)
    else:
        s += 0.03
    low_r, low_t = (r_title or "").lower(), (title or "").lower()
    if any(w in low_r and w not in low_t for w in _VERSION_WORDS):
        s -= 0.25                                   # a remix, live take, edit… the song isn't
    return max(0.0, min(1.0, s))


def _get(service: str, url: str, rpm: int, cancel=None, headers: dict | None = None):
    if cancel is not None and cancel.is_set():
        raise Cancelled()
    gap = 60.0 / max(1, rpm)
    with _last_lock:
        wait = _last.get(service, 0) + gap - time.monotonic()
        _last[service] = time.monotonic() + max(0.0, wait)
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": user_agent(), **(headers or {})})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.load(r)


_CREDIT = re.compile(r"^\s*(作词|作曲|编曲|制作人|制作|混音|母带|和声|吉他|贝斯|鼓|录音|监制|出品|OP|SP|"
                     r"Lyrics?|Lyricist|Composer|Composed|Written|Arrange[dr]?|Producer|Produced)\b.{0,40}[:：]",
                     re.I)


def _clean_lrc(text: str) -> str:
    out = []
    for line in (text or "").splitlines():
        body = re.sub(r"^(\s*\[[^\]]*\])+", "", line)
        if _CREDIT.match(body):
            continue
        out.append(line)
    return "\n".join(out)


def _lrclib(title, artist, album, duration, rpm, cancel):
    q = {"track_name": title, "artist_name": artist}
    res = _get("lrclib", "https://lrclib.net/api/search?" + urllib.parse.urlencode(q), rpm, cancel)
    if not res:
        res = _get("lrclib", "https://lrclib.net/api/search?" + urllib.parse.urlencode({"q": f"{title} {artist}"}),
                   rpm, cancel)
    for r in res or []:
        if r.get("syncedLyrics") and not r.get("instrumental"):
            yield {"id": str(r["id"]), "title": r.get("trackName", ""), "artist": r.get("artistName", ""),
                   "album": r.get("albumName") or "", "duration": float(r.get("duration") or 0),
                   "text": lambda r=r: r["syncedLyrics"]}


def _netease(title, artist, album, duration, rpm, cancel):
    hdr = {"Referer": "https://music.163.com/"}
    s = _get("netease", "https://music.163.com/api/search/get?" +
             urllib.parse.urlencode({"s": f"{title} {artist}", "type": 1, "limit": 12}), rpm, cancel, hdr)
    for x in ((s or {}).get("result") or {}).get("songs") or []:
        def text(x=x):
            ly = _get("netease", f"https://music.163.com/api/song/lyric?id={x['id']}&lv=-1&kv=-1&tv=-1",
                      rpm, cancel, hdr)
            return _clean_lrc(((ly or {}).get("lrc") or {}).get("lyric") or "")
        yield {"id": str(x["id"]), "title": x.get("name", ""), "artist": ", ".join(a.get("name", "") for a in x.get("artists") or []),
               "album": (x.get("album") or {}).get("name") or "", "duration": float(x.get("duration") or 0) / 1000,
               "text": text}


_SEARCH = {"lrclib": _lrclib, "netease": _netease}


def _fmt(sec: float) -> str:
    return f"{int(sec // 60)}:{int(sec % 60):02d}" if sec else "?"


def find(title: str, artist: str, album: str, duration: float, *, services=("lrclib",), limit: int = 5,
         rpm: int = 80, cancel: threading.Event | None = None, progress=None, log=None) -> list[Candidate]:
    """The best `limit` synced versions across `services`, best first."""
    prog = progress or (lambda _f, _t=None: None)
    found, errors = [], []
    lock = threading.Lock()
    services = [s for s in services if s in _SEARCH]

    def search(svc):
        try:
            for r in _SEARCH[svc](title, artist, album, duration, rpm, cancel):
                sc = match_score(title, artist, duration, r["title"], r["artist"], r["duration"])
                if sc >= 0.5:
                    with lock:
                        found.append((sc, svc, r))
        except Cancelled:
            pass
        except Exception as e:                       # one service down doesn't stop the others
            errors.append(f"{SERVICES.get(svc, svc)}: {type(e).__name__}: {str(e)[:120]}")

    prog(0.05, "Searching " + ", ".join(SERVICES.get(s, s) for s in services))
    threads = [threading.Thread(target=search, args=(s,), daemon=True) for s in services]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    if cancel is not None and cancel.is_set():
        raise Cancelled()
    for e in errors:
        if log:
            log("Looking for synced lyrics: " + e)
    found.sort(key=lambda x: -x[0])
    out, seen = [], set()
    for n, (sc, svc, r) in enumerate(found):
        if len(out) >= limit:
            break
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        prog(0.2 + 0.8 * len(out) / max(1, limit), f"Fetching {len(out) + 1} of {limit}")
        try:
            text = r["text"]()
        except Exception as e:
            if log:
                log(f"Looking for synced lyrics: {SERVICES[svc]} {r['id']}: {type(e).__name__}")
            continue
        parsed = lyr.parse(text, duration or None)
        if not parsed.synced or not parsed.lines:
            continue
        sig = tuple(x.strip().lower() for x in parsed.text_lines() if x.strip())
        if not sig or sig in seen:                   # the same lyrics again (LRCLIB holds many copies)
            continue
        seen.add(sig)
        name = SERVICES[svc]
        out.append(Candidate(
            f"{svc}:{r['id']}", svc, f"{name}: {r['album'] or r['title']}", parsed,
            detail=f"{name} · {r['artist']} – {r['title']}" + (f" ({r['album']})" if r['album'] else "") +
                   f" · {_fmt(r['duration'])} · {round(sc * 100)}% match" + (" · word timing" if parsed.words else "")))
    prog(1.0, f"{len(out)} found")
    return out


# ---------------------------------------------------------------- against what was heard
def agreement(cand: Candidate, heard_words: list) -> dict | None:
    """How well a version's timing fits the words interpreted from the song: its lines' first words are found
    among the words heard (by their text, in order) and each line's time is compared with when its first word was
    heard. {"lines": matched lines, "close": share within 0.5 s, "offset": median difference (s)}; None when too
    few lines can be compared."""
    lines = [ln for ln in cand.lyrics.lines if ln.start is not None and ln.text.strip()]
    if len(lines) < 3 or len(heard_words) < 10:
        return None
    hw = [_norm(w[2]) for w in heard_words]
    seq, first = [], []
    for ln in lines:
        ws = [_norm(x) for x in ln.text.split() if _norm(x)]
        if not ws:
            continue
        first.append((len(seq), ln.start))
        seq += ws
    sm = difflib.SequenceMatcher(None, hw, seq, autojunk=False)
    at = {}
    for blk in sm.get_matching_blocks():
        for k in range(blk.size):
            at[blk.b + k] = blk.a + k
    diffs = [heard_words[at[i]][0] - t for i, t in first if i in at]
    if len(diffs) < 3:
        return None
    import statistics
    return {"lines": len(diffs), "close": round(sum(abs(d) <= 0.5 for d in diffs) / len(diffs), 3),
            "offset": round(statistics.median(diffs), 3)}


def rank_by_heard(cands: list[Candidate], heard_words: list) -> list[Candidate]:
    """The versions best fitting what was heard first (the share of lines within 0.5 s); each says how it fits."""
    scored = []
    for n, c in enumerate(cands):
        a = agreement(c, heard_words)
        if a:
            c.detail = re.sub(r" · fits what was heard: .*$", "", c.detail) + \
                f" · fits what was heard: {round(a['close'] * 100)}% of {a['lines']} lines within 0.5 s" + \
                (f", {'late' if a['offset'] < 0 else 'early'} by {abs(a['offset']):.2f} s" if abs(a["offset"]) >= 0.1 else "")
            c.label = f"{SERVICES.get(c.source, c.source)} {round(a['close'] * 100)}%"   # short: the timeline's label
            c.fit = a["close"]
        scored.append((-(a["close"] if a else -1), n, c))
    return [c for _, _, c in sorted(scored, key=lambda x: (x[0], x[1]))]


# ---------------------------------------------------------------- kept per song
def _cache_path(path: str) -> str:
    from .decode import signature
    return os.path.join(cache_root(), "online", signature(path) + ".json")


def save(path: str, cands: list[Candidate]) -> None:
    p = _cache_path(path)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    data = [{"key": c.key, "source": c.source, "label": c.label, "detail": c.detail, "fit": c.fit, "base": c.base,
             "text": lyr.to_lrc(c.lyrics)} for c in cands]
    with open(p, "w", encoding="utf-8") as fh:
        json.dump({"made": time.time(), "versions": data}, fh, ensure_ascii=False)


def cached(path: str, duration: float | None = None) -> list[Candidate]:
    try:
        with open(_cache_path(path), encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return []
    out = []
    for d in data.get("versions", []):
        parsed = lyr.parse(d.get("text", ""), duration)
        if parsed.lines:
            out.append(Candidate(d["key"], d["source"], d["label"], parsed, detail=d.get("detail", ""),
                                 fit=d.get("fit"), base=d.get("base", "")))
    return out


def keep_word_synced(path: str, found: list[Candidate]) -> list[Candidate]:
    """Searching again: the new versions, and the word-synced one made before (its own work) after them."""
    return found + [c for c in cached(path) if c.source == "wordsync"]


def put_word_synced(path: str, cand: Candidate) -> None:
    """The song's word-synced version (one per song): replaces the one made before."""
    save(path, [c for c in cached(path) if c.source != "wordsync"] + [cand])
