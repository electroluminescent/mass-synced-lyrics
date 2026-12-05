import os

from conftest import write_wav
from msl import sources, tags


def test_same_folder_by_name_variant_and_title(tmp_path):
    song = write_wav(str(tmp_path / "03 - Paper Boats.wav"))
    for name in ["03 - Paper Boats.lrc", "03 - Paper Boats.en.lrc", "Someone - Paper Boats.lrc", "Paper Boats Remix.lrc",
                 "Other.lrc", "03 - Paper Boats.txt"]:
        (tmp_path / name).write_text("[00:01.00]x\n", encoding="utf-8")
    names = [os.path.basename(p) for p in sources.same_folder_files(song, "Paper Boats")]
    assert names == ["03 - Paper Boats.lrc", "03 - Paper Boats.en.lrc", "Someone - Paper Boats.lrc"]
    assert not any("Remix" in n or n == "Other.lrc" for n in names)
    assert "03 - Paper Boats.txt" in [os.path.basename(p) for p in sources.same_folder_files(song, "Paper Boats", txt=True)]
    strict = [os.path.basename(p) for p in sources.same_folder_files(song, "Paper Boats", loose=False)]
    assert strict == ["03 - Paper Boats.lrc", "03 - Paper Boats.en.lrc"]


def test_local_candidates_embedded_then_folder(tmp_path):
    from mutagen.wave import WAVE
    from mutagen.id3 import SYLT, USLT

    song = write_wav(str(tmp_path / "Song.wav"))
    f = WAVE(song)
    f.add_tags()
    f.tags.add(USLT(encoding=3, lang="eng", desc="", text="[00:00.50]From the file\n[00:01.50]Second"))
    f.tags.add(SYLT(encoding=3, lang="eng", format=2, type=1, desc="", text=[("Synced", 400), ("\nLine", 1200)]))
    f.save()
    (tmp_path / "Song.lrc").write_text("[00:00.70]Beside it\n", encoding="utf-8")
    info = tags.read(song)
    cands = sources.local_candidates(song, info, {"src_embedded": True, "src_same_folder": True})
    assert [c.source for c in cands] == ["embedded", "embedded", "folder"]
    assert cands[0].key.startswith("embedded:SYLT") and cands[-1].label == "Song.lrc"
    assert cands[-1].lyrics.lines[0].text == "Beside it"
    off = sources.local_candidates(song, info, {"src_embedded": False, "src_same_folder": True})
    assert [c.source for c in off] == ["folder"]
