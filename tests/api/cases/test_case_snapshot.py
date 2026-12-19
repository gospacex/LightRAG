"""Case snapshot persistence (law-case-workbench kanban lane survival).

A case's status IS its kanban lane. The registry's optional JSON snapshot is
what keeps a lawyer-set lane (and the case itself) across a server restart:
without it the board drops to the single default workspace and the drag
feature looks like it disappeared.

Pins the contract documented in ``case_registry.py``: snapshot first, memory
second; fail loud on a write/read failure; preheat failures heal lazily.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from lightrag.api.case_registry import (
    CaseRegistry,
    CaseSnapshotError,
    SNAPSHOT_VERSION,
)

pytestmark = pytest.mark.offline


class _PreheatRegistry:
    """Minimal Wave 1 stand-in recording the workspaces restore preheats."""

    def __init__(self, fail_on: set[str] | None = None) -> None:
        self.calls: list[str] = []
        self.fail_on = fail_on or set()

    async def get_or_create(self, workspace: str):
        self.calls.append(workspace)
        if workspace in self.fail_on:
            raise RuntimeError("storage unavailable")
        return SimpleNamespace(workspace=workspace)

    async def remove(self, workspace: str):
        return None


def _snapshot(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


async def test_create_writes_snapshot_and_restore_reloads_the_case(tmp_path):
    path = tmp_path / "case_registry.json"
    cases = CaseRegistry(snapshot_path=path)
    await cases.create("case_a", "股权纠纷案", status="审理中")

    payload = _snapshot(path)
    assert payload["version"] == SNAPSHOT_VERSION
    assert payload["cases"][0]["workspace"] == "case_a"
    assert payload["cases"][0]["status"] == "审理中"

    preheat = _PreheatRegistry()
    restarted = CaseRegistry(workspace_registry=preheat, snapshot_path=path)
    assert await restarted.restore() == 1
    assert preheat.calls == ["case_a"]
    restored = await restarted.get("case_a")
    assert restored is not None
    assert restored.title == "股权纠纷案"
    assert restored.status == "审理中"


async def test_a_kanban_lane_move_survives_a_restart(tmp_path):
    """Dragging a card changes status through PUT /cases; restart keeps it."""
    path = tmp_path / "case_registry.json"
    cases = CaseRegistry(snapshot_path=path)
    await cases.create("case_a", "案一")
    await cases.update("case_a", status="已结案")

    restarted = CaseRegistry(snapshot_path=path)
    await restarted.restore()
    assert (await restarted.get("case_a")).status == "已结案"
    counts = (await restarted.stats())["status_counts"]
    assert counts["已结案"] == 1
    assert counts["待立案"] == 0


async def test_delete_removes_the_case_from_the_snapshot(tmp_path):
    path = tmp_path / "case_registry.json"
    cases = CaseRegistry(snapshot_path=path)
    await cases.create("case_a", "案一")
    await cases.create("case_b", "案二")
    await cases.delete("case_a")

    assert [c["workspace"] for c in _snapshot(path)["cases"]] == ["case_b"]
    restarted = CaseRegistry(snapshot_path=path)
    assert await restarted.restore() == 1
    assert [c.workspace for c in await restarted.list_cases()] == ["case_b"]


async def test_a_failed_snapshot_write_never_registers_the_case(tmp_path):
    """Fail loud: the memory state must not get ahead of the snapshot."""
    blocker = tmp_path / "not_a_directory"
    blocker.write_text("", encoding="utf-8")
    path = blocker / "case_registry.json"
    cases = CaseRegistry(snapshot_path=path)

    with pytest.raises(CaseSnapshotError):
        await cases.create("case_a", "案一")
    assert await cases.list_cases() == []
    assert not path.exists()


async def test_a_corrupt_or_unversioned_snapshot_fails_loud(tmp_path):
    path = tmp_path / "case_registry.json"
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(CaseSnapshotError):
        await CaseRegistry(snapshot_path=path).restore()

    path.write_text(json.dumps({"version": SNAPSHOT_VERSION}), encoding="utf-8")
    with pytest.raises(CaseSnapshotError):
        await CaseRegistry(snapshot_path=path).restore()

    path.write_text(json.dumps({"version": 999, "cases": []}), encoding="utf-8")
    with pytest.raises(CaseSnapshotError):
        await CaseRegistry(snapshot_path=path).restore()


async def test_a_missing_or_disabled_snapshot_starts_empty(tmp_path):
    assert await CaseRegistry().restore() == 0
    assert await CaseRegistry(snapshot_path=tmp_path / "absent.json").restore() == 0


async def test_a_preheat_failure_keeps_the_case_for_lazy_recovery(tmp_path):
    path = tmp_path / "case_registry.json"
    cases = CaseRegistry(snapshot_path=path)
    await cases.create("case_a", "案一", status="调查中")

    preheat = _PreheatRegistry(fail_on={"case_a"})
    restarted = CaseRegistry(workspace_registry=preheat, snapshot_path=path)
    assert await restarted.restore() == 1
    assert (await restarted.get("case_a")).status == "调查中"
    # The snapshot is untouched: the case is still there for the next restart.
    assert _snapshot(path)["cases"][0]["workspace"] == "case_a"
