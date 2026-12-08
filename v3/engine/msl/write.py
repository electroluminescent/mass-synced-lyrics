"""Saving lyrics: into the audio file (its lyrics tag) or as an .lrc file beside it, checked by reading them back.

Where they go, by tag type (the same places tags.py reads):
  ID3 (MP3, DSF, DFF, AIFF, WAV)   USLT, holding the LRC text (SYLT frames are removed: they'd be out of date)
  Vorbis comments (FLAC, Ogg, Opus) LYRICS (SYNCEDLYRICS and UNSYNCEDLYRICS are removed, for the same reason)
  MP4 (M4A)                         ©lyr
  APEv2 (WavPack, APE, Musepack)    Lyrics
  ASF (WMA)                         WM/Lyrics
What was there before is kept in the app's folder (backups/), when Keep the old lyrics is on.
The song's cached work (what was heard, the vocals, versions found online, the playback copy) is named after the
file's size and date; writing can change its size, so those files are renamed to go with the file as it is now.
"""
from __future__ import annotations

import hashlib
import json
import os
import time

from . import app_dir, cache_root, tags
from . import lyrics as lyr
from .decode import signature

VORBIS_KEYS = ("SYNCEDLYRICS", "UNSYNCEDLYRICS", "LYRICS")
KEEP_BACKUPS = 20                 # versions kept per file


class WriteError(Exception):
    pass


def lrc_path(audio: str) -> str:
    return os.path.splitext(audio)[0] + ".lrc"


def same(a: str | None, b: str | None) -> bool:
    """The same lyrics (lines, times and words), however they're spelled out."""
    if not a or not b:
        return not a and not b
    return lyr.to_lrc(lyr.parse(a)).strip() == lyr.to_lrc(lyr.parse(b)).strip()


def _read_lrc(p: str) -> str | None:
    try:
        with open(p, "rb") as fh:
            return lyr.decode_bytes(fh.read())
    except OSError:
        return None


# ---------------------------------------------------------------- backups
def _backup_path(audio: str) -> str:
    key = hashlib.sha1(os.path.normcase(os.path.abspath(audio)).encode("utf-8")).hexdigest()[:20]
    return os.path.join(app_dir(), "backups", key + ".json")


def backup(audio: str, where: str, text: str) -> None:
    """Remember lyrics a file had before they were replaced (a few versions per file)."""
    if not text or not text.strip():
        return
    p = _backup_path(audio)
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    versions = [v for v in data.get("versions", []) if isinstance(v, dict)]
    if any(v.get("where") == where and v.get("text") == text for v in versions):
        return
    versions.append({"where": where, "text": text, "saved": time.time()})
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"path": audio, "versions": versions[-KEEP_BACKUPS:]}, fh, ensure_ascii=False)
    os.replace(tmp, p)


def backups(audio: str) -> list[dict]:
    try:
        with open(_backup_path(audio), encoding="utf-8") as fh:
            return json.load(fh).get("versions", [])
    except (OSError, ValueError, AttributeError):
        return []


# ---------------------------------------------------------------- into the file
def embed(path: str, text: str, restore_mtime: bool = True) -> str:
    """Put the lyrics in the file's lyrics tag (replacing the lyrics there). Returns where they're read back from."""
    import mutagen

    st = os.stat(path)
    try:
        f = mutagen.File(path)
    except Exception as e:                       # mutagen raises many kinds for odd files
        raise WriteError(f"The file can't be read: {e}") from e
    if f is None:
        raise WriteError("Not a format lyrics can be written into.")
    if f.tags is None:
        try:
            f.add_tags()
        except Exception as e:
            raise WriteError(f"This kind of file can't hold tags ({type(f).__name__}).") from e
    t = f.tags
    kind = type(t).__name__
    if kind == "ID3" or hasattr(t, "getall"):
        from mutagen.id3 import USLT

        old = t.getall("USLT")
        lang = old[0].lang if old and getattr(old[0], "lang", "") else "XXX"
        v4 = tuple(getattr(t, "version", (2, 4, 0))) >= (2, 4, 0)
        t.delall("USLT")
        t.delall("SYLT")
        t.add(USLT(encoding=3 if v4 else 1, lang=lang, desc="", text=text))
        try:
            f.save(v2_version=4 if v4 else 3)
        except TypeError:
            f.save()
        where = "USLT"
    elif kind == "MP4Tags":
        t["\xa9lyr"] = [text]
        f.save()
        where = "\xa9lyr"
    elif kind == "APEv2":
        for k in [k for k in t.keys() if k.lower() == "lyrics"]:
            del t[k]
        t["Lyrics"] = text
        f.save()
        where = "Lyrics"
    elif kind == "ASFTags":
        t["WM/Lyrics"] = [text]
        f.save()
        where = "WM/Lyrics"
    else:                                        # Vorbis comments (FLAC, Ogg, Opus)
        for k in VORBIS_KEYS:
            try:
                if k in t:
                    del t[k]
            except (KeyError, ValueError):
                pass
        t["LYRICS"] = [text]
        f.save()
        where = "LYRICS"
    if restore_mtime:
        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
    back = next((e for e in tags.read(path).embedded if same(e.text, text)), None)
    if back is None:
        raise WriteError(f"The lyrics read back from the file's {where} tag aren't the ones written.")
    return back.key                              # as the song's versions name it ("USLT:XXX", "LYRICS" …)


# ---------------------------------------------------------------- beside the file
def write_lrc(audio: str, text: str) -> str:
    p = lrc_path(audio)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text.rstrip("\n") + "\n")
    os.replace(tmp, p)
    if not same(_read_lrc(p), text):
        raise WriteError("The .lrc file read back isn't what was written.")
    return p


def dispose(p: str, action: str) -> str:
    """The .lrc beside a song, once its lyrics are in the file: kept, recycled or deleted. A note for the log."""
    if action == "keep" or not os.path.exists(p):
        return ""
    try:
        if action == "recycle":
            from send2trash import send2trash

            send2trash(p)
            return f"{os.path.basename(p)} moved to the Recycle Bin"
        os.remove(p)
        return f"{os.path.basename(p)} deleted"
    except Exception as e:                       # noqa: BLE001  (kept, and said why)
        return f"{os.path.basename(p)} kept (couldn't remove it: {e})"


# ---------------------------------------------------------------- the song's cached work
def carry_caches(old: str, new: str, dirs: list[str]) -> int:
    """Rename cached files named after the file as it was (old signature) to the file as it is (new)."""
    if not old or old == new:
        return 0
    n = 0
    for top in dict.fromkeys(d for d in dirs if d and os.path.isdir(d)):
        for root, subs, files in os.walk(top):
            subs[:] = [x for x in subs if x != "models"]          # downloaded models: large, never per song
            for f in files:
                if f.startswith(old):
                    try:
                        os.replace(os.path.join(root, f), os.path.join(root, new + f[len(old):]))
                        n += 1
                    except OSError:
                        pass
    return n


# ---------------------------------------------------------------- both
def save(path: str, text: str, opts: dict) -> dict:
    """Save the lyrics where the settings say (Write lyrics). Returns {where, key, note}: key is the version's key
    once the song is read again ("embedded:LYRICS", "folder:Song.lrc")."""
    text = (text or "").strip("\n")
    if not text.strip():
        raise WriteError("There are no lyrics to save.")
    if not os.path.exists(path):
        raise WriteError(f"The file is gone: {path}")
    keep = opts.get("backups", True)
    if opts.get("output_mode", "embed") == "lrc":
        p = lrc_path(path)
        old = _read_lrc(p)
        if keep and old and not same(old, text):
            backup(path, os.path.basename(p), old)
        write_lrc(path, text)
        return {"where": os.path.basename(p), "key": "folder:" + os.path.basename(p), "note": ""}
    if keep:
        for e in tags.read(path).embedded:
            if not same(e.text, text):
                backup(path, e.key, e.text)
    old = signature(path)
    try:
        where = embed(path, text, bool(opts.get("restore_mtime", True)))
    finally:
        carry_caches(old, signature(path), [cache_root(), opts.get("cache_dir", "")])
    note = dispose(lrc_path(path), opts.get("lrc_action", "keep"))
    return {"where": where, "key": "embedded:" + where, "note": note}
