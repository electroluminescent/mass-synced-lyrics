"""Saving lyrics into a file (each tag type) or beside it, read back the way the app reads songs."""
from __future__ import annotations

import os

import pytest
from conftest import write_dsf, write_wav

LRC = "[00:01.00]<00:01.00>First <00:01.60>line <00:02.20>here\n[00:03.50]Second line\n[00:05.00]\n[00:06.00]Third line"


def _flac(path):
    av = pytest.importorskip("av")
    import numpy as np
    with av.open(path, "w", format="flac") as out:
        s = out.add_stream("flac", rate=22050)
        s.layout = "mono"
        fr = av.AudioFrame.from_ndarray((np.sin(np.arange(22050) / 10) * 8000).astype("int16")[None, :], format="s16",
                                        layout="mono")
        fr.rate = 22050
        for p in s.encode(fr):
            out.mux(p)
        for p in s.encode(None):
            out.mux(p)
    return path


def _cands(path):
    from msl import sources, tags
    return sources.local_candidates(path, tags.read(path), {})


@pytest.mark.parametrize("make", ["wav", "dsf", "flac"])
def test_embeds_and_reads_back(home, tmp_path, make):
    from msl import write
    p = str(tmp_path / f"song.{make}")
    {"wav": write_wav, "dsf": write_dsf, "flac": _flac}[make](p)
    before = os.stat(p).st_mtime_ns
    res = write.save(p, LRC, {"output_mode": "embed", "restore_mtime": True, "backups": True})
    assert os.stat(p).st_mtime_ns == before                            # the file's date kept
    c = next(c for c in _cands(p) if c.key == res["key"])               # the key the song's versions use
    assert c.lyrics.synced and c.lyrics.words
    assert [ln.text for ln in c.lyrics.lines] == ["First line here", "Second line", "", "Third line"]
    from msl import lyrics as lyr
    assert write.same(lyr.to_lrc(c.lyrics), LRC)


def test_replaces_stale_lyrics_and_keeps_them(home, tmp_path):
    import mutagen

    from msl import write
    p = _flac(str(tmp_path / "song.flac"))
    f = mutagen.File(p)
    f.tags["SYNCEDLYRICS"] = ["[00:00.50]Old words"]
    f.tags["UNSYNCEDLYRICS"] = ["Old words"]
    f.save()
    write.save(p, LRC, {"output_mode": "embed", "backups": True})
    keys = [c.key for c in _cands(p)]
    assert keys == ["embedded:LYRICS"]                                  # the out-of-date ones are gone
    kept = {v["where"]: v["text"] for v in write.backups(p)}
    assert kept == {"SYNCEDLYRICS": "[00:00.50]Old words", "UNSYNCEDLYRICS": "Old words"}
    write.save(p, LRC, {"output_mode": "embed", "backups": True})        # the same again: nothing more kept
    assert len(write.backups(p)) == 2


def test_id3_drops_sylt(home, tmp_path):
    from mutagen.id3 import SYLT
    from mutagen.wave import WAVE

    from msl import write
    p = write_wav(str(tmp_path / "song.wav"))
    w = WAVE(p)
    w.add_tags()
    w.tags.add(SYLT(encoding=3, lang="eng", format=2, type=1, desc="", text=[("Old", 500)]))
    w.save()
    res = write.save(p, LRC, {"output_mode": "embed", "backups": False})
    assert res["key"].startswith("embedded:USLT")
    assert not WAVE(p).tags.getall("SYLT")
    assert [c.key for c in _cands(p)] == [res["key"]]


def test_cached_work_follows_the_file(home, tmp_path):
    from msl import cache_root, write
    from msl.decode import signature
    p = write_wav(str(tmp_path / "song.wav"))
    old = signature(p)
    d = os.path.join(cache_root(), "heard")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, old + "-tiny-mix.json"), "w") as fh:
        fh.write("{}")
    write.save(p, LRC, {"output_mode": "embed", "restore_mtime": False})
    new = signature(p)
    assert new != old                                                   # the file grew
    assert os.listdir(d) == [new + "-tiny-mix.json"]


def test_lrc_beside(home, tmp_path):
    from msl import write
    p = write_wav(str(tmp_path / "Song.wav"))
    res = write.save(p, LRC + "\n", {"output_mode": "lrc", "backups": True})
    assert res["key"] == "folder:Song.lrc"
    assert any(c.key == "folder:Song.lrc" and c.lyrics.words for c in _cands(p))
    write.save(p, "[00:01.00]Other", {"output_mode": "lrc", "backups": True})
    assert [v["where"] for v in write.backups(p)] == ["Song.lrc"]


def test_lrc_after_embedding(home, tmp_path):
    from msl import write
    p = write_wav(str(tmp_path / "Song.wav"))
    lrc = tmp_path / "Song.lrc"
    lrc.write_text("[00:01.00]Beside")
    write.save(p, LRC, {"output_mode": "embed", "lrc_action": "keep"})
    assert lrc.exists()
    res = write.save(p, LRC, {"output_mode": "embed", "lrc_action": "delete"})
    assert not lrc.exists() and "deleted" in res["note"]


def test_nothing_to_save(home, tmp_path):
    from msl import write
    p = write_wav(str(tmp_path / "song.wav"))
    with pytest.raises(write.WriteError):
        write.save(p, "  \n", {})
