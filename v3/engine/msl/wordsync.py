"""Word-synced lyrics: a found version's words and lines, timed word by word from the song.

A version found online has the right words and roughly the right line times; the words interpreted from the
song have accurate times but not always the right words. Each of the version's words is placed by:
  1. its interpreted twin: the version's words and the words heard are matched by their text, in order; a match
     is kept only if it falls near the line's own time (not a repeated chorus elsewhere);
  2. the sung letters: the version's own words are aligned to the vocals (the same aligner that times the
     interpreted words), each within a band around where step 1 (or, unmatched, its share of the line) puts it;
  3. failing both, its place between its neighbours.
Time here is sung time: where the vocals are singing (the voiced stretches; else the words heard). A version with
a long silence in a line (an instrumental the found lyrics don't mark) has its words spread over the singing, not
the silence, and each line ends where its singing ends (a gap, kept as an empty line, until the next one), so the
words heard decide the ends as well as the starts.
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


class Sung:
    """Sung time: the stretches where singing is heard, and positions measured along them only."""

    def __init__(self, spans: list | None, heard_words: list):
        src = [list(x) for x in spans] if spans else [[w[0], w[1]] for w in heard_words]
        src.sort()
        merged = []
        for a, b in src:
            if b <= a:
                b = a + 0.05
            if merged and a - merged[-1][1] < 0.3:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        self.iv = merged
        self.cum = [0.0]
        for a, b in merged:
            self.cum.append(self.cum[-1] + (b - a))

    def at(self, t: float) -> float:
        """Sung seconds before t."""
        import bisect
        i = bisect.bisect_right([a for a, _ in self.iv], t) - 1
        if i < 0:
            return 0.0
        a, b = self.iv[i]
        return self.cum[i] + min(t, b) - a

    def time(self, c: float) -> float:
        """The time when c sung seconds have gone by."""
        import bisect
        i = max(0, min(len(self.iv) - 1, bisect.bisect_right(self.cum, c) - 1))
        a, b = self.iv[i]
        return min(b, a + (c - self.cum[i]))

    def between(self, t0: float, t1: float, f: float) -> float:
        """The point a fraction f of the way from t0 to t1, counting sung time only (plain time if none is sung)."""
        c0, c1 = self.at(t0), self.at(t1)
        if not self.iv or c1 - c0 < 0.2:
            return t0 + (t1 - t0) * f
        return max(t0, min(t1, self.time(c0 + (c1 - c0) * f)))

    def end_after(self, t: float, limit: float) -> float:
        """Where the singing going on at t (or starting just after it) stops; no later than limit."""
        for a, b in self.iv:
            if b >= t - 0.05 and a <= t + 0.3:
                return min(limit, b)
            if a > t + 0.3:
                break
        return min(limit, t + 0.5)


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
    sung = Sung(spans, hw)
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

    # each line's end: where the singing of its last word heard stops (else as long as its words take), never past
    # the next line
    for li, ln in enumerate(lines):
        nxt = lines[li + 1].start + shift[li + 1] if li + 1 < len(lines) else ends[li] + shift[li] + 10
        last = max((twin[k] for k, (i, _) in enumerate(tokens) if i == li and k in twin), default=None)
        if last is not None:
            ends[li] = sung.end_after(last, nxt) - shift[li]
        else:
            ends[li] = min(ends[li], nxt - shift[li])

    # where each word is expected: its twin, else its share (of the sung time) between the twins around it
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
            guess[k] = sung.between(t0, t1, w_before / w_all) if t1 > t0 else t0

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
            start[k] = sung.between(start[a], start[b], (k - a) / (b - a))
        else:
            start[k] = guess[k]
    for k in range(1, len(tokens)):
        start[k] = max(start[k], start[k - 1] + 0.02)

    out_lines = []
    for li, ln in enumerate(lines):
        ws = [lyr.Word(round(start[k], 3), t) for k, (i, t) in enumerate(tokens) if i == li]
        out_lines.append(lyr.Line(ws[0].start, ln.text, ws))
    # each line ends where its singing ends: a silence before the next line is a gap (an empty line, as LRC has it)
    with_gaps = []
    for li, ln in enumerate(out_lines):
        nxt = out_lines[li + 1].start if li + 1 < len(out_lines) else (duration or ln.words[-1].start + 4.0)
        end = max(ln.words[-1].start + 0.25, sung.end_after(ln.words[-1].start, nxt) + 0.05)
        with_gaps.append(ln)
        if nxt - end >= 1.0:
            with_gaps.append(lyr.Line(round(end, 3), "", []))
    out_lines = with_gaps
    lyr._set_ends(out_lines, duration)
    stats = {"words": len(tokens), "twins": len(twin), "letters": sum(1 for t in times if t is not None)}
    return lyr.Lyrics(out_lines, {}, synced=True, words=True), stats
