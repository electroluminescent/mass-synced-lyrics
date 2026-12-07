"""Word timing (snapping to sung sounds), onset detection, and the vocals separator's STFT."""
import numpy as np

from msl import heard, vocals


def test_onsets_found_where_sounds_start():
    rate = heard.SAMPLE_RATE
    a = np.zeros(rate * 3, dtype="float32")
    for start in (0.5, 1.4, 2.2):                         # three short tones
        i = int(start * rate)
        t = np.arange(int(0.3 * rate)) / rate
        a[i:i + len(t)] = 0.5 * np.sin(2 * np.pi * 600 * t)
    ons = [o[0] for o in heard.onsets(a)]
    for start in (0.5, 1.4, 2.2):
        assert any(abs(o - start) < 0.03 for o in ons), (start, ons)


def test_snap_moves_starts_to_close_onsets_and_keeps_order():
    words = [[0.42, 0.9, "one", 0.9], [1.55, 2.0, "two", 0.8], [3.0, 3.4, "far", 0.7]]
    ons = [[0.5, 1.0], [1.4, 0.8], [2.0, 1.0]]
    out = heard.snap_to_onsets(words, ons)
    assert [w[0] for w in out] == [0.5, 1.4, 3.0]          # "far" has no onset close by: unchanged
    t = heard.timed({"raw": words, "onsets": ons, "model": "small"}, "whisper")
    assert t["words"][0][0] == 0.42 and t["timing"] == "whisper" and "raw" not in t


def test_vocals_stft_round_trip():
    sp = vocals._Spec(7680, 1024)
    x = np.random.default_rng(1).standard_normal((2, 1024 * 255)).astype("float32")
    y = sp.istft(sp.stft(x), x.shape[1])
    assert np.abs(x - y)[:, 4000:-4000].max() < 1e-4


def test_words_get_the_gaps_that_are_sung():
    import numpy as np
    from msl import heard
    sr = 16000
    a = np.zeros(sr * 5, "float32")
    t = np.arange(sr * 5) / sr
    for s, e in ((1.0, 1.6), (2.2, 3.0), (3.5, 4.2)):            # three sung stretches, quiet between
        m = (t >= s) & (t < e)
        a[m] = 0.3 * np.sin(2 * np.pi * 330 * t[m])
    a += 0.0005 * np.random.default_rng(1).standard_normal(len(a)).astype("float32")
    spans = heard.voiced(a)
    assert [[round(x, 1) for x in sp] for sp in spans] == [[1.0, 1.6], [2.2, 3.0], [3.5, 4.2]], spans
    # Whisper's words touch; the second runs over the pause before the third (its boundary is late)
    words = [[0.9, 2.2, "one", 0.9], [2.2, 3.7, "two", 0.9], [3.7, 4.4, "three", 0.9]]
    got = heard.trim_to_voice(words, spans)
    assert abs(got[0][1] - 1.63) < 0.03                         # "one" ends where the singing stops
    assert abs(got[1][0] - 2.17) < 0.03                         # "two" starts where it starts again
    assert abs(got[1][1] - 3.03) < 0.03 and abs(got[2][0] - 3.47) < 0.03   # the pause splits "two" / "three"
    assert [w[2] for w in got] == ["one", "two", "three"]
    # kept with the result: switching gaps off gives Whisper's times back without listening again
    res = {"raw": words, "onsets": [], "voiced": spans, "source": "vocals"}
    assert heard.timed(res, "whisper", gaps=False)["words"] == words
    assert heard.timed(res, "whisper", gaps=True)["words"] == got


def test_a_word_started_during_a_held_note_moves_after_the_pause():
    from msl import heard
    # "hurricane" is held from 87.9 s to 90.6 s; "I" comes after a breath at 90.8 s. Whisper starts "I" at
    # 90.22 (during the held note) and "would" at 90.98: "I" belongs after the breath, "hurricane" keeps its end.
    spans = [[87.94, 90.59], [90.79, 94.71]]
    words = [[89.6, 90.22, "hurricane", 0.9], [90.22, 90.98, "I", 0.9], [90.98, 91.28, "would", 0.9]]
    got = heard.trim_to_voice(words, spans)
    assert abs(got[0][1] - 90.62) < 0.02 and abs(got[1][0] - 90.76) < 0.02 and got[2][0] == 90.98, got
    # snapping to sung sounds afterwards doesn't put it back
    res = {"raw": words, "onsets": [[90.16, 1.0], [90.78, 0.9]], "voiced": spans, "source": "vocals"}
    w = heard.timed(res, "onsets", gaps=True)["words"]
    assert w[1][0] >= 90.7 and w[0][1] >= 90.55, w


def test_a_line_started_inside_the_held_note_before_it_starts_after_the_breath():
    from msl import heard
    # "…price to pay" with "pay" held from 71.08 to 72.28, a breath, then "Like a flower" from 72.71 s. Whisper
    # moves on to "Like" at 71.46 (inside the held "pay"); "a" (72.98) and "flower" it times well.
    spans = [[70.61, 70.95], [71.08, 72.28], [72.71, 73.11], [73.2, 74.77]]
    words = [[70.86, 71.0, "to", 0.9], [71.0, 71.46, "pay", 0.9], [71.46, 72.98, "Like", 0.9],
             [72.98, 73.36, "a", 0.9], [73.36, 73.78, "flower", 0.9]]
    got = heard.retime(words, "whisper", [], spans)
    by = {w[2]: w for w in got}
    assert by["pay"][1] >= 72.28 and abs(by["Like"][0] - 72.68) < 0.03, got     # the line starts after the breath
    assert by["a"][0] >= by["Like"][1] - 1e-6 and abs(by["flower"][0] - 73.36) < 0.01
    # a word in the middle of a line (not capitalised) isn't moved this way
    mid = [[71.0, 71.46, "pay", 0.9], [71.46, 72.98, "like", 0.9], [72.98, 73.36, "a", 0.9]]
    assert heard.line_starts_after_breath(mid, spans) == mid


def _fake_emissions(T, letters_at, vocab):
    """Letter log-probabilities: blank everywhere, except each (frame, letter) given, which is sure."""
    import numpy as np
    lp = np.full((T, 32), -12.0, "float32")
    lp[:, 0] = -0.01                                    # blank
    for f, ch in letters_at:
        lp[f, :] = -12.0
        lp[f, vocab[ch]] = -0.01
    return lp


def test_words_are_aligned_where_their_letters_are_sung():
    from msl import align, heard
    vocab = {"<pad>": 0, "|": 4, **{c: i for i, c in enumerate("ETAONIHSRDLUMWCFGYPBVKJXQZ'", start=5)}}
    # "pay" sung at 1.00 s (held), "Like" at 2.70 s: Whisper starts "Like" at 1.46 s, in the held "pay"
    sung = [(50, "P"), (52, "A"), (55, "Y"), (135, "L"), (137, "I"), (139, "K"), (141, "E")]
    lp = _fake_emissions(200, sung, vocab)
    words = [[1.0, 1.46, "pay", 0.9], [1.46, 2.98, "Like", 0.9]]
    times = align.align(words, lp, vocab, band=1.0)
    assert times[0][0] == 1.0 and abs(times[1][0] - 2.70) < 0.001, times
    # a word outside its band can't be placed there: nothing is made up
    far = [[0.0, 0.3, "pay", 0.9], [3.3, 3.9, "Like", 0.9]]
    assert align.align(far, lp, vocab, band=0.5) == [None, None]
    # shown: each word starts when the stretch of singing it opens starts (its letter is recognised a little
    # later), and lasts while it's sung (the voiced stretch) or until the next word starts
    w = align.aligned_words(words, [[0.98, 2.3], [2.68, 3.2]], times)
    assert w[0][0] == 0.98 and abs(w[0][1] - 2.33) < 0.01 and w[1][0] == 2.68 and abs(w[1][1] - 3.23) < 0.01, w
    # the timing uses it once it's there; until then (or not English) the words are snapped, and it says so
    res = {"raw": words, "onsets": [], "voiced": [[0.98, 2.3], [2.68, 3.2]], "language": "en"}
    assert heard.timed(res, "align")["align_needed"] is True
    assert heard.timed({**res, "language": "fr"}, "align")["align_needed"] is False
    got = heard.timed({**res, "aligned": times, "aligned_v": heard.ALIGNED_VERSION}, "align")
    assert got["timing"] == "align" and got["words"][1][0] == 2.68


def test_a_word_is_sung_in_one_go_its_letters_on_one_side_of_a_breath():
    from msl import align
    vocab = {"<pad>": 0, "|": 4, **{c: i for i, c in enumerate("ETAONIHSRDLUMWCFGYPBVKJXQZ'", start=5)}}
    # "you're": its Y heard in the held note before a breath (at 1.0 s), the rest after it (from 2.0 s)
    lp = _fake_emissions(200, [(50, "Y"), (100, "O"), (102, "U"), (104, "'"), (106, "R"), (108, "E")], vocab)
    words = [[1.0, 2.4, "you're", 0.9]]
    spans = [[0.5, 1.2], [1.95, 2.6]]
    assert align.align(words, lp, vocab, band=1.0)[0][0] == 1.0            # without the singing: from the Y
    got = align.align(words, lp, vocab, band=1.0, spans=spans)[0]
    assert abs(got[0] - 2.0) < 0.001 and got[1] > 2.1, got                  # with it: after the breath


def test_whispers_sign_offs_heard_in_music_are_left_out():
    from msl import heard
    words = [[10.0, 10.4, "Only", 0.9, 0], [10.4, 10.8, "love", 0.9, 0],
             [40.0, 40.5, "Thank", 0.05, 1], [40.5, 40.9, "you.", 0.99, 1],                # alone, in the music
             [70.0, 71.0, "Transcription", 0.2, 2], [71.0, 71.1, "by", 0.9, 2], [71.1, 72.0, "CastingWords", 0.9, 2],
             [90.0, 90.3, "and", 0.9, 3], [90.3, 90.6, "thank", 0.95, 4], [90.6, 90.9, "you", 0.95, 4],
             [90.9, 91.3, "too", 0.9, 5]]                                                  # sung: kept
    kept, n = heard.drop_hallucinations(words)
    assert n == 5 and [w[2] for w in kept] == ["Only", "love", "and", "thank", "you", "too"], kept
