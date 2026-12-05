import json
import os

from msl import settings as S


def test_every_setting_has_a_group_description_and_a_valid_default():
    groups = {g.key for g in S.GROUPS}
    keys = [s.key for s in S.SCHEMA]
    assert len(keys) == len(set(keys))
    for s in S.SCHEMA:
        assert s.group in groups and s.description and s.status in (S.LIVE, S.PLANNED)
        assert S.coerce(s, s.default) == s.default, s.key
    assert any(s.status == S.LIVE for s in S.SCHEMA) and any(s.status == S.PLANNED for s in S.SCHEMA)


def test_coerce_clamps_and_rejects():
    s = S.BY_KEY["view_seconds"]
    assert S.coerce(s, 999) == s.max and S.coerce(s, "4.4") == 4
    assert S.coerce(S.BY_KEY["decode_rate"], "48000") == 48000
    assert S.coerce(S.BY_KEY["theme"], "purple") == "light"
    assert S.coerce(S.BY_KEY["formats"], ["dsf", "nope"]) == ["dsf"]


def test_store_saves_and_carries_over_v2(home):
    v2 = os.path.join(str(home / "roaming"), "mass-synced-lyrics")
    os.makedirs(v2)
    with open(os.path.join(v2, "settings.json"), "w") as fh:
        json.dump({"theme": "dark", "ai_align_model": "large-v3", "collection": ["x"], "list_min_fit": 50}, fh)
    st = S.Store()
    assert st.migrated and st.get("theme") == "dark" and st.get("ai_align_model") == "large-v3"
    st.set("view_seconds", 12)
    st.set("last_folder", "C:/Music")
    again = S.Store()
    assert not again.migrated and again.get("view_seconds") == 12 and again.get("last_folder") == "C:/Music"
