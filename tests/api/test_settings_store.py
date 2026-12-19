"""Per-workspace settings store: defaults, merge semantics, schema refusal.

Covers ``lightrag/api/settings_store.py`` — the settings.json document a
workspace owns: fresh-workspace defaults, read-never-writes, whole-document
merge writes, the members list and permissions matrix shapes, and the
fail-closed validation that an unknown group/key/field or a wrong-typed value
raises before the file is touched.
"""

import json
import os

import pytest

pytestmark = pytest.mark.offline


@pytest.fixture
def working_dir(tmp_path):
    return str(tmp_path)


def test_fresh_workspace_reads_defaults(working_dir):
    """A workspace that never saved anything renders its defaults, with no file."""
    from lightrag.api.settings_store import load_settings

    document = load_settings(working_dir, "alpha")
    assert document["llm"]["model"] == ""
    assert document["llm"]["temperature"] == 0.7
    assert document["advanced"]["top_k"] == 60
    assert document["members"] == []
    assert document["permissions"]["admin"] == {
        "source": True,
        "graph": True,
        "analysis": True,
        "search": True,
        "board": True,
        "settings": True,
    }
    assert document["permissions"]["lead"]["settings"] is False
    assert not os.path.exists(
        os.path.join(working_dir, "alpha", "settings.json")
    ), "reading must not create the file"


def test_read_after_write_round_trips(working_dir):
    """A merged write, re-read, is the stored document (save/re-read consistency)."""
    from lightrag.api.settings_store import load_settings, write_settings

    stored = write_settings(
        working_dir,
        "beta",
        {
            "embedding": {"provider": "OpenAI", "dimensions": 3072},
            "members": [
                {"name": "张律师", "email": "zhang@lawfirm.com", "role": "lead"}
            ],
            "permissions": {"lead": {"settings": True}},
        },
    )
    assert stored["embedding"]["provider"] == "OpenAI"
    assert stored["embedding"]["model"] == ""
    assert load_settings(working_dir, "beta") == stored

    # member rows round-trip through JSON (no encoding loss)
    from lightrag.api.settings_store import settings_path

    with open(settings_path(working_dir, "beta"), encoding="utf-8") as handle:
        raw = json.load(handle)
    assert raw["members"][0]["name"] == "张律师"
    assert raw["members"][0]["email"] == "zhang@lawfirm.com"


def test_write_is_isolated_per_workspace(working_dir):
    """Two workspaces write the same key; neither sees the other's value."""
    from lightrag.api.settings_store import load_settings, write_settings

    write_settings(working_dir, "alpha", {"llm": {"model": "gpt-4o"}})
    write_settings(working_dir, "beta", {"llm": {"model": "claude-3-5-sonnet"}})
    assert load_settings(working_dir, "alpha")["llm"]["model"] == "gpt-4o"
    assert load_settings(working_dir, "beta")["llm"]["model"] == "claude-3-5-sonnet"

    write_settings(working_dir, "alpha", {"llm": {"model": "gpt-4o-mini"}})
    assert load_settings(working_dir, "beta")["llm"]["model"] == "claude-3-5-sonnet"


def test_scalar_updates_merge_over_stored_document(working_dir):
    """A batch write replaces only the keys it carries; siblings survive."""
    from lightrag.api.settings_store import write_settings

    write_settings(working_dir, "alpha", {"embedding": {"provider": "OpenAI"}})
    stored = write_settings(
        working_dir, "alpha", {"embedding": {"model": "text-embedding-3-small"}}
    )
    assert stored["embedding"]["provider"] == "OpenAI"
    assert stored["embedding"]["model"] == "text-embedding-3-small"


def test_members_write_replaces_the_whole_list(working_dir):
    """The members group is whole-list replacement, not per-member merge."""
    from lightrag.api.settings_store import load_settings, write_settings

    write_settings(
        working_dir,
        "alpha",
        {"members": [{"name": "甲", "email": "a@x.com", "role": "lead"}]},
    )
    stored = write_settings(
        working_dir,
        "alpha",
        {"members": [{"name": "乙", "email": "b@x.com", "role": "associate"}]},
    )
    assert stored["members"] == [{"name": "乙", "email": "b@x.com", "role": "associate"}]
    assert load_settings(working_dir, "alpha")["members"] == stored["members"]


def test_permissions_write_merges_role_by_role(working_dir):
    """A permission write touches only the listed role/permission pairs."""
    from lightrag.api.settings_store import load_settings, write_settings

    write_settings(working_dir, "alpha", {"permissions": {"lead": {"settings": True}}})
    stored = write_settings(
        working_dir,
        "alpha",
        {"permissions": {"lead": {"graph": False}}},
    )
    assert stored["permissions"]["lead"]["settings"] is True
    assert stored["permissions"]["lead"]["graph"] is False
    assert stored["permissions"]["admin"]["settings"] is True
    assert load_settings(working_dir, "alpha") == stored


@pytest.mark.parametrize(
    "updates, match",
    [
        ({"unknown_group": {}}, "Unknown settings group"),
        ({"llm": {"unknown_key": "x"}}, "Unknown settings key llm.unknown_key"),
        ({"llm": {"temperature": "hot"}}, "must be a number"),
        ({"llm": {"temperature": True}}, "must be a number"),
        ({"llm": {"provider": 5}}, "must be a string"),
        ({"members": "not-a-list"}, "must be an array"),
        ({"members": [{"no_fields": ""}]}, "missing field"),
        ({"members": [{"name": "x", "email": "y@z.com", "role": "lead",
                        "extra": 1}]}, "unknown fields"),
        ({"permissions": {"unknown_role": {}}}, "Unknown permission role"),
        ({"permissions": {"lead": {"unknown_perm": True}}}, "Unknown permission"),
        ({"permissions": {"lead": {"settings": "yes"}}}, "must be a boolean"),
    ],
)
def test_write_validation_refuses_bad_payloads(working_dir, updates, match):
    """Every schema breach raises before the file is touched (fail closed)."""
    from lightrag.api.settings_store import write_settings

    with pytest.raises(ValueError, match=match):
        write_settings(working_dir, "alpha", updates)


def test_unparseable_settings_file_raises(tmp_path):
    """Unparseable JSON is a loud RuntimeError, not a silent fallback."""
    import lightrag.api.settings_store as store

    workspace_dir = tmp_path / "alpha"
    workspace_dir.mkdir()
    (workspace_dir / "settings.json").write_text("{ not json", encoding="utf-8")

    with pytest.raises(RuntimeError, match="Cannot read settings"):
        store.load_settings(str(tmp_path), "alpha")


def test_bad_shaped_group_degrades_to_defaults(tmp_path, caplog):
    """A parseable file whose group is the wrong shape degrades (logged)."""
    import logging

    import lightrag.api.settings_store as store

    workspace_dir = tmp_path / "alpha"
    workspace_dir.mkdir()
    (workspace_dir / "settings.json").write_text(
        json.dumps({"members": "oops", "permissions": 7}), encoding="utf-8"
    )

    caplog.set_level(logging.WARNING, logger="lightrag")
    with caplog.at_level(logging.WARNING, logger="lightrag"):
        document = store.load_settings(str(tmp_path), "alpha")
    assert document["members"] == []
    assert document["permissions"]["lead"]["settings"] is False
    assert any("members" in record.message for record in caplog.records)
