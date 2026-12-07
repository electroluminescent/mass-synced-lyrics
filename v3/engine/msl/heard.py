"""Extracting lyrics from the music: speech recognition (faster-whisper) writes down the words sung, each with
its start, end and how sure it is (0–1). That's the Heard timeline. It runs on the CPU; a GPU only makes it
faster (Settings ▸ Extracting lyrics ▸ Run on), and it doesn't need the GPU alignment add-on.

By default it listens to the vocals alone (vocals.py separates them first): far fewer misheard words, and
tighter timing than from the whole mix.

Word timing, switchable without listening again (Settings ▸ Extracting lyrics ▸ Word timing):
  whisper   Whisper's own word times (from where its attention falls; often a little early or late)
  onsets    Whisper's words, each start moved to the nearest place where a sung sound starts (an onset in the
            vocals' spectrum), when there's one close by
Gaps (Settings ▸ Interpreting lyrics ▸ Gaps where the singing stops), from the vocals only: Whisper gives each word
until the next one starts, so its words touch even across a breath. Where the vocals are quiet (voiced(): their
loudness 10 ms at a time against the song's loud singing), a word's end is pulled back to where the singing
stops, and its start forward to where it starts, leaving the gaps that are sung.
What was heard (the words and Whisper's times), the onsets and the voiced stretches are kept per file, model and
source, so changing the timing method or the gaps only re-times them.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time

from . import cache_root
from .decode import Cancelled, signature

SAMPLE_RATE = 16000
MODEL_SIZES_MB = {"tiny": 75, "base": 145, "small": 485, "medium": 1530, "distil-large-v3": 1510,
                  "large-v3-turbo": 1620, "large-v3": 3090}
TIMINGS = ("align", "onsets", "whisper")
VOICED_VERSION = 2                  # how voiced() finds the singing; results kept with another are worked out again


def available(load: bool = False) -> tuple[bool, str]:
    """Whether speech recognition is there. Without load, only looked up (cheap: the app starts faster)."""
    try:
        if not load:
            import importlib.util
            if importlib.util.find_spec("faster_whisper") is None:
                raise ModuleNotFoundError("No module named 'faster_whisper'")
            return True, ""
        import faster_whisper  # noqa: F401
        return True, ""
    except Exception as e:                       # not installed, or a broken native library
        return False, f"Speech recognition isn't installed (faster-whisper: {type(e).__name__}: {e})."


def _dir(sub: str) -> str:
    d = os.path.join(cache_root(), sub)
    os.makedirs(d, exist_ok=True)
    return d


def models_dir() -> str:
    return _dir("models")


def _cache_path(path: str, model: str, source: str) -> str:
    return os.path.join(_dir("heard"), f"{signature(path)}-{model}-{source}.json")


def cached(path: str, model: str | None = None, source: str | None = None) -> dict | None:
    """What was heard in this file before (this model and source; else the newest there is)."""
    try:
        if model and source:
            with open(_cache_path(path, model, source), encoding="utf-8") as fh:
                return json.load(fh)
        sig = signature(path)
        d = _dir("heard")
        files = sorted((f for f in os.listdir(d) if f.startswith(sig + "-")),
                       key=lambda f: os.path.getmtime(os.path.join(d, f)), reverse=True)
        if files:
            with open(os.path.join(d, files[0]), encoding="utf-8") as fh:
                return json.load(fh)
    except (OSError, ValueError):
        pass
    return None


def load_audio(path: str):
    """Mono float32 at 16 kHz (what the recogniser listens to), for any format including DSD."""
    import av
    import numpy as np

    chunks = []
    with av.open(path) as src:
        stream = next(s for s in src.streams if s.type == "audio")
        res = av.AudioResampler(format="flt", layout="mono", rate=SAMPLE_RATE)
        for frame in src.decode(stream):
            for fr in res.resample(frame):
                chunks.append(fr.to_ndarray().reshape(-1))
        for fr in res.resample(None):
            chunks.append(fr.to_ndarray().reshape(-1))
    return np.concatenate(chunks) if chunks else np.zeros(0, dtype="float32")


# ---------------------------------------------------------------- word timing
def onsets(audio, rate: int = SAMPLE_RATE) -> list[list[float]]:
    """Where sung sounds start: peaks of spectral flux (300 Hz–5 kHz) at 10 ms steps. [[time, strength 0–1]]"""
    import numpy as np

    hop, n = rate // 100, 512
    if len(audio) < n * 2:
        return []
    frames = 1 + (len(audio) - n) // hop
    idx = np.arange(n)[None, :] + hop * np.arange(frames)[:, None]
    win = np.hanning(n).astype("float32")
    mag = np.abs(np.fft.rfft(audio[idx] * win, axis=1))
    lo, hi = int(300 * n / rate), int(5000 * n / rate)
    logm = np.log1p(mag[:, lo:hi] * 10)
    flux = np.maximum(0, np.diff(logm, axis=0)).sum(axis=1)
    flux = np.concatenate([[0], flux])
    if flux.max() <= 0:
        return []
    k = 15                                                  # local threshold over ±150 ms
    pad = np.pad(flux, k, mode="edge")
    local = np.array([np.median(pad[i:i + 2 * k + 1]) for i in range(len(flux))])
    thr = local + 0.5 * flux.std()
    peaks = [i for i in range(1, len(flux) - 1)
             if flux[i] > thr[i] and flux[i] >= flux[i - 1] and flux[i] >= flux[i + 1]]
    top = max(flux[i] for i in peaks) if peaks else 1
    return [[round(i * hop / rate, 3), round(float(flux[i] / top), 3)] for i in peaks]


def snap_to_onsets(words: list, ons: list, before: float = 0.30, after: float = 0.20) -> list:
    """Each word's start moved to the strongest close onset (nearer counts more), keeping the words in order."""
    out = [list(w) for w in words]
    if not ons:
        return out
    times = [o[0] for o in ons]
    import bisect
    for k, w in enumerate(out):
        s, e = w[0], w[1]
        a, b = bisect.bisect_left(times, s - before), bisect.bisect_right(times, s + after)
        best, score = None, 0.0
        for o in ons[a:b]:
            sc = o[1] * (1 - abs(o[0] - s) / (before + after))
            if sc > score:
                best, score = o[0], sc
        if best is None:
            continue
        lo = out[k - 1][0] + 0.05 if k else 0.0
        hi = e - 0.05
        if lo <= best <= hi:
            w[0] = round(best, 3)
            if k and out[k - 1][1] > w[0]:
                out[k - 1][1] = w[0]
    return out


def voiced(audio, rate: int = SAMPLE_RATE) -> list[list[float]]:
    """Where the (separated) vocals are singing: [[start, end]] in seconds. Loudness in 10 ms steps (30 ms windows):
    singing is within 13 dB of the loudest singing around it (±0.75 s), so a breath or a pause shows even with the
    reverb that separation leaves; short dips (consonants) are bridged and blips dropped."""
    import numpy as np

    hop = rate // 100
    frames = len(audio) // hop
    if frames < 10:
        return []
    e = (audio[:frames * hop].astype("float32").reshape(frames, hop) ** 2).mean(axis=1)
    e = np.convolve(e, np.ones(3, dtype="float32") / 3, mode="same")           # 30 ms windows
    db = 10 * np.log10(e + 1e-10)
    loud, floor = np.percentile(db, 95), np.percentile(db, 10)
    if loud - floor < 12:                        # no clear singing against silence: nothing to say
        return []
    k = 75
    local = np.lib.stride_tricks.sliding_window_view(np.pad(db, k, mode="edge"), 2 * k + 1).max(axis=1)
    on = db > np.maximum(local - 13.0, floor + 0.25 * (loud - floor))
    runs, start = [], None
    for i, v in enumerate(on):
        if v and start is None:
            start = i
        elif not v and start is not None:
            runs.append([start, i])
            start = None
    if start is not None:
        runs.append([start, frames])
    merged = []
    for a, b in runs:
        if merged and a - merged[-1][1] <= 8:    # dips up to 80 ms: one sung stretch
            merged[-1][1] = b
        else:
            merged.append([a, b])
    return [[round(a * hop / rate, 2), round(b * hop / rate, 2)] for a, b in merged if b - a >= 4]


def _pieces(spans: list, starts: list, s: float, e: float) -> list:
    """The sung stretches under [s, e]: (start, end) clipped to it, and the whole stretch's (start, end)."""
    import bisect
    i = max(0, bisect.bisect_right(starts, s) - 1)
    out = []
    while i < len(spans) and spans[i][0] < e:
        a, b = spans[i]
        if b > s:
            out.append((max(a, s), min(b, e), a, b))
        i += 1
    return out


_I_WORD = re.compile(r"^I('|’|$)")


def starts_line(w: list, prev: list | None) -> bool:
    """Whisper writes lyrics as lines: a capital (other than I, I'm…), the end of a sentence before it, or a new
    segment starts one (the same as the list's lines)."""
    if prev is None:
        return True
    if len(w) > 4 and len(prev) > 4 and w[4] != prev[4]:
        return True
    if re.search(r"[.?!][\"”’)]*$", str(prev[2])):
        return True
    first = str(w[2]).lstrip("\"“‘(¿¡")
    return bool(first[:1].isupper() and not _I_WORD.match(first))


def line_starts_after_breath(words: list, spans: list, keep: float = 0.03, pause: float = 0.1,
                             reach: float = 0.5) -> list:
    """The first word of a line, timed by Whisper inside the held last note of the line before (Whisper moves on
    to the next word too soon when a note is held: "pay……" then "Like" at the breath): when a line starts in the
    middle of a sung stretch and there's a breath soon after (within the word or `reach` s after it), the line
    starts after the breath and the word before holds its note up to it. Later words that now overlap move on."""
    import bisect
    out = [list(w) for w in words]
    starts = [a for a, _ in spans]
    for k in range(1, len(out)):
        w, prev = out[k], out[k - 1]
        if not starts_line(w, prev):
            continue
        i = bisect.bisect_right(starts, w[0]) - 1
        if i < 0 or i + 1 >= len(spans):
            continue
        a, b = spans[i]
        if not (a < w[0] - 0.05 and w[0] < b):
            continue                                 # not in the middle of a sung stretch
        g1 = spans[i + 1][0]
        if g1 - b < pause or g1 > w[1] + reach:
            continue
        prev[1] = round(max(prev[1], b + keep), 3)
        w[0] = round(g1 - keep, 3)
        w[1] = round(max(w[1], w[0] + 0.12), 3)      # its end (where the next word starts) was right
        for j in range(k + 1, len(out)):             # the words after move on where they now overlap
            if out[j][0] >= out[j - 1][1]:
                break
            d = out[j][1] - out[j][0]
            out[j][0] = out[j - 1][1]
            out[j][1] = round(max(out[j][1], out[j][0] + min(d, 0.12)), 3)
    return out


def trim_to_voice(words: list, spans: list, lead: float = 0.12, tail: float = 0.10, keep: float = 0.03,
                  pause: float = 0.15, split: bool = True) -> list:
    """Each word kept to where it's sung.
    - Whisper's words touch, and where a word reaches over a pause (`pause` s or more) one side of it is usually
      its neighbour's: the held end of the word before (Whisper starts the next word too early, e.g. "I" during
      the end of a held "hurricane"), or the start of the word after (it ends a word too late). A side whose
      sung stretch lies mostly outside the word belongs to that neighbour: the word gives it back and keeps the
      other side (the side before first). When both sides are the word's, it's a breath inside it.
    - Then a start in silence for more than `lead` moves to where the singing starts, and an end in silence for
      more than `tail` moves back to where it stops (`keep` s of each edge stays).
    A word with no singing under it keeps its times."""
    out = [list(w) for w in words]
    if not spans:
        return out
    starts = [a for a, _ in spans]
    touch = 0.05
    for k, w in enumerate(out if split else []):
        p = _pieces(spans, starts, w[0], w[1])
        if len(p) < 2:
            continue
        size, n = max((p[m + 1][0] - p[m][1], m) for m in range(len(p) - 1))
        if size < pause:
            continue
        g0, g1 = p[n][1], p[n + 1][0]
        # how much of the first / last stretch is sung outside the word (before it / after it)
        out_before = max(0.0, w[0] - p[0][2])
        out_after = max(0.0, p[-1][3] - w[1])
        not_mine_before = out_before > p[0][1] - p[0][0]
        not_mine_after = out_after > p[-1][1] - p[-1][0]
        if not_mine_before:                  # the held end of the word before (checked first: Whisper often
            keep_after = True                # starts the word after a held note too early)
        elif not_mine_after:                 # the start of the word after
            keep_after = False
        else:
            continue                         # both sides are the word's: a breath inside it
        nxt = out[k + 1] if k + 1 < len(out) else None
        prv = out[k - 1] if k else None
        if keep_after:
            if prv is not None and w[0] - prv[1] < touch:
                prv[1] = round(max(g0 + keep, prv[0] + 0.06), 3)    # the word before ends at the pause …
            w[0] = round(min(g1 - keep, w[1] - 0.06), 3)             # … and this one starts after it
        else:
            if nxt is not None and nxt[0] - w[1] < touch:
                nxt[0] = round(min(g1 - keep, nxt[1] - 0.06), 3)     # the word after starts after the pause …
            w[1] = round(max(g0 + keep, w[0] + 0.06), 3)             # … and this one ends at it
    for w in out:
        s, e = w[0], w[1]
        p = _pieces(spans, starts, s, e)
        if not p:
            continue
        first, last = p[0][0], p[-1][1]
        if first - s > lead:
            s = max(w[0], first - keep)
        if e - last > tail:
            e = min(w[1], last + keep)
        if e - s >= 0.06:
            w[0], w[1] = round(s, 3), round(e, 3)
    return out


def retime(words: list, timing: str, ons: list, spans: list | None) -> list:
    """Whisper's words → their times: first the pauses sorted out (on Whisper's own boundaries, before snapping
    can move them), then the starts snapped to sung sounds, then the edges kept to the singing again."""
    words = [list(w) for w in words]
    if spans:
        words = trim_to_voice(line_starts_after_breath(words, spans), spans)
    if timing == "onsets":
        words = snap_to_onsets(words, ons)
        if spans:
            words = trim_to_voice(words, spans, split=False)
    return words


# What Whisper says over music with no words in it: it was trained on subtitled videos, so silence or an
# instrumental often comes out as a subtitler's sign-off. A segment saying only one of these, that stands alone
# (2 s or more from any other word) or that Whisper wasn't sure of, is left out.
HALLUCINATIONS = ("thank you", "thanks", "thank you very much", "thank you so much", "thanks for watching",
                  "thank you for watching", "thanks for listening", "thank you for listening", "please subscribe",
                  "subscribe", "bye", "bye bye", "you", "music", "applause", "laughter", "the end",
                  "see you next time", "i'll see you next time")
HALLUCINATION_PREFIXES = ("subtitles by", "transcription by", "transcribed by", "translated by", "captions by",
                          "subtitled by", "amara org", "www ")


def _phrase(ws: list) -> str:
    """The words as plain lower-case text: "Thank you." → "thank you"."""
    return " ".join(" ".join(re.sub(r"[^a-z0-9' ]", " ", str(w[2]).lower()).split()) for w in ws).strip()


def drop_hallucinations(words: list) -> tuple[list, int]:
    """Whisper's words without its known sign-offs heard in music (see HALLUCINATIONS). Returns (words, dropped)."""
    if not words:
        return words, 0
    groups, cur = [], [0]
    for k in range(1, len(words)):
        same = (words[k][4] == words[k - 1][4]) if len(words[k]) > 4 and len(words[k - 1]) > 4 else \
            words[k][0] - words[k - 1][1] < 1.0
        if same:
            cur.append(k)
        else:
            groups.append(cur)
            cur = [k]
    groups.append(cur)
    drop = set()
    for g in groups:
        text = " ".join(_phrase([words[k]]) for k in g).strip()
        if not (text in HALLUCINATIONS or text.startswith(HALLUCINATION_PREFIXES)):
            continue
        before = words[g[0] - 1][1] if g[0] else -1e9
        after = words[g[-1] + 1][0] if g[-1] + 1 < len(words) else 1e9
        alone = words[g[0]][0] - before >= 2.0 and after - words[g[-1]][1] >= 2.0
        unsure = min(float(words[k][3]) for k in g) < 0.5
        if alone or unsure:
            drop.update(g)
    return [w for k, w in enumerate(words) if k not in drop], len(drop)


def can_align(result: dict) -> bool:
    from . import align
    return (result.get("language") or "") in align.LANGUAGES


def timed(result: dict, timing: str, gaps: bool = True) -> dict:
    """The words heard, timed by the chosen method (from what was kept: no listening again). Aligned to the sung
    letters needs the alignment done (align_result); until then (or for another language) the words are snapped to
    sung sounds, and align_needed says whether aligning would help."""
    from . import align
    raw = result.get("raw") or result.get("words") or []
    aligned = result.get("aligned")
    if aligned and len(aligned) == len(raw):
        keep = set(id(w) for w in drop_hallucinations(raw)[0])
        aligned = [t for w, t in zip(raw, aligned) if id(w) in keep]
        raw = [w for w in raw if id(w) in keep]
    else:
        raw = drop_hallucinations(raw)[0]
    spans = result.get("voiced") if gaps else None
    need = False
    if timing == "align" and aligned and result.get("aligned_v") == ALIGNED_VERSION:
        words = align.aligned_words(raw, result.get("voiced"), aligned)
        if spans:
            words = trim_to_voice(words, spans, split=False)
        used = "align"
    else:
        need = timing == "align" and can_align(result) and result.get("aligned_v") != ALIGNED_VERSION
        used = "onsets" if timing == "align" else timing
        words = retime(raw, used, result.get("onsets") or [], spans)
    keep = ("raw", "onsets", "voiced", "voiced_v", "aligned", "aligned_v")
    return {**{k: v for k, v in result.items() if k not in keep}, "words": words, "timing": used,
            "chosen_timing": timing, "align_needed": need, "gaps": bool(gaps and result.get("voiced"))}


def _letters_path(path: str, result: dict) -> str:
    return _cache_path(path, result.get("model", ""), result.get("source", "vocals"))[:-5] + "-letters.npy"


def letter_probs(path: str, result: dict, *, progress=None, cancel=None):
    """The aligner's letter log-probabilities for the song (kept beside the result; worked out if missing) and its
    vocabulary: (array (frames, 32), {letter: id})."""
    import numpy as np

    from . import align, vocals
    prog = progress or (lambda _f, _t=None: None)
    folder = align.model_dir(cancel=cancel, progress=lambda f, t: prog(0.1 * f, t))
    _, vocab = align._session(folder)
    p = _letters_path(path, result)
    try:
        return np.load(p).astype("float32"), vocab
    except (OSError, ValueError):
        pass
    src = vocals.cached(path) if result.get("source") == "vocals" else path
    if not src:
        raise RuntimeError("Isolate the vocals first.")
    prog(0.1, "Reading audio")
    try:
        lp = align.emissions(load_audio(src), folder, cancel=cancel,
                             progress=lambda f: prog(0.1 + 0.9 * f, f"Letters {f * 100:.0f}%"))
    except align.Cancelled:
        raise Cancelled()
    try:
        np.save(p, lp.astype("float16"))
    except OSError:
        pass
    return lp, vocab


ALIGNED_VERSION = 2          # 2: the full-precision aligner


def align_result(path: str, result: dict, *, progress=None, note=None, cancel=None, log=None) -> dict:
    """Align the words heard to the sung letters (once; kept with the result). progress(fraction, text)."""
    from . import align, vocals

    if not can_align(result) or not result.get("raw"):
        return result
    say = note or (lambda _t: None)
    prog = progress or (lambda _f, _t=None: None)
    folder = align.model_dir(note=say, cancel=cancel, progress=lambda f, t: prog(0.1 * f, t))
    src = vocals.cached(path) if result.get("source") == "vocals" else path
    if not src:
        return result
    say("Reading audio")
    audio = load_audio(src)
    say("Aligning 0%")
    try:
        lp = align.emissions(audio, folder, cancel=cancel,
                             progress=lambda f: prog(0.1 + 0.85 * f, f"Aligning {f * 100:.0f}%"))
    except align.Cancelled:
        raise Cancelled()
    _, vocab = align._session(folder)
    try:
        import numpy as np
        np.save(_letters_path(path, result), lp.astype("float16"))      # kept: word-syncing found lyrics uses them
    except OSError:
        pass
    spans = result.get("voiced") if result.get("voiced_v") == VOICED_VERSION else None
    if result.get("source") == "vocals" and spans is None:
        spans = voiced(audio)
    times = align.align(result["raw"], lp, vocab, spans=spans)
    done = sum(1 for t in times if t)
    if log:
        log(f"Aligned {done} of {len(times)} words to the sung letters.")
    result = {**result, "aligned": times, "aligned_v": ALIGNED_VERSION}
    if result.get("source") == "vocals" and result.get("voiced_v") != VOICED_VERSION:
        result["voiced"], result["voiced_v"] = voiced(audio), VOICED_VERSION
    try:
        with open(_cache_path(path, result.get("model", ""), result.get("source", "vocals")), "w",
                  encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
    except OSError:
        pass
    prog(1.0, "Aligned")
    return result


def add_voiced(path: str, result: dict) -> dict:
    """Older results from the vocals: work out where they're sung now (once) and keep it with them."""
    if result.get("voiced_v") == VOICED_VERSION or result.get("source") != "vocals":
        return result
    from . import vocals
    vp = vocals.cached(path)
    if not vp:
        return result
    result = {**result, "voiced": voiced(load_audio(vp)), "voiced_v": VOICED_VERSION}
    try:
        with open(_cache_path(path, result.get("model", ""), "vocals"), "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
    except OSError:
        pass
    return result


# ---------------------------------------------------------------- listening
_models: dict = {}
_models_lock = threading.Lock()


def _repo(model: str) -> str:
    try:
        from faster_whisper.utils import _MODELS
        return _MODELS.get(model, model)
    except Exception:
        return f"Systran/faster-whisper-{model}"


def _folder_size(path: str) -> int:
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def model_path(model: str, note=None, progress=None, cancel=None) -> str:
    """The speech model on disk, downloaded the first time (with progress in MB)."""
    from huggingface_hub import snapshot_download

    root = models_dir()
    repo = _repo(model)
    kw = dict(repo_id=repo, cache_dir=root,
              allow_patterns=["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"])
    try:
        return snapshot_download(local_files_only=True, **kw)
    except Exception:
        pass                                              # not downloaded yet
    size = MODEL_SIZES_MB.get(model, 500)
    if note:
        note(f"Model {size} MB")
    done = threading.Event()
    folder = os.path.join(root, "models--" + repo.replace("/", "--"))

    def watch():
        while not done.wait(0.5):
            mb = _folder_size(folder) / 1e6
            if progress:
                progress(min(0.99, mb / size), f"Model {mb:.0f}/{size} MB")
    threading.Thread(target=watch, daemon=True).start()
    try:
        return snapshot_download(**kw)
    finally:
        done.set()


def _model(name: str, device: str, path: str):
    from faster_whisper import WhisperModel

    key = (name, device)
    with _models_lock:
        if key not in _models:
            _models.clear()                      # one model in memory at a time
            compute = "float16" if device == "cuda" else "int8"
            _models[key] = WhisperModel(path, device=device, compute_type=compute,
                                        cpu_threads=max(1, (os.cpu_count() or 4) - 1))
        return _models[key]


def extract(path: str, *, model: str = "small", device: str = "auto", language: str = "", hint: str = "",
            source: str = "vocals", timing: str = "whisper", gaps: bool = True, progress=None, cancel: threading.Event | None = None,
            note=None, words_cb=None, log=None) -> dict:
    """Listen to the song. progress(fraction, text) over the whole job; words_cb(new words) as they're heard.
    Returns {"words", "raw", "onsets", "model", "device", "language", "source", "timing", "seconds"}."""
    ok, why = available(load=True)
    if not ok:
        raise RuntimeError(why)
    t0 = time.monotonic()
    say = note or (lambda _t: None)
    prog = progress or (lambda _f, _t=None: None)
    # the job's stages, as parts of one progress bar
    from . import gpu
    gpus = gpu.devices() if device in ("auto", "cuda") else 0
    if device == "cuda" and not gpus and log:
        log("No NVIDIA GPU was found for listening; using the CPU.")
    get_gpu = device == "cuda" and gpus > 0 and not gpu.ready()
    stages, at = {}, 0.0
    for name, share in (("vocals", 0.45 if source == "vocals" else 0.0), ("gpu", 0.1 if get_gpu else 0.0),
                        ("model", 0.05 if source == "vocals" else 0.1)):
        stages[name] = (at, at + share)
        at += share
    listen0 = at
    listen1 = 1.0 if timing != "align" else listen0 + (1 - listen0) * 0.75     # then aligning, if English

    audio_path = path
    if source == "vocals":
        from . import vocals
        if not vocals.cached(path):
            say("Vocals first")
            if log:
                log("Separating the vocals (first time for this song)…")
        a, b = stages["vocals"]
        audio_path = vocals.separate(path, cancel=cancel, note=say,
                                     progress=lambda f: prog(a + (b - a) * f, f"Vocals {f * 100:.0f}%"))
    say("Reading audio")
    audio = load_audio(audio_path)
    duration = len(audio) / SAMPLE_RATE if len(audio) else 0.0
    ons = onsets(audio)
    spans = voiced(audio) if source == "vocals" else []

    if get_gpu:
        a, b = stages["gpu"]
        if log:
            log("Downloading NVIDIA's CUDA libraries for the GPU (once, about 1.2 GB)…")
        try:
            gpu.install(note=say, cancel=cancel, progress=lambda f, t: prog(a + (b - a) * f, t))
        except gpu.Cancelled:
            raise Cancelled()
        except Exception as e:
            if log:
                log(f"NVIDIA's CUDA libraries couldn't be downloaded ({type(e).__name__}: {str(e)[:160]}); using the CPU.")
    a, b = stages["model"]
    mpath = model_path(model, note=say, cancel=cancel, progress=lambda f, t: prog(a + (b - a) * f, t))
    use_gpu = gpus > 0 and gpu.ready() and device in ("auto", "cuda")
    devices = ["cuda", "cpu"] if use_gpu else ["cpu"]
    if use_gpu:
        gpu.activate()
    last_error = None
    for dev in devices:
        try:
            say(f"Loading {model} ({dev.upper()})")
            m = _model(model, dev, mpath)
            say(f"Listening ({dev.upper()})")
            prog(listen0, "Listening 0%")
            segments, info = m.transcribe(audio, language=language or None, word_timestamps=True,
                                          initial_prompt=(hint[:900] or None), vad_filter=False,
                                          condition_on_previous_text=False, beam_size=5)
            words = []
            for seg_no, seg in enumerate(segments):
                if cancel is not None and cancel.is_set():
                    raise Cancelled()
                new = []
                for w in seg.words or []:
                    text = (w.word or "").strip()
                    if text:
                        new.append([round(w.start, 3), round(w.end, 3), text, round(float(w.probability), 3),
                                    seg_no])                 # the segment: Whisper's lines (lines in the list)
                words += new
                if new and words_cb:
                    words_cb(retime(new, timing, ons, spans if gaps else None))
                if duration:
                    f = min(1.0, seg.end / duration)
                    prog(listen0 + (listen1 - listen0) * f, f"Listening {f * 100:.0f}% · {len(words)} words")
            result = {"raw": words, "onsets": ons, "voiced": spans, "voiced_v": VOICED_VERSION, "model": model, "device": dev, "source": source,
                      "language": getattr(info, "language", ""), "seconds": round(time.monotonic() - t0, 1),
                      "made": time.time()}
            with open(_cache_path(path, model, source), "w", encoding="utf-8") as fh:
                json.dump(result, fh, ensure_ascii=False)
            if timing == "align" and can_align(result):
                try:
                    result = align_result(path, result, note=say, cancel=cancel, log=log,
                                          progress=lambda f, t=None: prog(listen1 + (1 - listen1) * f, t))
                except Cancelled:
                    raise
                except Exception as e:          # the words heard are kept; they're timed as snapped instead
                    if log:
                        log(f"The words couldn't be aligned to the sung letters ({type(e).__name__}: {str(e)[:160]}).")
            return timed(result, timing, gaps)
        except Cancelled:
            raise
        except Exception as e:                   # e.g. no CUDA libraries: try the CPU next
            last_error = e
            if dev == "cuda" and len(devices) > 1:
                with _models_lock:
                    _models.clear()
                if log:
                    log(f"The GPU couldn't be used for listening ({type(e).__name__}: {str(e)[:160]}); using the CPU.")
                if words_cb:
                    words_cb(None)               # start the streamed words again
                continue
            raise
    raise RuntimeError(str(last_error))
