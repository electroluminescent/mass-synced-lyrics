"""Extracting lyrics from the music: speech recognition (faster-whisper) writes down the words sung, each with
its start, end and how sure it is (0–1). That's the Heard timeline. It runs on the CPU; a GPU only makes it
faster (Settings ▸ Extracting lyrics ▸ Run on), and it doesn't need the GPU alignment add-on.

By default it listens to the vocals alone (vocals.py separates them first): far fewer misheard words, and
tighter timing than from the whole mix.

Word timing, switchable without listening again (Settings ▸ Extracting lyrics ▸ Word timing):
  whisper   Whisper's own word times (from where its attention falls; often a little early or late)
  onsets    Whisper's words, each start moved to the nearest place where a sung sound starts (an onset in the
            vocals' spectrum), when there's one close by
What was heard (the words and Whisper's times) and the onsets are kept per file, model and source, so changing
the timing method only re-times them.
"""
from __future__ import annotations

import json
import os
import threading
import time

from . import cache_root
from .decode import Cancelled, signature

SAMPLE_RATE = 16000
MODEL_SIZES_MB = {"tiny": 75, "base": 145, "small": 485, "medium": 1530, "distil-large-v3": 1510,
                  "large-v3-turbo": 1620, "large-v3": 3090}
TIMINGS = ("whisper", "onsets")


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


def timed(result: dict, timing: str) -> dict:
    """The words heard, timed by the chosen method (from what was kept: no listening again)."""
    raw = result.get("raw") or result.get("words") or []
    words = snap_to_onsets(raw, result.get("onsets") or []) if timing == "onsets" else [list(w) for w in raw]
    return {**{k: v for k, v in result.items() if k not in ("raw", "onsets")}, "words": words, "timing": timing}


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
            source: str = "vocals", timing: str = "whisper", progress=None, cancel: threading.Event | None = None,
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
            for seg in segments:
                if cancel is not None and cancel.is_set():
                    raise Cancelled()
                new = []
                for w in seg.words or []:
                    text = (w.word or "").strip()
                    if text:
                        new.append([round(w.start, 3), round(w.end, 3), text, round(float(w.probability), 3)])
                words += new
                if new and words_cb:
                    words_cb(snap_to_onsets(new, ons) if timing == "onsets" else new)
                if duration:
                    f = min(1.0, seg.end / duration)
                    prog(listen0 + (1 - listen0) * f, f"Listening {f * 100:.0f}% · {len(words)} words")
            result = {"raw": words, "onsets": ons, "model": model, "device": dev, "source": source,
                      "language": getattr(info, "language", ""), "seconds": round(time.monotonic() - t0, 1),
                      "made": time.time()}
            with open(_cache_path(path, model, source), "w", encoding="utf-8") as fh:
                json.dump(result, fh, ensure_ascii=False)
            return timed(result, timing)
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
