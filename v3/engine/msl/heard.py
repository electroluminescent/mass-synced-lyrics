"""Extracting lyrics from the music: speech recognition (faster-whisper) writes down the words sung, each with
its start, end and how sure it is (0–1). That's the Heard timeline. It runs on the CPU; a GPU only makes it
faster (Settings ▸ Extracting lyrics ▸ Run on), and it doesn't need the GPU alignment add-on.

Results are kept in the cache per file (path, size, modified time) and model, so a song is listened to once.
The model is downloaded the first time it's used (Hugging Face, Systran/faster-whisper-<model>).
"""
from __future__ import annotations

import json
import os
import threading
import time

from . import cache_root
from .decode import Cancelled, signature

SAMPLE_RATE = 16000
MODEL_SIZES_MB = {"tiny": 75, "base": 145, "small": 485, "medium": 1530, "large-v3-turbo": 1620}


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


def model_downloaded(model: str) -> bool:
    root = models_dir()
    try:
        return any(model in name for name in os.listdir(root))
    except OSError:
        return False


def _cache_path(path: str, model: str) -> str:
    return os.path.join(_dir("heard"), f"{signature(path)}-{model}.json")


def cached(path: str, model: str | None = None) -> dict | None:
    """The words heard in this file before (with this model; any model when None: the newest)."""
    try:
        if model:
            with open(_cache_path(path, model), encoding="utf-8") as fh:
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


_models: dict = {}
_models_lock = threading.Lock()


def _model(name: str, device: str):
    from faster_whisper import WhisperModel

    key = (name, device)
    with _models_lock:
        if key not in _models:
            _models.clear()                      # one model in memory at a time
            compute = "float16" if device == "cuda" else "int8"
            _models[key] = WhisperModel(name, device=device, compute_type=compute, download_root=models_dir(),
                                        cpu_threads=max(1, (os.cpu_count() or 4) - 1))
        return _models[key]


def extract(path: str, *, model: str = "small", device: str = "auto", language: str = "", hint: str = "",
            progress=None, cancel: threading.Event | None = None, note=None) -> dict:
    """Listen to the song: {"words": [[start, end, text, confidence]], "model", "device", "language", "seconds"}."""
    ok, why = available(load=True)
    if not ok:
        raise RuntimeError(why)
    t0 = time.monotonic()
    if note:
        note("Reading the audio…")
    audio = load_audio(path)
    duration = len(audio) / SAMPLE_RATE if len(audio) else 0.0
    devices = ["cuda", "cpu"] if device == "auto" else [device]
    last_error = None
    for dev in devices:
        try:
            if note:
                note("Downloading the speech model (first time, about %d MB)…" % MODEL_SIZES_MB.get(model, 500)
                     if not model_downloaded(model) else f"Loading the speech model ({model}, {dev.upper()})…")
            m = _model(model, dev)
            if note:
                note(f"Listening ({model}, {dev.upper()})…")
            segments, info = m.transcribe(audio, language=language or None, word_timestamps=True,
                                          initial_prompt=(hint[:900] or None), vad_filter=False,
                                          condition_on_previous_text=False, beam_size=5)
            words = []
            for seg in segments:
                if cancel is not None and cancel.is_set():
                    raise Cancelled()
                for w in seg.words or []:
                    text = (w.word or "").strip()
                    if text:
                        words.append([round(w.start, 3), round(w.end, 3), text, round(float(w.probability), 3)])
                if progress and duration:
                    progress(min(1.0, seg.end / duration))
            result = {"words": words, "model": model, "device": dev, "language": getattr(info, "language", ""),
                      "seconds": round(time.monotonic() - t0, 1), "made": time.time()}
            with open(_cache_path(path, model), "w", encoding="utf-8") as fh:
                json.dump(result, fh, ensure_ascii=False)
            return result
        except Cancelled:
            raise
        except Exception as e:                   # e.g. no CUDA libraries: try the CPU next
            last_error = e
            if dev == "cuda" and len(devices) > 1:
                with _models_lock:
                    _models.clear()
                if note:
                    note(f"The GPU couldn't be used ({type(e).__name__}); listening on the CPU…")
                continue
            raise
    raise RuntimeError(str(last_error))
