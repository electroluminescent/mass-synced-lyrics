"""Audio formats: which extensions are music, and which ones the player (Chromium) can decode itself.

The rest (DSD, WavPack, APE, WMA, AIFF, Musepack, and ALAC inside .m4a) are played from a copy decoded once
by the engine (decode.py). The window also falls back to that copy when its own decoder fails.
"""
from __future__ import annotations

import os

# extension → the format key used by the "Audio formats" setting
EXT_FORMAT = {
    ".mp3": "mp3", ".flac": "flac", ".m4a": "m4a", ".mp4": "m4a", ".aac": "m4a", ".alac": "m4a",
    ".ogg": "ogg", ".oga": "ogg", ".opus": "opus", ".wav": "wav", ".aiff": "aiff", ".aif": "aiff",
    ".aifc": "aiff", ".wma": "wma", ".wv": "wv", ".ape": "ape", ".mpc": "mpc",
    ".dsf": "dsf", ".dff": "dff",
}

# decoded by Chromium's own decoder (Electron ships the proprietary codecs: MP3, AAC)
NATIVE = {".mp3", ".flac", ".ogg", ".oga", ".opus", ".wav", ".m4a", ".mp4", ".aac"}

DSD = {".dsf", ".dff"}

LYRIC_EXT = {".lrc", ".txt"}


def ext(path: str) -> str:
    return os.path.splitext(path)[1].lower()


def is_audio(path: str, formats: list[str] | None = None) -> bool:
    f = EXT_FORMAT.get(ext(path))
    return f is not None and (formats is None or f in formats)


def native(path: str) -> bool:
    """Probably decodable by the window itself (ALAC in .m4a isn't: the window falls back when it fails)."""
    return ext(path) in NATIVE


def label(path: str) -> str:
    e = ext(path)
    return {"dsf": "DSF", "dff": "DFF"}.get(e[1:], e[1:].upper())
