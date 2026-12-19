"""Process-level case registry contract (law-case-workbench, Task 1).

Pins the registry the ``/cases`` routes consume: case creation preheats the
workspace through the Wave 1 ``get_or_create`` channel, deletion unregisters
it (pipeline-busy refusal keeps the data), mirror statistics refresh on
document events, and the fail-closed validation rules (title, status,
workspace name, default-workspace reservation, duplicate case).
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from lightrag.api.case_registry import (
    CASE_STATUSES,
    CaseConflictError,
    CaseNotFoundError,
    CaseRecord,
    CaseRegistry,
    InvalidCaseError,
)
from lightrag.api.workspace_registry import (
    WorkspaceBusyError,
    WorkspaceEntry,
    WorkspaceRegistry,
)

pytestmark = pytest.mark.offline


class _FakeDocStatus:
    """In-memory doc_status exposing the one method refresh_mirror reads."""

    def __init__(self, counts: dict[str, int] | None = None, fail: bool = False):
        self.counts = dict(counts or {})
        self.fail = fail

    async def get_all_status_counts(self):
        if self.fail:
            raise RuntimeError("doc_status unavailable")
        return dict(self.counts)


def _fake_rag(
    workspace: str,
    counts: dict[str, int] | None = None,
    fail: bool = False,
) -> SimpleNamespace:
    async def _finalize_storages():
        return None

    return SimpleNamespace(
        workspace=workspace,
        doc_status=_FakeDocStatus(counts, fail),
        finalize_storages=_finalize_storages,
    )


def _workspace_registry(entries: dict[str, SimpleNamespace]) -> WorkspaceRegistry:
    """A real Wave 1 registry over fake rags; entries pre-built, never rebuilt."""
    initial = {
        workspace: WorkspaceEntry(
            rag=rag, doc_manager=SimpleNamespace(workspace=workspace)
        )
        for workspace, rag in entries.items()
    }
    return WorkspaceRegistry(
        rag_factory=lambda ws: initial[ws].rag,
        doc_manager_factory=lambda ws: SimpleNamespace(workspace=ws),
        initial_entries=initial,
    )


async def _with_pipeline_status(workspace: str, action):
    """Bootstrap the shared pipeline_status namespace, run ``action``, tear down."""
    from lightrag.kg.shared_storage import (
        finalize_share_data,
        get_namespace_data,
        initialize_pipeline_status,
        initialize_share_data,
    )

    initialize_share_data()
    try:
        await initialize_pipeline_status(workspace=workspace)
        pipeline_status = await get_namespace_data(
            "pipeline_status", workspace=workspace
        )
        await action(pipeline_status)
    finally:
        finalize_share_data()


# ---------------------------------------------------------------------------
# Creation: workspace registration + list visibility
# ---------------------------------------------------------------------------


async def test_create_preheats_workspace_and_lists_the_case():
    """A created case is registered, its workspace entry preheated, and listed."""
    rag = _fake_rag("case_a")
    workspace_registry = _workspace_registry({"case_a": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)

    record = await cases.create("case_a", "股权纠纷案", case_number="2026民初1号")

    assert isinstance(record, CaseRecord)
    assert record.title == "股权纠纷案"
    assert record.status == CASE_STATUSES[0]
    # Creation linkage: the Wave 1 channel built/kept the workspace instance.
    assert workspace_registry.get("case_a") is not None
    listed = await cases.list_cases()
    assert [case.workspace for case in listed] == ["case_a"]
    assert (await cases.get("case_a")).title == "股权纠纷案"


async def test_create_accepts_unicode_workspace_name():
    """A Chinese workspace name is a legal case name (the Wave 1 name rule)."""
    cases = CaseRegistry()
    record = await cases.create("工作区案件", "案二")

    assert record.workspace == "工作区案件"
    assert (await cases.get("工作区案件")) is not None


async def test_create_without_workspace_registry_still_records():
    """Unwired mode (test rigs, single-workspace servers) keeps cases."""
    cases = CaseRegistry()
    record = await cases.create("solo", "案三")

    assert record.workspace == "solo"
    assert (await cases.get("solo")) is not None


# ---------------------------------------------------------------------------
# Deletion: unregistration + busy refusal
# ---------------------------------------------------------------------------


async def test_delete_unregisters_workspace():
    """A deleted case drops its record and its workspace entry."""
    rag = _fake_rag("case_del")
    workspace_registry = _workspace_registry({"case_del": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_del", "案四")

    async def _delete(pipeline_status):
        removed = await cases.delete("case_del")

        assert removed.title == "案四"
        assert await cases.get("case_del") is None
        assert (await cases.list_cases()) == []
        assert workspace_registry.get("case_del") is None

    await _with_pipeline_status("case_del", _delete)


async def test_delete_refuses_while_pipeline_busy_and_retains_data():
    """A busy pipeline refuses deletion: case and workspace entry both stay."""
    rag = _fake_rag("case_busy")
    workspace_registry = _workspace_registry({"case_busy": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_busy", "案五")

    async def _busy_delete(pipeline_status):
        pipeline_status["busy"] = True
        pipeline_status["busy_owner"] = {"token": "p", "kind": "processing"}
        with pytest.raises(WorkspaceBusyError):
            await cases.delete("case_busy")
        # Data retained, workspace not unregistered — retryable once idle.
        assert (await cases.get("case_busy")).title == "案五"
        assert workspace_registry.get("case_busy") is not None

        pipeline_status["busy"] = False
        removed = await cases.delete("case_busy")
        assert removed.title == "案五"
        assert workspace_registry.get("case_busy") is None

    await _with_pipeline_status("case_busy", _busy_delete)


async def test_delete_ignores_evicted_workspace_entry():
    """A workspace entry already evicted (LRU) still lets its case be deleted."""
    rag = _fake_rag("case_evicted")
    workspace_registry = _workspace_registry({"case_evicted": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_evicted", "案六")

    async def _evict_and_delete(pipeline_status):
        workspace_registry.remove("case_evicted")  # entry evicted
        removed = await cases.delete("case_evicted")
        assert removed.workspace == "case_evicted"
        assert await cases.get("case_evicted") is None

    await _with_pipeline_status("case_evicted", _evict_and_delete)


async def test_delete_unknown_case_raises():
    cases = CaseRegistry()

    with pytest.raises(CaseNotFoundError):
        await cases.delete("no_such_case")


# ---------------------------------------------------------------------------
# Validation: fail-closed creation rules
# ---------------------------------------------------------------------------


async def test_create_rejects_empty_title():
    cases = CaseRegistry()

    for title in ("", "   "):
        with pytest.raises(InvalidCaseError):
            await cases.create("case_t", title)


async def test_create_rejects_duplicate_workspace():
    """The same workspace cannot become two cases (conflict, not overwrite)."""
    cases = CaseRegistry()
    await cases.create("case_d", "案七")

    with pytest.raises(CaseConflictError):
        await cases.create("case_d", "另一个标题")


async def test_create_rejects_unknown_status():
    cases = CaseRegistry()

    with pytest.raises(InvalidCaseError):
        await cases.create("case_s", "案八", status="归档中")


@pytest.mark.parametrize("status", CASE_STATUSES)
async def test_create_accepts_every_status(status):
    cases = CaseRegistry()

    record = await cases.create("case_s", "案九", status=status)

    assert record.status == status


async def test_create_rejects_default_workspace():
    """The server's default workspace is reserved: it serves header-less requests."""
    cases = CaseRegistry(default_workspace="default")

    with pytest.raises(InvalidCaseError):
        await cases.create("default", "案十")


@pytest.mark.parametrize("workspace", ["", "../escape", "case with space"])
async def test_create_rejects_illegal_workspace_name(workspace):
    cases = CaseRegistry()

    with pytest.raises(InvalidCaseError):
        await cases.create(workspace, "案十一")


# ---------------------------------------------------------------------------
# Update: human-editable metadata, no automatic transitions
# ---------------------------------------------------------------------------


async def test_update_edits_status_and_metadata_without_touching_mirror():
    """PUT semantics: given fields change, mirrors do not, updated_at stamps once."""
    cases = CaseRegistry()
    await cases.create("case_u", "案十二", lead_lawyer="张三")
    before = await cases.get("case_u")

    updated = await cases.update(
        "case_u",
        status="审理中",
        case_number="2026民初12号",
        deadline="2026-06-30",
        amount="100万元",
    )

    assert updated.title == "案十二"
    assert updated.status == "审理中"
    assert updated.case_number == "2026民初12号"
    assert updated.lead_lawyer == "张三"
    assert updated.deadline == "2026-06-30"
    assert updated.amount == "100万元"
    assert updated.uploaded_count == before.uploaded_count
    assert updated.ai_analysis_ratio == before.ai_analysis_ratio
    assert updated.created_at == before.created_at
    assert updated.updated_at >= before.updated_at


async def test_update_rejects_empty_title_and_unknown_status():
    cases = CaseRegistry()
    await cases.create("case_u2", "案十三")

    with pytest.raises(InvalidCaseError):
        await cases.update("case_u2", title="  ")
    with pytest.raises(InvalidCaseError):
        await cases.update("case_u2", status="调查中2")
    # The failed edits left the record untouched.
    record = await cases.get("case_u2")
    assert record.title == "案十三"
    assert record.status == CASE_STATUSES[0]


async def test_update_unknown_case_raises():
    cases = CaseRegistry()

    with pytest.raises(CaseNotFoundError):
        await cases.update("no_such_case", status="调查中")


# ---------------------------------------------------------------------------
# Mirror statistics refresh hook
# ---------------------------------------------------------------------------


async def test_refresh_mirror_recomputes_stats_from_documents():
    """The document-event hook heals uploaded_count and ai_analysis_ratio."""
    rag = _fake_rag("case_m", counts={"pending": 1, "processing": 1, "processed": 2})
    workspace_registry = _workspace_registry({"case_m": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_m", "案十四")
    record = await cases.get("case_m")
    assert record.uploaded_count == 0
    assert record.ai_analysis_ratio == 0.0

    await cases.refresh_mirror("case_m")

    healed = await cases.get("case_m")
    assert healed.uploaded_count == 4
    assert healed.ai_analysis_ratio == 0.5
    # Mirror refresh is a document event, not a metadata edit.
    assert healed.updated_at == record.updated_at


async def test_refresh_mirror_keeps_stale_values_on_failure():
    """A failing doc_status read keeps the healed mirrors; the hook never raises."""
    rag = _fake_rag("case_m2")
    workspace_registry = _workspace_registry({"case_m2": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_m2", "案十五")
    rag.doc_status.fail = True

    await cases.refresh_mirror("case_m2")

    record = await cases.get("case_m2")
    assert record.uploaded_count == 0
    assert record.ai_analysis_ratio == 0.0

    # Heal once, then let the read fail: the healed value is retained.
    rag.doc_status.fail = False
    rag.doc_status.counts = {"processed": 3}
    await cases.refresh_mirror("case_m2")
    assert (await cases.get("case_m2")).uploaded_count == 3
    rag.doc_status.fail = True
    await cases.refresh_mirror("case_m2")
    assert (await cases.get("case_m2")).uploaded_count == 3


async def test_refresh_mirror_without_live_instance_keeps_stale_values():
    """A workspace whose instance is gone keeps stale mirrors (heals later)."""
    rag = _fake_rag("case_m3", counts={"processed": 5})
    workspace_registry = _workspace_registry({"case_m3": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    await cases.create("case_m3", "案十六")
    await cases.refresh_mirror("case_m3")
    assert (await cases.get("case_m3")).uploaded_count == 5

    async def _evict(pipeline_status):
        workspace_registry.remove("case_m3")  # evict the instance
        await cases.refresh_mirror("case_m3")
        assert (await cases.get("case_m3")).uploaded_count == 5

    await _with_pipeline_status("case_m3", _evict)


async def test_refresh_mirror_on_non_case_is_noop():
    """Refreshing a workspace that is not a case touches nothing."""
    rag = _fake_rag("not_a_case", counts={"processed": 9})
    workspace_registry = _workspace_registry({"not_a_case": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)

    await cases.refresh_mirror("not_a_case")

    assert await cases.list_cases() == []


# ---------------------------------------------------------------------------
# Aggregation
# ---------------------------------------------------------------------------


async def test_stats_aggregates_per_status_lane():
    """The kanban aggregate: total plus a zero-filled count per status lane."""
    cases = CaseRegistry()
    lanes = list(CASE_STATUSES)
    for workspace, status in zip(
        [f"case_{i}" for i in range(6)],
        [lanes[0], lanes[0], lanes[1], lanes[2], lanes[2], lanes[3]],
    ):
        await cases.create(workspace, f"案{workspace}", status=status)

    stats = await cases.stats()

    assert stats["total"] == 6
    assert stats["status_counts"] == {
        "待立案": 2,
        "调查中": 1,
        "审理中": 2,
        "已结案": 1,
        "已归档": 0,
    }


async def test_list_cases_status_filter():
    cases = CaseRegistry()
    await cases.create("case_f1", "案甲", status="调查中")
    await cases.create("case_f2", "案乙", status="已结案")

    assert [case.workspace for case in await cases.list_cases()] == [
        "case_f1",
        "case_f2",
    ]
    assert [case.workspace for case in await cases.list_cases(status="调查中")] == [
        "case_f1"
    ]
    assert await cases.list_cases(status="审理中") == []


async def test_get_returns_none_for_non_case():
    cases = CaseRegistry()

    assert await cases.get("not_a_case") is None


async def test_list_cases_rejects_unknown_status_filter():
    cases = CaseRegistry()

    with pytest.raises(InvalidCaseError):
        await cases.list_cases(status="归档")
