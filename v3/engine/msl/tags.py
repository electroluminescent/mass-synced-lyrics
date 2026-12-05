"""Reading a file's tags and the lyrics stored in it (mutagen), for every format including DSF and DFF.

Where lyrics live, by tag type:
  ID3 (MP3, DSF, DFF, AIFF, WAV)   USLT (unsynced, often holds LRC text), SYLT (synced, ms)
  Vorbis comments (FLAC, Ogg, Opus) LYRICS, UNSYNCEDLYRICS, SYNCEDLYRICS
  MP4 (M4A)                         ©lyr
  APEv2 (WavPack, APE, Musepack)    Lyrics
  ASF (WMA)                         WM/Lyrics
"""
from __future__ import annotations

from dataclasses import dataclass, field

from . import lyrics as lyr


@dataclass
class Embedded:
    key: str            # where in the file: "USLT:eng:desc", "SYLT", "LYRICS", "©lyr" …
    text: str           # LRC or plain text (SYLT is turned into LRC)

    @property
    def synced(self) -> bool:
        return lyr.parse(self.text).synced


@dataclass
class Info:
    title: str = ""
    artist: str = ""
    album: str = ""
    albumartist: str = ""
    track: str = ""
    duration: float = 0.0
    sample_rate: int = 0
    bits: int = 0
    channels: int = 0
    codec: str = ""
    embedded: list[Embedded] = field(default_factory=list)
    error: str = ""

    def to_json(self) -> dict:
        return {"title": self.title, "artist": self.artist, "album": self.album, "albumartist": self.albumartist,
                "track": self.track, "duration": round(self.duration or 0, 3), "sample_rate": self.sample_rate,
                "bits": self.bits, "channels": self.channels, "codec": self.codec, "error": self.error}


def _first(v) -> str:
    if v is None:
        return ""
    if isinstance(v, (list, tuple)):
        v = v[0] if v else ""
    if hasattr(v, "text"):                       # ID3 frames
        t = v.text
        v = t[0] if isinstance(t, (list, tuple)) and t else t
    return str(v).strip()


def read(path: str, with_lyrics: bool = True) -> Info:
    info = Info()
    try:
        import mutagen
        f = mutagen.File(path)
    except Exception as e:                       # unreadable or not audio after all
        info.error = f"{type(e).__name__}: {e}"
        return info
    if f is None:
        info.error = "Not a format the tag reader knows."
        return info
    a = getattr(f, "info", None)
    if a is not None:
        info.duration = float(getattr(a, "length", 0) or 0)
        info.sample_rate = int(getattr(a, "sample_rate", 0) or 0)
        info.bits = int(getattr(a, "bits_per_sample", 0) or 0)
        info.channels = int(getattr(a, "channels", 0) or 0)
        info.codec = type(a).__name__.replace("Info", "").replace("StreamInfo", "")
    tags = getattr(f, "tags", None)
    if tags is None:
        return info
    kind = type(tags).__name__
    try:
        if kind == "ID3" or hasattr(tags, "getall"):
            _id3(tags, info, with_lyrics)
        elif kind == "MP4Tags":
            _mp4(tags, info, with_lyrics)
        elif kind in ("APEv2",):
            _ape(tags, info, with_lyrics)
        elif kind in ("ASFTags",):
            _asf(tags, info, with_lyrics)
        else:                                    # Vorbis comments (FLAC, Ogg, Opus) and similar
            _vorbis(tags, info, with_lyrics)
    except Exception as e:                       # odd tags: keep what was read
        info.error = f"Tags: {type(e).__name__}: {e}"
    return info


def _id3(t, info: Info, with_lyrics: bool) -> None:
    g = lambda k: _first(t.get(k))  # noqa: E731
    info.title, info.artist, info.album = g("TIT2"), g("TPE1"), g("TALB")
    info.albumartist, info.track = g("TPE2"), g("TRCK")
    if not with_lyrics:
        return
    for fr in t.getall("SYLT"):
        ly = lyr.from_sylt(list(fr.text or []), getattr(fr, "format", 2))
        if ly.lines:
            info.embedded.append(Embedded("SYLT" + (f":{fr.desc}" if fr.desc else ""), lyr.to_lrc(ly)))
    for fr in t.getall("USLT"):
        if (fr.text or "").strip():
            info.embedded.append(Embedded("USLT" + (f":{fr.lang}" if fr.lang else "") +
                                          (f":{fr.desc}" if fr.desc else ""), fr.text))


def _vorbis(t, info: Info, with_lyrics: bool) -> None:
    def g(*keys):
        for k in keys:
            try:
                v = t.get(k) or t.get(k.upper())
            except (KeyError, ValueError):
                v = None
            if v:
                return _first(v)
        return ""
    info.title, info.artist, info.album = g("title"), g("artist"), g("album")
    info.albumartist, info.track = g("albumartist", "album artist"), g("tracknumber")
    if not with_lyrics:
        return
    for k in ("syncedlyrics", "lyrics", "unsyncedlyrics"):
        try:
            v = t.get(k) or t.get(k.upper())
        except (KeyError, ValueError):
            v = None
        for text in (v or []):
            if str(text).strip():
                info.embedded.append(Embedded(k.upper(), str(text)))


def _mp4(t, info: Info, with_lyrics: bool) -> None:
    g = lambda k: _first(t.get(k))  # noqa: E731
    info.title, info.artist, info.album, info.albumartist = g("©nam"), g("©ART"), g("©alb"), g("aART")
    trk = t.get("trkn")
    info.track = str(trk[0][0]) if trk and trk[0] else ""
    if with_lyrics:
        for text in t.get("©lyr") or []:
            if str(text).strip():
                info.embedded.append(Embedded("©lyr", str(text)))


def _ape(t, info: Info, with_lyrics: bool) -> None:
    def g(k):
        for key in t.keys():
            if key.lower() == k.lower():
                return str(t[key]).strip()
        return ""
    info.title, info.artist, info.album = g("Title"), g("Artist"), g("Album")
    info.albumartist, info.track = g("Album Artist"), g("Track")
    if with_lyrics and g("Lyrics"):
        info.embedded.append(Embedded("Lyrics", g("Lyrics")))


def _asf(t, info: Info, with_lyrics: bool) -> None:
    g = lambda k: _first([str(x) for x in t.get(k, [])])  # noqa: E731
    info.title, info.artist, info.album = g("Title"), g("Author"), g("WM/AlbumTitle")
    info.albumartist, info.track = g("WM/AlbumArtist"), g("WM/TrackNumber")
    if with_lyrics and g("WM/Lyrics"):
        info.embedded.append(Embedded("WM/Lyrics", g("WM/Lyrics")))
