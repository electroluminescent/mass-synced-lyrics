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
