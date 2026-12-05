"""The engine as the window sees it: ingest a folder, open a song, ask for a playback copy."""
import time

from conftest import write_dsf, write_wav
from msl.backend import Backend
from msl.server import Server


class Out:
    def __init__(self):
        self.lines = []

    def write(self, s):
        self.lines.append(s)

    def flush(self):
        pass


def harness():
    import json
    out = Out()
    srv = Server(out)
    srv.backend = Backend(srv)
    def call(method, **params):
        n = len(out.lines)
        srv.handle_line(json.dumps({"id": 1, "method": method, "params": params}))
        for _ in range(400):
            srv.loop.run_once(0.02)
            for ln in out.lines[n:]:
                m = json.loads(ln)
                if m.get("id") == 1:
                    if "error" in m:
                        raise RuntimeError(m["error"])
                    return m["result"]
        raise TimeoutError(method)
    def pump(secs=0.5):
        end = time.monotonic() + secs
        while time.monotonic() < end:
            srv.loop.run_once(0.02)
    def events(name):
        return [json.loads(x)["data"] for x in out.lines if json.loads(x).get("event") == name]
    return srv, call, pump, events


def test_ingest_open_and_copy(home, tmp_path):
    music = tmp_path / "Music" / "Album"
    music.mkdir(parents=True)
    write_wav(str(music / "01 - One.wav"))
    write_dsf(str(music / "02 - Two.dsf"))
    (music / "01 - One.lrc").write_text("[00:00.50]Hello\n[00:01.20]There\n", encoding="utf-8")
    (music / "Two.lrc").write_text("[00:00.10]Dee\n", encoding="utf-8")
    (music / "notes.txt").write_text("x")
    srv, call, pump, events = harness()
    init = call("app.init")
    assert any(s["key"] == "show_heard" for s in init["schema"]["settings"])
    assert call("ingest", paths=[str(tmp_path / "Music")], open=True)["job"] == 1
    for _ in range(100):
        pump(0.05)
        if any(e["state"] == "done" for e in events("ingest")):
            break
    done = [e for e in events("ingest") if e["state"] == "done"][0]
    assert done["added"] == 2 and done["open"] is True
    rows = call("library.rows")
    assert [r["name"] for r in rows] == ["01 - One.wav", "02 - Two.dsf"]
    assert rows[0]["lyrics"]["folder"] == 1 and rows[1]["lyrics"]["folder"] == 1 and rows[1]["dsd"]
    opened = call("track.open", id=rows[0]["id"])
    assert [c["label"] for c in opened["candidates"]] == ["01 - One.lrc"]
    assert opened["candidates"][0]["lines"][1]["text"] == "There" and opened["heard"]["status"] in ("none", "unavailable")
    path = call("audio.copy", id=rows[1]["id"])
    assert path.endswith(".wav")
    assert call("settings.set", key="decode_rate", value="48000") == 48000
