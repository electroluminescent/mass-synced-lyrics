"""Mass Synced Lyrics 3: the engine behind the desktop app (ingest, lyric sources, audio, settings).

Version 3 starts again from how one song is processed: add a file or folder, open a song in Edit, see and
hear every version of its lyrics on the timeline. Finding online, aligning on the GPU and writing come back
on top of this groundwork, step by step (see settings.py: every setting says whether it is connected yet).
"""
from __future__ import annotations

import os

__version__ = "3.0.0a17"
APP_NAME = "mass-synced-lyrics-3"
APP_TITLE = "Mass Synced Lyrics"
V2_APP_NAME = "mass-synced-lyrics"         # settings are carried over from 2.x on the first start


def _base_dir(local: bool = False) -> str:
    if os.name == "nt":
        env = "LOCALAPPDATA" if local else "APPDATA"
        return os.environ.get(env) or os.path.expanduser("~")
    if local:
        return os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache")
    return os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")


def app_dir(name: str = APP_NAME) -> str:
    """Settings and other small files that roam with the user."""
    return os.path.join(_base_dir(), name)


def cache_root() -> str:
    """Large, rebuildable files (playback copies of DSD and other formats): local to this machine."""
    return os.path.join(_base_dir(local=True), APP_NAME, "cache")


def user_agent() -> str:
    return f"{APP_NAME}/{__version__} (https://github.com/electroluminescent/mass-synced-lyrics)"
