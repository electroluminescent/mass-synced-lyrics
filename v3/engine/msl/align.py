"""Aligning the words heard to the sung letters (CTC forced alignment with wav2vec2, as WhisperX does).

Whisper hears the words well but times them loosely: its word times come from where its attention looked, so a
word often starts during the held note before it ("pay……" then "Like" at the breath) or ends after the next one
starts. wav2vec2 (trained to say which letter is sounding every 20 ms) is made to spell Whisper's words, in order,
along the vocals; the best path (Viterbi over the CTC trellis) gives each word the stretch where its letters are
sung. Each word may only be placed within `band` s of where Whisper heard it, so a word that's hard to make out
can't drift into a neighbouring line.

English only (the model is facebook/wav2vec2-base-960h, ONNX by Xenova, 378 MB, downloaded once); for other
languages the words keep Whisper's times.
"""
from __future__ import annotations

import json
import os
import re
import threading

REPO = "Xenova/wav2vec2-base-960h"
FILES = ["onnx/model.onnx", "vocab.json"]        # full precision: closer than the 8-bit one (measured)
SIZE_MB = 378
LANGUAGES = ("en",)
SR, HOP = 16000, 320                    # 16 kHz in, one letter guess each 20 ms out
_sess = None
_sess_lock = threading.Lock()


class Cancelled(Exception):
    pass


def model_dir(note=None, progress=None, cancel=None) -> str:
    """wav2vec2 on disk, downloaded the first time (with progress in MB)."""
    from huggingface_hub import snapshot_download

    from .heard import _folder_size, models_dir

    kw = dict(repo_id=REPO, cache_dir=models_dir(), allow_patterns=FILES)
    try:
        return snapshot_download(local_files_only=True, **kw)
    except Exception:
        pass
    if note:
        note(f"Aligner {SIZE_MB} MB")
    done = threading.Event()
    folder = os.path.join(models_dir(), "models--" + REPO.replace("/", "--"))

    def watch():
        while not done.wait(0.5):
            mb = _folder_size(folder) / 1e6
            if progress:
                progress(min(0.99, mb / SIZE_MB), f"Aligner {mb:.0f}/{SIZE_MB} MB")
    threading.Thread(target=watch, daemon=True).start()
    try:
        return snapshot_download(**kw)
    finally:
        done.set()


def _session(folder: str):
    global _sess
    import onnxruntime as ort

    with _sess_lock:
        if _sess is None or _sess[0] != folder:
            so = ort.SessionOptions()
            so.intra_op_num_threads = max(1, (os.cpu_count() or 4) - 1)
            _sess = (folder, ort.InferenceSession(os.path.join(folder, FILES[0]), so,
                                                  providers=["CPUExecutionProvider"]),
                     json.load(open(os.path.join(folder, "vocab.json"), encoding="utf-8")))
        return _sess[1], _sess[2]


def emissions(audio, folder: str, progress=None, cancel=None, chunk: float = 30.0, ctx: float = 2.0):
    """Log-probabilities of each letter, every 20 ms: (frames, 32). In 30 s pieces with 2 s either side."""
    import numpy as np

    sess, _ = _session(folder)
    n = len(audio)
    step, c = int(chunk * SR), int(ctx * SR)
    out = []
    for a in range(0, n, step):
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        lo, hi = max(0, a - c), min(n, a + step + c)
        x = audio[lo:hi].astype("float32")
        x = (x - x.mean()) / np.sqrt(x.var() + 1e-7)
        lg = sess.run(None, {"input_values": x[None]})[0][0]
        lg = lg - lg.max(1, keepdims=True)
        lp = lg - np.log(np.exp(lg).sum(1, keepdims=True))
        f0 = (a - lo) // HOP
        f1 = f0 + (min(n, a + step) - a) // HOP
        out.append(lp[f0:f1])
        if progress:
            progress(min(1.0, (a + step) / max(1, n)))
    return np.concatenate(out).astype("float32") if out else np.zeros((0, 32), "float32")


def _letters(word: str, vocab: dict) -> list[int]:
    t = re.sub(r"[^A-Z']", "", str(word).upper().replace("’", "'"))
    return [vocab[ch] for ch in t if ch in vocab]


MIN_SCORE = -8.0                        # a word whose letters average below this (log-probability) wasn't found


def _one_side_of_breaths(frames: list, spans: list | None, breath: float = 0.15) -> list:
    """A word's letters (frame numbers, in order) all on one side of any breath: a word is sung in one go, so
    when its letters straddle a pause in the singing (silent for `breath` s or more), the side with fewer letters
    was taken from a neighbouring word's held note and is let go (on a tie, the later side stays: Whisper's words
    run early)."""
    if not spans or len(frames) < 2:
        return frames
    import bisect
    starts = [a for a, _ in spans]

    def silent_between(t0, t1):
        i = bisect.bisect_right(starts, t0) - 1
        end = spans[i][1] if i >= 0 else t0          # where the singing at t0 stops
        while i + 1 < len(spans) and spans[i + 1][0] < t1 + 0.1:   # (a letter may lead its sound a little)
            if spans[i + 1][0] - max(end, t0) >= breath:
                return True
            i += 1
            end = max(end, spans[i][1])
        return False

    groups = [[frames[0]]]
    for f in frames[1:]:
        if silent_between(groups[-1][-1] * HOP / SR, f * HOP / SR):
            groups.append([f])
        else:
            groups[-1].append(f)
    if len(groups) == 1:
        return frames
    return max(reversed(groups), key=len)            # the most letters; the latest of equals


def align(words: list, lp, vocab: dict, band: float = 1.0, min_score: float = MIN_SCORE,
          early: float | None = None, spans: list | None = None) -> list:
    """Each word's [start, end] where its letters are sung, or None: a word with no letters to align, one whose
    letters weren't really heard where the path puts them (their log-probability averages below min_score), or
    when the words can't be fitted at all. Viterbi over the CTC trellis, blanks between letters, a word separator
    between words; each word's letters only within `band` s of Whisper's times."""
    import numpy as np

    T = lp.shape[0]
    seq, owner = [], []
    for k, w in enumerate(words):
        ts = _letters(w[2], vocab)
        if not ts:
            continue
        if seq:
            seq.append(vocab["|"])
            owner.append(-1)
        seq += ts
        owner += [k] * len(ts)
    res = [None] * len(words)
    if not seq or T == 0:
        return res
    S = 2 * len(seq) + 1
    lab = np.zeros(S, int)
    lab[1::2] = seq
    own = np.full(S, -1)
    own[1::2] = owner
    lo = np.zeros(S, int)
    hi = np.full(S, T)
    for s in range(1, S, 2):
        if own[s] >= 0:
            w = words[own[s]]
            lo[s] = max(0, int((w[0] - (band if early is None else early)) * SR / HOP))
            hi[s] = min(T, int((w[1] + band) * SR / HOP) + 1)
    NEG = -1e9
    skip = np.zeros(S, bool)
    skip[3::2] = lab[3::2] != lab[1:-2:2]            # two different letters may follow without a blank
    dp = np.full(S, NEG)
    dp[0] = lp[0, 0]
    if lo[1] <= 0:
        dp[1] = lp[0, lab[1]]
    back = np.zeros((T, S), np.int8)
    idx = np.arange(S)
    ninf1, ninf2 = np.array([NEG]), np.array([NEG, NEG])
    for t in range(1, T):
        cand = np.stack([dp, np.concatenate([ninf1, dp[:-1]]),
                         np.where(skip, np.concatenate([ninf2, dp[:-2]]), NEG)])
        choice = cand.argmax(0)
        dp = np.where((t >= lo) & (t < hi), cand[choice, idx] + lp[t, lab], NEG)
        back[t] = choice
    s = S - 1 if dp[S - 1] >= dp[S - 2] else S - 2
    if dp[s] <= NEG / 2:
        return res                                   # no path within the bands
    frames, score = {}, {}                           # each word's letters: the frame each starts on
    seen = set()
    for t in range(T - 1, -1, -1):
        if s % 2 == 1 and own[s] >= 0:
            k = int(own[s])
            score.setdefault(k, {})
            score[k][s] = max(score[k].get(s, NEG), float(lp[t, lab[s]]))   # each letter at its surest frame
            frames.setdefault(k, {})[s] = t          # (walking back: ends on the letter's first frame)
            if (k, s) not in seen:
                seen.add((k, s))
                frames[k].setdefault(("end", s), t)
        s -= int(back[t, s])
    for k in frames:
        if sum(score[k].values()) / len(score[k]) < min_score:
            continue
        starts_ = sorted(v for key, v in frames[k].items() if not isinstance(key, tuple))
        ends = {frames[k][key[1]]: v for key, v in frames[k].items() if isinstance(key, tuple)}
        kept = _one_side_of_breaths(starts_, spans)
        res[k] = [round(kept[0] * HOP / SR, 3), round((ends.get(kept[-1], kept[-1]) + 1) * HOP / SR, 3)]
    return res


VOWEL_LEAD = 0.06       # a word starting on a vowel is sounding a little before its letter is recognised
STRETCH_BACK = 0.4      # how far before its first letter a word may start, when it opens a sung stretch
STRETCH_PAUSE = 0.15    # … that comes after a pause at least this long


def _refine_starts(out: list, times: list, spans: list | None) -> None:
    """Where the letters are recognised is a little after where the word starts to sound:
    - the first word of a sung stretch (after a pause) starts when the singing starts, if that's within
      STRETCH_BACK s before its first letter and the word before isn't in the stretch too;
    - a word starting on a vowel starts VOWEL_LEAD s earlier (not before the word before's last letter)."""
    import bisect
    starts = [a for a, _ in spans or []]
    for k, w in enumerate(out):
        if times[k] is None:
            continue
        if spans:
            i = bisect.bisect_right(starts, w[0] + 0.02) - 1
            if i >= 0:
                a = spans[i][0]
                opens = (a <= w[0] + 0.02 and w[0] - a <= STRETCH_BACK
                         and (i == 0 or a - spans[i - 1][1] >= STRETCH_PAUSE)
                         and not (k and out[k - 1][0] >= a - 0.02))
                if opens:
                    w[0] = round(min(w[0], a), 3)
        if re.match(r"[aeiou]", re.sub(r"[^a-z]", "", str(w[2]).lower())[:1] or "x"):
            floor = times[k - 1][1] if k and times[k - 1] else w[0] - VOWEL_LEAD
            w[0] = round(max(floor, min(w[0], times[k][0] - VOWEL_LEAD)), 3)
        if k and out[k - 1][1] > w[0]:
            out[k - 1][1] = w[0]


def aligned_words(words: list, spans: list | None, times: list) -> list:
    """Whisper's words with the aligned times. A word's letters are short; it lasts until the singing stops or
    the next word starts. Words that couldn't be aligned keep Whisper's times, fitted between their neighbours;
    their letters weren't found in the vocals, so they count as not heard (confidence 0: dimmed, and left out by
    Confident from)."""
    out = [list(w) for w in words]
    for w, t in zip(out, times):
        if t:
            w[0], w[1] = t
        elif len(w) > 3:
            w[3] = 0.0
    _refine_starts(out, times, spans)
    import bisect
    starts = [a for a, _ in spans or []]
    for k, w in enumerate(out):
        nxt = out[k + 1][0] if k + 1 < len(out) else w[1] + 2.0
        end = w[1]
        if spans:
            i = bisect.bisect_right(starts, end - 0.02) - 1
            if i >= 0 and spans[i][1] > end:
                end = spans[i][1] + 0.03             # held until the singing stops …
        w[1] = round(max(w[1], min(end, nxt)), 3)    # … or the next word starts
        if k and out[k - 1][1] > w[0]:
            out[k - 1][1] = w[0]
    return out
