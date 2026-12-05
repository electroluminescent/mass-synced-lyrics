"""The song list is kept between runs; opening new music on Find replaces it, dropping on Edit adds to it."""
from conftest import write_wav
from msl.library import Library


def test_list_saved_and_reloaded_without_missing_files(home, tmp_path):
    a = write_wav(str(tmp_path / "a.wav"))
    b = write_wav(str(tmp_path / "b.wav"))
    lib = Library()
    for p in (a, b):
        lib.add(lib.read_track(p, {}))
    path = str(tmp_path / "session.json")
    lib.save(path)
    import os
    os.remove(b)
    again = Library()
    assert again.load(path) == 1
    assert [r["name"] for r in again.rows()] == ["a.wav"]
    assert again.rows()[0]["duration"] == lib.rows()[0]["duration"]
