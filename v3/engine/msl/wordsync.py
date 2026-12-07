"""Word-synced lyrics: a found version's words and lines, timed word by word from the song.

A version found online has the right words and roughly the right line times; the words interpreted from the
song have accurate times but not always the right words. Each of the version's words is placed by:
  1. its interpreted twin: the version's words and the words heard are matched by their text, in order; a match
     is kept only if it falls near the line's own time (not a repeated chorus elsewhere);
  2. the sung letters: the version's own words are aligned to the vocals (the same aligner that times the
     interpreted words), each within a band around where step 1 (or, unmatched, its share of the line) puts it;
  3. failing both, its place between its neighbours.
Each line then starts with its first word. The result is an enhanced (word-timed) LRC.
"""
from __future__ import annotations

import difflib
import re

from . import align
from . import lyrics as lyr

LINE_SLACK = 1.5          # an interpreted twin may be this far outside its line's time
BAND = 0.6                # how far the letters may be from where steps 1/3 put a word


def _norm(t: str) -> str:
    return re.sub(r"[^a-z0-9']", "", str(t).lower().replace("’", "'"))


def _weight(t: str) -> float:
    return max(1, len(_norm(t)))


def word_sync(found: lyr.Lyrics, heard_words: list, lp=None, vocab: dict | None = None,
              spans: list | None = None, duration: float | None = None) -> tuple[lyr.Lyrics, dict]:
    """(word-timed Lyrics, {"words", "twins", "letters"}) for a synced version."""
    lines = [ln for ln in found.lines if ln.start is not None and ln.text.strip()]
    tokens = []                                  # (line index, text)
    for i, ln in enumerate(lines):
        for t in ln.text.split():
            tokens.append((i, t))
    if not tokens:
        return found, {"words": 0, "twins": 0, "letters": 0}
    ends = [lines[i + 1].start if i + 1 < len(lines) else (ln.end or ln.start + 4.0) for i, ln in enumerate(lines)]
    # a line followed by an instrumental doesn't last until the next line: about as long as its words take
    ends = [min(e, ln.start + 2.0 + 0.8 * len(ln.text.split())) for ln, e in zip(lines, ends)]

    # 1. interpreted twins
    hw = [w for w in heard_words if (w[3] if len(w) > 3 else 1) > 0]
    sm = difflib.SequenceMatcher(None, [_norm(t) for _, t in tokens], [_norm(w[2]) for w in hw], autojunk=False)
    twin: dict[int, float] = {}
    for blk in sm.get_matching_blocks():
        for k in range(blk.size):
            ti, t = blk.a + k, hw[blk.b + k][0]
            li = tokens[ti][0]
            if lines[li].start - LINE_SLACK <= t <= ends[li] + LINE_SLACK:
                twin[ti] = t

    # how far off the version's own times are, line by line: from its words that have twins (a line without any
    # takes the shift of the lines around it), so a version that runs early or late is moved back into place
    shift = [None] * len(lines)
    for li in range(len(lines)):
        idx = [k for k, (i, _) in enumerate(tokens) if i == li]
        first = next(((p, k) for p, k in enumerate(idx) if k in twin), None)   # the earliest word heard in it
        if first is not None and first[0] <= 3:
            shift[li] = twin[first[1]] - (lines[li].start + 0.35 * first[0])
    have = [li for li in range(len(lines)) if shift[li] is not None]
    for li in range(len(lines)):
        if shift[li] is None:
            a = max((j for j in have if j < li), default=None)
            b = min((j for j in have if j > li), default=None)
            near = [shift[j] for j in (a, b) if j is not None and abs(lines[j].start - lines[li].start) < 30]
            shift[li] = sum(near) / len(near) if near else 0.0

    # where each word is expected: its twin, else its share of the line between the twins around it
    guess = [0.0] * len(tokens)
    for li, ln0 in enumerate(lines):
        ln = lyr.Line(ln0.start + shift[li], ln0.text)
        idx = [k for k, (i, _) in enumerate(tokens) if i == li]
        anchors = [(-1, ln.start)] + [(k, twin[k]) for k in idx if k in twin] + [(len(tokens), ends[li] + shift[li])]
        for k in idx:
            if k in twin:
                guess[k] = twin[k]
                continue
            a = max((x for x in anchors if x[0] < k), key=lambda x: x[0])
            b = min((x for x in anchors if x[0] > k), key=lambda x: x[0])
            span_idx = [j for j in idx if a[0] < j < b[0]] or [k]
            w_before = sum(_weight(tokens[j][1]) for j in span_idx if j < k)
            w_all = sum(_weight(tokens[j][1]) for j in span_idx) or 1
            t0 = a[1] if a[0] >= 0 else ln.start
            t1 = b[1] if b[0] < len(tokens) else ends[li] + shift[li]
            guess[k] = t0 + (t1 - t0) * (w_before / w_all) if t1 > t0 else t0

    # 2. the sung letters
    times = [None] * len(tokens)
    if lp is not None and vocab:
        def until(k):        # where a word may end: the next word, but no further than a long sung word lasts
            nxt = guess[k + 1] if k + 1 < len(tokens) else guess[k] + 2.0
            return max(guess[k] + 0.1, min(nxt, guess[k] + 0.6 + 0.25 * _weight(tokens[k][1])))
        pseudo = [[guess[k], until(k), t, 1.0] for k, (_, t) in enumerate(tokens)]
        times = align.align(pseudo, lp, vocab, band=BAND, spans=spans)
        placed = align.aligned_words(pseudo, spans, times)     # starts refined (stretch openings, vowels)
        for k, t in enumerate(times):
            if t is not None:
                times[k] = placed[k][0]

    # 3. the rest between their neighbours; then in order
    start = [times[k] if times[k] is not None else None for k in range(len(tokens))]
    for k in range(len(tokens)):
        if start[k] is None and k in twin:
            start[k] = twin[k]
    known = [k for k in range(len(tokens)) if start[k] is not None]
    for k in range(len(tokens)):
        if start[k] is not None:
            continue
        a = max((j for j in known if j < k), default=None)
        b = min((j for j in known if j > k), default=None)
        if a is not None and b is not None and start[b] > start[a]:
            start[k] = start[a] + (start[b] - start[a]) * (k - a) / (b - a)
        else:
            start[k] = guess[k]
    for k in range(1, len(tokens)):
        start[k] = max(start[k], start[k - 1] + 0.02)

    out_lines = []
    for li, ln in enumerate(lines):
        ws = [lyr.Word(round(start[k], 3), t) for k, (i, t) in enumerate(tokens) if i == li]
        out_lines.append(lyr.Line(ws[0].start, ln.text, ws))
    lyr._set_ends(out_lines, duration)
    stats = {"words": len(tokens), "twins": len(twin), "letters": sum(1 for t in times if t is not None)}
    return lyr.Lyrics(out_lines, {}, synced=True, words=True), stats
