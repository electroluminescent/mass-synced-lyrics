"""How close the interpreted words are to a song's own timed lyrics: python tools/timing_eval.py SONG [SONG …]

For each song that's been interpreted in the app (its result in the cache) and has timed lyrics (word-timed
<mm:ss.xx> or line-timed [mm:ss.xx], in its tags or a .lrc beside it), the words heard are matched to the lyrics
by their text, and each word-timing method is scored on how far its starts are from the lyrics' times:
within 0.15 s / 0.3 s, and how many are more than 1 s off. Line-timed lyrics score each line's first word.
"""
from __future__ import annotations

import difflib
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from msl import heard  # noqa: E402

norm = lambda t: re.sub(r"[^a-z0-9']", "", str(t).lower().replace("’", "'"))  # noqa: E731


def timed_lyrics(path: str) -> tuple[list, bool]:
    """[(seconds, word)], word_timed. From a .lrc beside the song, else its tags."""
    text = ""
    lrc = os.path.splitext(path)[0] + ".lrc"
    if os.path.exists(lrc):
        text = open(lrc, encoding="utf-8", errors="ignore").read()
    if not re.search(r"\[\d+:\d", text):
        import mutagen
        m = mutagen.File(path)
        for k in (m.tags.keys() if m and m.tags else []):
            if str(k).lower() in ("lyrics", "unsyncedlyrics", "syncedlyrics") or str(k).startswith("USLT"):
                v = m.tags[k]
                text = str(v[0] if isinstance(v, list) else getattr(v, "text", v))
                break
    words = [(int(a) * 60 + float(b), w.strip()) for a, b, w in re.findall(r"<(\d+):(\d+\.\d+)>([^<\[\n]+)", text)]
    if words:
        return words, True
    out = []
    for line in text.splitlines():
        body = re.sub(r"\[[^\]]*\]", "", line).split()
        for a, b in re.findall(r"\[(\d+):(\d+(?:\.\d+)?)\]", line):
            if body:
                out.append((int(a) * 60 + float(b), body[0]))
    return sorted(out), False


def score(words: list, ref: list) -> np.ndarray:
    a, b = [norm(w[2]) for w in words], [norm(t) for _, t in ref]
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    return np.array([words[blk.a + k][0] - ref[blk.b + k][0]
                     for blk in sm.get_matching_blocks() for k in range(blk.size)])


def main(paths: list[str]) -> None:
    for path in paths:
        got = heard.cached(path)
        ref, word_timed = timed_lyrics(path)
        print(os.path.basename(path), f"({len(ref)} {'words' if word_timed else 'lines'} timed)")
        if not got or not ref:
            print("   needs an interpretation and timed lyrics")
            continue
        if got.get("aligned_v") != heard.ALIGNED_VERSION and heard.can_align(got):
            got = heard.align_result(path, got)
        for timing in ("whisper", "onsets", "align"):
            e = score(heard.timed(got, timing, True)["words"], ref)
            if not word_timed:
                e = e[np.abs(e - np.median(e)) < 5] - np.median(e)      # a line-timed file's own offset
            ab = np.abs(e)
            print(f"   {timing:8s} matched {len(e):3d}  median {np.median(ab):.2f} s  ≤0.15 s {np.mean(ab <= .15):5.1%}"
                  f"  ≤0.3 s {np.mean(ab <= .3):5.1%}  >1 s {int(np.sum(ab > 1))}")


if __name__ == "__main__":
    main(sys.argv[1:])
