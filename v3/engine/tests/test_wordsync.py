"""Word-synced lyrics: a found version's words and lines, with the times of the words heard."""


def test_found_lines_get_the_times_of_the_words_heard():
    from msl import lyrics as lyr, wordsync
    # the version found online: right words, lines 1 s late, no word times
    found = lyr.parse("[00:11.00]Only love never hesitates\n[00:15.00]Only trust has a price to pay\n[00:40.00]Bye")
    # heard: the right times, one word misheard ("trussed" for "trust")
    heard = [[10.0, 10.4, "Only", .9], [10.4, 10.9, "love", .9], [10.9, 11.4, "never", .9], [11.4, 12.4, "hesitates", .9],
             [14.0, 14.4, "Only", .9], [14.4, 14.9, "trussed", .9], [14.9, 15.2, "has", .9], [15.2, 15.3, "a", .9],
             [15.3, 15.7, "price", .9], [15.7, 15.9, "to", .9], [15.9, 16.6, "pay", .9]]
    ly, st = wordsync.word_sync(found, heard)
    assert ly.synced and ly.words and st == {"words": 12, "twins": 10, "letters": 0}
    w = [(x.text, x.start) for ln in ly.lines for x in ln.words]
    gaps = [ln for ln in ly.lines if not ln.text]
    assert gaps and gaps[0].start == 12.45                  # "hesitates" sung until 12.4: then a gap until the next line
    ly.lines = [ln for ln in ly.lines if ln.text]
    assert w[:4] == [("Only", 10.0), ("love", 10.4), ("never", 10.9), ("hesitates", 11.4)]
    assert ly.lines[1].start == 14.0 and w[4] == ("Only", 14.0) and 14.0 < w[5][1] < 14.9   # "trust": between
    assert w[-2] == ("pay", 15.9)                                              # not drawn out towards the next line
    assert ly.lines[2].text == "Bye" and abs(ly.lines[2].start - 39.0) < 0.6     # nothing heard: shifted like the lines before
    # back to enhanced LRC
    assert "<00:10.40>love" in lyr.to_lrc(ly)


def test_a_silence_in_a_found_line_isnt_filled_with_its_words():
    from msl import lyrics as lyr, wordsync
    # the version: one line at 20 s, the next at 45 s (an instrumental between, not marked)
    found = lyr.parse("[00:20.00]And you won't think that\n[00:45.00]I will not vanish")
    heard = [[20.0, 20.3, "And", .9], [20.3, 20.6, "you", .9], [45.0, 45.3, "I", .9], [45.3, 45.6, "will", .9],
             [45.6, 45.9, "not", .9], [45.9, 46.8, "vanish", .9]]
    spans = [[19.95, 22.0], [44.95, 47.0]]                  # singing: until 22 s, then from 45 s
    ly, _ = wordsync.word_sync(found, heard, spans=spans)
    first = ly.lines[0]
    assert [w.text for w in first.words] == ["And", "you", "won't", "think", "that"]
    assert all(20.0 <= w.start < 22.0 for w in first.words), first.words          # in the singing, not the silence
    assert ly.lines[1].text == "" and abs(ly.lines[1].start - 22.05) < 0.01      # the line ends with its singing
    assert ly.lines[2].start == 45.0
    assert "[00:22.05]\n" in lyr.to_lrc(ly) + "\n"                               # kept as a gap in the LRC
