from msl import lyrics as lyr


def test_lrc_lines_ends_and_gaps():
    ly = lyr.parse("[ti:Song]\n[00:01.00]One\n[00:03.50]Two\n[00:05.00]\n[00:07.25]Three", duration=10)
    assert ly.synced and ly.tags["ti"] == "Song"
    assert [(l.start, l.end, l.text) for l in ly.lines] == [(1.0, 3.5, "One"), (3.5, 5.0, "Two"), (5.0, 7.25, ""),
                                                            (7.25, 10, "Three")]


def test_repeated_timestamps_and_offset():
    ly = lyr.parse("[offset:+500]\n[00:10.00][00:40.00]Chorus\n[00:20.00]Verse")
    assert [(round(l.start, 2), l.text) for l in ly.lines] == [(9.5, "Chorus"), (19.5, "Verse"), (39.5, "Chorus")]


def test_enhanced_word_times():
    ly = lyr.parse("[00:12.00]<00:12.00>Paper <00:12.50>boats <00:13.10>sail")
    ln = ly.lines[0]
    assert ly.words and ln.text == "Paper boats sail"
    assert [(w.start, w.text) for w in ln.words] == [(12.0, "Paper"), (12.5, "boats"), (13.1, "sail")]
    assert lyr.parse(lyr.to_lrc(ly)).lines[0].words[1].start == 12.5


def test_plain_text_is_unsynced():
    ly = lyr.parse("Just words\nNo times\n")
    assert not ly.synced and [l.text for l in ly.lines] == ["Just words", "No times"]
    assert all(l.start is None for l in ly.lines)


def test_sylt_lines_and_words():
    ly = lyr.from_sylt([("One", 1000), (" two", 1500), ("\nThree", 3000)])
    assert ly.synced and ly.words
    assert [(l.start, l.text) for l in ly.lines] == [(1.0, "One two"), (3.0, "Three")]
    assert [w.start for w in ly.lines[0].words] == [1.0, 1.5]


def test_decode_bytes():
    assert lyr.decode_bytes("é".encode("utf-8")) == "é"
    assert lyr.decode_bytes(b"\xef\xbb\xbfa") == "a"
    assert lyr.decode_bytes("é".encode("utf-16")) == "é"
    assert lyr.decode_bytes(b"caf\xe9") == "café"


def test_a_tag_without_a_word_is_a_pause():
    from msl import lyrics as lyr
    ln = lyr.parse("[00:01.00]<00:01.00>Hello <00:01.50> <00:02.00>world <00:02.60>").lines[0]
    assert [w.to_json() for w in ln.words] == [[1.0, "Hello"], [1.5, ""], [2.0, "world"], [2.6, ""]]
    assert ln.text == "Hello world"
    assert lyr.to_lrc(lyr.parse("[00:01.00]<00:01.00>Hello <00:01.50> <00:02.00>world <00:02.60>")) == \
        "[00:01.00]<00:01.00>Hello <00:01.50> <00:02.00>world <00:02.60>"
