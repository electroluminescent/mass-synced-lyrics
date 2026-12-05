"""Separating the vocals from the music (MDX-Net, Kim_Vocal_2, run with ONNX Runtime on the CPU; no GPU needed).

Used for the Mix / Vocals switch in Edit (hear only the singing) and, by default, for Extract lyrics: words are
recognised far more reliably, and timed more exactly, from the vocals alone than from the whole mix.

The model (66 MB, from the Ultimate Vocal Remover model repository) is downloaded the first time. It works on
44.1 kHz stereo, on spectrogram chunks of about 6 s: the song is cut into overlapping chunks, each chunk's
spectrogram goes through the model, and the vocals' spectrograms are turned back into sound and joined.
The result is kept in the cache per file (path, size, modified time).
"""
from __future__ import annotations

import os
import threading
import time
import urllib.request
import wave

from . import cache_root, user_agent
from .decode import Cancelled, signature

MODEL = {"name": "Kim_Vocal_2", "mb": 66, "n_fft": 7680, "hop": 1024, "compensate": 1.009,
         "url": "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx"}
RATE = 44100


def _dir(sub: str) -> str:
    d = os.path.join(cache_root(), sub)
    os.makedirs(d, exist_ok=True)
    return d


def vocals_path(path: str) -> str:
    return os.path.join(_dir("vocals"), f"{signature(path)}-{MODEL['name']}.wav")


def cached(path: str) -> str | None:
    p = vocals_path(path)
    return p if os.path.exists(p) else None


def model_file(progress=None, note=None, cancel=None) -> str:
    """The model, downloaded the first time (progress(fraction) while downloading)."""
    p = os.path.join(_dir("models"), MODEL["name"] + ".onnx")
    if os.path.exists(p):
        return p
    if note:
        note(f"Downloading the vocals model (first time, {MODEL['mb']} MB)…")
    tmp = p + ".part"
    req = urllib.request.Request(MODEL["url"], headers={"User-Agent": user_agent()})
    with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as fh:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        while True:
            if cancel is not None and cancel.is_set():
                raise Cancelled()
            block = r.read(1 << 20)
            if not block:
                break
            fh.write(block)
            done += len(block)
            if progress and total:
                progress(done / total)
    os.replace(tmp, p)
    return p


def load_stereo(path: str):
    """The song as float32 stereo at 44.1 kHz: shape (2, samples)."""
    import av
    import numpy as np

    chunks = []
    with av.open(path) as src:
        stream = next(s for s in src.streams if s.type == "audio")
        res = av.AudioResampler(format="fltp", layout="stereo", rate=RATE)
        for frame in src.decode(stream):
            for fr in res.resample(frame):
                chunks.append(fr.to_ndarray())
        for fr in res.resample(None):
            chunks.append(fr.to_ndarray())
    return np.concatenate(chunks, axis=1).astype("float32") if chunks else np.zeros((2, 0), "float32")


class _Spec:
    """STFT / inverse STFT as torch.stft(center=True, hann window, onesided) does it, in numpy."""

    def __init__(self, n_fft: int, hop: int):
        import numpy as np
        self.np = np
        self.n_fft, self.hop = n_fft, hop
        self.window = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n_fft) / n_fft)).astype("float32")   # periodic Hann

    def stft(self, x):                                   # x (C, L) → (C, F, T) complex
        np = self.np
        pad = self.n_fft // 2
        xp = np.pad(x, ((0, 0), (pad, pad)), mode="reflect")
        t = 1 + (xp.shape[1] - self.n_fft) // self.hop
        idx = np.arange(self.n_fft)[None, :] + self.hop * np.arange(t)[:, None]
        frames = xp[:, idx] * self.window                  # (C, T, n_fft)
        return np.fft.rfft(frames, axis=-1).transpose(0, 2, 1)

    def istft(self, spec, length: int):                  # (C, F, T) → (C, length)
        np = self.np
        frames = np.fft.irfft(spec.transpose(0, 2, 1), n=self.n_fft, axis=-1).astype("float32") * self.window
        c, t, _ = frames.shape
        out = np.zeros((c, self.n_fft + self.hop * (t - 1)), "float32")
        norm = np.zeros(out.shape[1], "float32")
        w2 = self.window ** 2
        for i in range(t):
            a = i * self.hop
            out[:, a:a + self.n_fft] += frames[:, i]
            norm[a:a + self.n_fft] += w2
        out /= np.where(norm > 1e-8, norm, 1.0)
        pad = self.n_fft // 2
        return out[:, pad:pad + length]


_session = None
_session_lock = threading.Lock()


def _model_session(path: str):
    global _session
    import onnxruntime as ort
    with _session_lock:
        if _session is None:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, (os.cpu_count() or 4) - 1)
            _session = ort.InferenceSession(path, opts, providers=["CPUExecutionProvider"])
        return _session


def separate_array(mix, model_path: str, progress=None, cancel=None):
    """The vocals of `mix` (float32 (2, n) at 44.1 kHz), same shape."""
    import numpy as np

    sess = _model_session(model_path)
    inp = sess.get_inputs()[0]
    dim_f, dim_t = int(inp.shape[2]), int(inp.shape[3])
    n_fft, hop = MODEL["n_fft"], MODEL["hop"]
    spec = _Spec(n_fft, hop)
    n_bins = n_fft // 2 + 1
    chunk = hop * (dim_t - 1)                              # samples per chunk: dim_t frames
    trim = n_fft // 2
    gen = chunk - 2 * trim                                 # what each chunk contributes, without its edges
    n = mix.shape[1]
    pad = gen + trim - (n % gen)
    padded = np.concatenate([np.zeros((2, trim), "float32"), mix, np.zeros((2, pad), "float32")], axis=1)
    out = []
    steps = list(range(0, n + pad, gen))
    for k, i in enumerate(steps):
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        x = padded[:, i:i + chunk]
        if x.shape[1] < chunk:
            x = np.pad(x, ((0, 0), (0, chunk - x.shape[1])))
        s = spec.stft(x)[:, :dim_f, :]                     # (2, dim_f, dim_t)
        feed = np.stack([s[0].real, s[0].imag, s[1].real, s[1].imag])[None].astype("float32")
        y = sess.run(None, {inp.name: feed})[0][0]        # (4, dim_f, dim_t): the vocals' spectrogram
        sv = np.zeros((2, n_bins, dim_t), "complex64")
        sv[0, :dim_f] = y[0] + 1j * y[1]
        sv[1, :dim_f] = y[2] + 1j * y[3]
        wav = spec.istft(sv, chunk)
        out.append(wav[:, trim:chunk - trim])
        if progress:
            progress((k + 1) / len(steps))
    v = np.concatenate(out, axis=1)[:, :n] * MODEL["compensate"]
    return v.astype("float32")


def write_wav(path: str, x) -> None:
    import numpy as np
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").T.copy()
    tmp = path + ".part"
    with wave.open(tmp, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())
    os.replace(tmp, path)


def separate(path: str, *, progress=None, note=None, cancel=None) -> str:
    """The vocals of the song at `path`, as a WAV in the cache (made now if needed). Returns its path."""
    out = vocals_path(path)
    if os.path.exists(out):
        return out
    t0 = time.monotonic()
    model = model_file(progress=(lambda f: progress(0.05 * f)) if progress else None, note=note, cancel=cancel)
    if note:
        note("Reading the audio…")
    mix = load_stereo(path)
    if note:
        note("Separating the vocals…")
    v = separate_array(mix, model, progress=(lambda f: progress(0.05 + 0.95 * f)) if progress else None, cancel=cancel)
    write_wav(out, v)
    if note:
        note(f"Vocals separated in {time.monotonic() - t0:.0f} s")
    return out
