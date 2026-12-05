"""Playback copies: files the window can't decode itself (DSD, WavPack, APE, WMA, AIFF, ALAC…) are decoded
once with FFmpeg (PyAV) into a WAV in the cache, and the window plays that.

DSD (DSF, DFF): FFmpeg's DSD decoder turns the 1-bit stream into PCM at 1/8 of the DSD rate (352.8 kHz for
DSD64), and the resampler filters it down to the "Playback copy" rate. The copy is only for listening and the
waveform; the original file is never changed.

Copies are named by the file's path, size and modified time, so an edited file gets a new copy. The cache is
trimmed (oldest first) to the size set in App ▸ Cache size.
"""
from __future__ import annotations

import hashlib
import os
import struct
import threading
import time

from . import cache_root

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


class Cancelled(Exception):
    pass


def cache_dir(custom: str = "") -> str:
    d = custom or cache_root()
    os.makedirs(d, exist_ok=True)
    return d


def signature(path: str) -> str:
    st = os.stat(path)
    return hashlib.sha1(f"{os.path.abspath(path)}|{st.st_size}|{int(st.st_mtime)}".encode("utf-8")).hexdigest()[:24]


def copy_path(path: str, rate: int, bits: int, custom: str = "") -> str:
    return os.path.join(cache_dir(custom), f"{signature(path)}-{rate}-{bits}.wav")


def _wav_header(rate: int, channels: int, bits: int, frames: int) -> bytes:
    block = channels * bits // 8
    data = frames * block
    return (b"RIFF" + struct.pack("<I", 36 + data) + b"WAVE" + b"fmt " +
            struct.pack("<IHHIIHH", 16, 1, channels, rate, rate * block, block, bits) +
            b"data" + struct.pack("<I", data))


def playback_copy(path: str, rate: int = 88200, bits: int = 24, custom: str = "", progress=None,
                  cancel: threading.Event | None = None, max_mb: int = 0) -> str:
    """The WAV to play for `path` (decoded now if there isn't one yet). progress(fraction) is called
    while decoding. Thread-safe: two requests for the same copy decode it once."""
    out = copy_path(path, rate, bits, custom)
    with _locks_guard:
        lock = _locks.setdefault(out, threading.Lock())
    with lock:
        if os.path.exists(out):
            os.utime(out)                                  # recently used: trimmed last
            return out
        tmp = out + ".part"
        try:
            _decode(path, tmp, rate, bits, progress, cancel)
            os.replace(tmp, out)
        finally:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    if max_mb:
        trim(os.path.dirname(out), max_mb, keep=out)
    return out


def _decode(path: str, out: str, rate: int, bits: int, progress, cancel) -> None:
    import av                                              # PyAV: FFmpeg, including the DSD decoders

    fmt = "s16" if bits == 16 else "s32"                   # 24-bit is written from s32 (top 3 bytes)
    with av.open(path) as src:
        stream = next(s for s in src.streams if s.type == "audio")
        n = getattr(stream, "channels", 0) or getattr(getattr(stream, "layout", None), "nb_channels", 0) or 2
        channels = min(2, n)
        layout = "stereo" if channels == 2 else "mono"
        res = av.AudioResampler(format=fmt, layout=layout, rate=rate)
        total = float(stream.duration * stream.time_base) if stream.duration else (
            src.duration / 1_000_000 if src.duration else 0.0)
        frames = 0
        last = 0.0
        with open(out, "wb") as fh:
            fh.write(_wav_header(rate, channels, bits, 0))
            def write(fr):
                nonlocal frames
                arr = fr.to_ndarray()                      # packed: shape (1, samples * channels)
                buf = arr.tobytes()
                if bits == 24:
                    import numpy as np
                    b = np.frombuffer(buf, dtype="<i4").view(np.uint8).reshape(-1, 4)[:, 1:]
                    buf = b.tobytes()
                fh.write(buf)
                frames += fr.samples
            for frame in src.decode(stream):
                if cancel is not None and cancel.is_set():
                    raise Cancelled()
                for fr in res.resample(frame):
                    write(fr)
                if progress and total and frame.time is not None and time.monotonic() - last > 0.2:
                    last = time.monotonic()
                    progress(min(1.0, frame.time / total))
            for fr in res.resample(None):
                write(fr)
            fh.seek(0)
            fh.write(_wav_header(rate, channels, bits, frames))
    if progress:
        progress(1.0)


def trim(folder: str, max_mb: int, keep: str = "") -> int:
    """Remove the least recently used copies until the cache is under max_mb. Returns how many were removed."""
    try:
        files = [os.path.join(folder, f) for f in os.listdir(folder) if f.endswith(".wav")]
    except OSError:
        return 0
    stats = []
    for f in files:
        try:
            st = os.stat(f)
            stats.append((st.st_mtime, st.st_size, f))
        except OSError:
            pass
    total = sum(s for _, s, _ in stats)
    removed = 0
    for _, size, f in sorted(stats):
        if total <= max_mb * 1024 * 1024:
            break
        if f == keep:
            continue
        try:
            os.remove(f)
            total -= size
            removed += 1
        except OSError:
            pass
    return removed
