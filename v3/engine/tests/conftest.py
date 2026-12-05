"""Fixtures: small audio files made on the spot (WAV with a tone, DSF with a 1-bit sigma-delta tone)."""
from __future__ import annotations

import math
import os
import struct
import sys
import wave

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def write_wav(path: str, seconds: float = 2.0, rate: int = 22050) -> str:
    n = int(seconds * rate)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(n)))
    return path


def write_dsf(path: str, seconds: float = 0.25, rate: int = 2822400, freq: float = 1000.0) -> str:
    """A stereo DSD64 file: a 1 kHz tone through a first-order sigma-delta modulator (LSB first, 4096-byte blocks)."""
    block = 4096
    n = int(seconds * rate)
    n_bytes = (n + 7) // 8
    n_blocks = (n_bytes + block - 1) // block
    chans = []
    for _ in range(2):
        out = bytearray(n_blocks * block)
        integ, y = 0.0, 1.0
        step = 2 * math.pi * freq / rate
        for i in range(n):
            x = 0.5 * math.sin(step * i)
            integ += x - y
            y = 1.0 if integ >= 0 else -1.0
            if y > 0:
                out[i >> 3] |= 1 << (i & 7)
        chans.append(out)
    data = bytearray()
    for b in range(n_blocks):
        for c in chans:
            data += c[b * block:(b + 1) * block]
    fmt = (b"fmt " + struct.pack("<Q", 52) + struct.pack("<IIIIIIQII", 1, 0, 2, 2, rate, 1, n, block, 0))
    data_chunk = b"data" + struct.pack("<Q", 12 + len(data)) + bytes(data)
    total = 28 + len(fmt) + len(data_chunk)
    head = b"DSD " + struct.pack("<QQQ", 28, total, 0)
    with open(path, "wb") as fh:
        fh.write(head + fmt + data_chunk)
    return path


@pytest.fixture
def home(tmp_path, monkeypatch):
    """Settings and cache in a temporary folder."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "roaming"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "local"))
    return tmp_path
