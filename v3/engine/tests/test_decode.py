import wave

from conftest import write_dsf, write_wav
from msl import decode, formats, tags


def test_dsf_is_recognised_tagged_and_decoded(home, tmp_path):
    from mutagen.dsf import DSF
    from mutagen.id3 import USLT

    p = write_dsf(str(tmp_path / "Tone.dsf"))
    f = DSF(p)
    f.add_tags()
    f.tags.add(USLT(encoding=3, lang="eng", desc="", text="[00:00.10]Hi"))
    f.save()
    assert formats.is_audio(p) and not formats.native(p)
    info = tags.read(p)
    assert info.sample_rate == 2822400 and info.channels == 2 and info.embedded[0].text.startswith("[00:00.10]")
    seen = []
    out = decode.playback_copy(p, 44100, 24, progress=seen.append)
    with wave.open(out) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (44100, 2, 3)
        assert abs(w.getnframes() / 44100 - 0.25) < 0.05
    assert seen and seen[-1] == 1.0
    assert decode.playback_copy(p, 44100, 24) == out              # made once


def test_cache_is_trimmed_oldest_first(home, tmp_path):
    d = tmp_path / "c"
    d.mkdir()
    import os
    import time
    for i in range(3):
        (d / f"{i}.wav").write_bytes(b"\0" * 600_000)
        os.utime(d / f"{i}.wav", (time.time() - 100 + i, time.time() - 100 + i))
    assert decode.trim(str(d), 1) == 2
    assert [x.name for x in d.iterdir()] == ["2.wav"]


def test_other_formats_copy(home, tmp_path):
    p = write_wav(str(tmp_path / "t.wav"))
    out = decode.playback_copy(p, 48000, 16)
    with wave.open(out) as w:
        assert w.getframerate() == 48000 and w.getsampwidth() == 2
