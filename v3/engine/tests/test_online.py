"""Synced lyrics online: ranking, cleaning, and the search across services (services faked: no network)."""


def test_ranking_prefers_the_same_recording():
    from msl import online
    s = lambda t, a, d: online.match_score("Let It Happen", "Tame Impala", 467.6, t, a, d)  # noqa: E731
    assert s("Let It Happen", "Tame Impala", 468) > 0.9
    assert s("Let It Happen", "Tame Impala", 256) == 0                    # the radio edit: another recording
    assert s("Let It Happen (Soulwax Remix)", "Tame Impala", 467) < s("Let It Happen", "Tame Impala", 467) - 0.2
    assert s("Let It Happen", "Someone Else", 468) < s("Let It Happen", "Tame Impala; Tame Impala", 468)
    assert s("Something Else", "Tame Impala", 468) < 0.6


def test_netease_credit_lines_are_left_out():
    from msl import online
    lrc = "[00:00.000] 作词 : Kevin Parker\n[00:01.000] 作曲 : Kevin Parker\n[00:28.100]It's always around me"
    assert online._clean_lrc(lrc) == "[00:28.100]It's always around me"


def test_find_merges_services_best_first_and_counts_copies_once(monkeypatch, home):
    from msl import online
    lrc = "[00:10.00]Only love never hesitates\n[00:14.00]Only trust has a price to pay"
    other = "[00:11.00]Only love never hesitates\n[00:15.00]Only trust has a price to pay\n[00:19.00]Like a flower"

    def lrclib(*a):
        yield {"id": "1", "title": "Flower in a Hurricane", "artist": "Justice", "album": "A", "duration": 225, "text": lambda: lrc}
        yield {"id": "2", "title": "Flower in a Hurricane", "artist": "Justice", "album": "B", "duration": 225, "text": lambda: lrc}
        yield {"id": "3", "title": "Flower in a Hurricane (Live)", "artist": "Justice", "album": "", "duration": 226, "text": lambda: other}

    def netease(*a):
        yield {"id": "9", "title": "Flower in a Hurricane", "artist": "Justice", "album": "N", "duration": 224.5, "text": lambda: other}
        raise RuntimeError("the service went away")                     # one service failing doesn't stop the rest

    monkeypatch.setattr(online, "_SEARCH", {"lrclib": lrclib, "netease": netease})
    logs = []
    got = online.find("Flower in a Hurricane", "Justice", "", 224.9, services=("lrclib", "netease"), limit=5,
                      rpm=10_000, log=logs.append)
    assert [c.key for c in got] == ["lrclib:1", "netease:9"], [c.key for c in got]   # copy of 1 once; live dropped as a copy of 9
    assert all(c.lyrics.synced for c in got) and any("went away" in m for m in logs)
    assert online.find("Flower in a Hurricane", "Justice", "", 224.9, services=("lrclib",), limit=1, rpm=10_000)[0].key == "lrclib:1"
    # kept per song: the same versions come back without searching
    song = home / "song.wav"
    song.write_bytes(b"RIFF")
    online.save(str(song), got)
    back = online.cached(str(song), 224.9)
    assert [c.key for c in back] == ["lrclib:1", "netease:9"] and back[0].lyrics.lines[0].text == "Only love never hesitates"


def test_versions_are_ranked_by_how_well_they_fit_what_was_heard():
    from msl import online, lyrics as lyr
    from msl.sources import Candidate
    heard = []
    t = 10.0
    for line in ("only love never hesitates", "only trust has a price to pay", "like a flower in a hurricane",
                 "we see the sun rise into another day"):
        for w in line.split():
            heard.append([t, t + 0.3, w, 0.9])
            t += 0.4
        t += 2.0
    starts = [heard[0][0], heard[4][0], heard[11][0], heard[17][0]]
    text = lambda shift: "\n".join(f"[00:{s + shift:05.2f}]{ln}" for s, ln in zip(starts, (  # noqa: E731
        "Only love never hesitates", "Only trust has a price to pay", "Like a flower in a hurricane",
        "We see the sun rise into another day")))
    off = Candidate("lrclib:1", "lrclib", "LRCLIB: off", lyr.parse(text(1.5)))
    good = Candidate("lrclib:2", "lrclib", "LRCLIB: good", lyr.parse(text(0.05)))
    ranked = online.rank_by_heard([off, good], heard)
    assert [c.key for c in ranked] == ["lrclib:2", "lrclib:1"]
    assert ranked[0].label == "LRCLIB 100%" and ranked[1].label == "LRCLIB 0%"
    assert "100% of 4 lines within 0.5 s" in ranked[0].detail and "late by 1.50 s" in ranked[1].detail   # its lines come 1.5 s after the singing
