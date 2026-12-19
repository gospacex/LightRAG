"""HTTP surface of the ``/cases`` routes (law-case-workbench, Task 2).

Pins the eight endpoints plus the timeline task over the process-level case
registry: list with a status filter, stats aggregation, detail, human
status edits, create (title required) and delete (workspace unregistration,
pipeline-busy refusal keeps the data), the archive pair (idempotent archive,
never busy-refused; restore returns to the archived-from lane, 404 on a
non-archived case) and the LLM timeline extraction task (failure leaves
nothing stored, a retry re-runs the whole extraction).
The registry contract's error mapping is pinned too: InvalidCaseError ->
400, CaseNotFoundError -> 404, CaseConflictError -> 409,
WorkspaceBusyError -> 409, a missing registry -> 503.
"""

from __future__ import annotations

import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Importing routers loads ``lightrag.api.config`` which parses ``sys.argv`` via
# argparse. Stash argv so pytest's CLI flags don't trip the parser.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
from lightrag.api.case_routes import create_case_routes  # noqa: E402

sys.argv = _original_argv

pytestmark = pytest.mark.offline

_API_KEY = "fixture-key"
_HEADERS = {"X-API-Key": _API_KEY}

_LLM_TIMELINE = (
    '{"timeline": [{"time": "2026-01-05", "event": "立案", "source": "材料A"},'
    ' {"time": "", "event": "开庭", "source": "图谱事实"}]}'
)


def _fake_rag(
    workspace: str,
    *,
    llm_return: str | None = _LLM_TIMELINE,
    llm_side_effect: Exception | None = None,
    doc_counts: dict[str, int] | None = None,
    labels: list[str] | None = None,
    nodes: dict | None = None,
) -> SimpleNamespace:
    """A workspace rag: LLM, doc_status and graph surfaces the routes touch."""
    if llm_side_effect is not None:
        llm = AsyncMock(side_effect=llm_side_effect)
    else:
        llm = AsyncMock(return_value=llm_return if llm_return is not None else "{}")

    async def _finalize_storages():
        return None

    return SimpleNamespace(
        workspace=workspace,
        llm_model_func=llm,
        doc_status=SimpleNamespace(
            get_all_status_counts=AsyncMock(return_value=dict(doc_counts or {}))
        ),
        chunk_entity_relation_graph=SimpleNamespace(
            get_all_nodes=AsyncMock(return_value=[{"entity": "原告"}]),
            get_all_edges=AsyncMock(return_value=[{"source": "原告", "target": "被告"}]),
            get_all_labels=AsyncMock(return_value=list(labels or [])),
            get_nodes_batch=AsyncMock(return_value=dict(nodes or {})),
        ),
        finalize_storages=_finalize_storages,
    )


def _workspace_registry(rags: dict[str, SimpleNamespace]):
    """A real Wave 1 registry over fake rags; entries pre-built, never rebuilt."""
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    initial = {
        workspace: WorkspaceEntry(
            rag=rag, doc_manager=SimpleNamespace(workspace=workspace)
        )
        for workspace, rag in rags.items()
    }
    return WorkspaceRegistry(
        rag_factory=lambda ws: initial[ws].rag,
        doc_manager_factory=lambda ws: SimpleNamespace(workspace=ws),
        initial_entries=initial,
    )


def _build_client(case_registry, workspace_registry: SimpleNamespace | None = None):
    """The route family on a bare app: registry injected, workspace channel optional.

    ``app.state.registry`` is what ``_resolve_workspace_rag`` reads for the
    timeline task; absent it the task answers 503 (pinned below).
    """
    app = FastAPI()
    app.include_router(
        create_case_routes(_API_KEY, case_registry=case_registry)
    )
    if workspace_registry is not None:
        app.state.registry = workspace_registry
    return TestClient(app)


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
# Create + list + detail
# ---------------------------------------------------------------------------


def test_create_returns_record_list_and_detail():
    """A created case is returned, listed and readable, mirrors zero-filled."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    created = client.post(
        "/cases",
        json={
            "case_id": "case_a",
            "title": "股权纠纷案",
            "case_number": "2026民初1号",
            "lead_lawyer": "张三",
        },
        headers=_HEADERS,
    )

    assert created.status_code == 201, created.text
    record = created.json()
    assert record["workspace"] == "case_a"
    assert record["title"] == "股权纠纷案"
    assert record["case_number"] == "2026民初1号"
    assert record["lead_lawyer"] == "张三"
    assert record["status"] == "待立案"
    # Mirror statistics ride along from creation (healed later by document events).
    assert record["uploaded_count"] == 0
    assert record["ai_analysis_ratio"] == 0.0

    listed = client.get("/cases", headers=_HEADERS)
    assert listed.status_code == 200, listed.text
    assert [case["workspace"] for case in listed.json()["cases"]] == ["case_a"]

    detail = client.get("/cases/case_a", headers=_HEADERS)
    assert detail.status_code == 200, detail.text
    assert detail.json()["title"] == "股权纠纷案"

    # A hyphenated case id (the case-2024-001 workspace slug the smoke flow
    # uses) is a legal workspace name end to end: created, listed, readable.
    hyphenated = client.post(
        "/cases",
        json={"case_id": "case-2024-001", "title": " hyphen案 "},
        headers=_HEADERS,
    )
    assert hyphenated.status_code == 201, hyphenated.text
    assert hyphenated.json()["workspace"] == "case-2024-001"

    listed = client.get("/cases", headers=_HEADERS)
    assert listed.status_code == 200, listed.text
    assert "case-2024-001" in [case["workspace"] for case in listed.json()["cases"]]

    detail = client.get("/cases/case-2024-001", headers=_HEADERS)
    assert detail.status_code == 200, detail.text
    assert detail.json()["title"] == "hyphen案"


def test_list_filters_by_status_and_rejects_unknown_status():
    """Lanes are status-filtered views of one list; an unknown lane is a 400.

    The archived lane is a first-class filter value (GET /cases lists
    archived cases too unless filtered out).
    """
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    for case_id, status in (
        ("case_f1", "调查中"),
        ("case_f2", "已结案"),
        ("case_f3", "已归档"),
    ):
        response = client.post(
            "/cases",
            json={
                "case_id": case_id,
                "title": f"案{case_id}",
                "status": status,
            },
            headers=_HEADERS,
        )
        assert response.status_code == 201, response.text

    all_cases = client.get("/cases", headers=_HEADERS)
    assert [c["workspace"] for c in all_cases.json()["cases"]] == [
        "case_f1",
        "case_f2",
        "case_f3",
    ]

    lane = client.get("/cases", params={"status": "调查中"}, headers=_HEADERS)
    assert lane.status_code == 200, lane.text
    assert [c["workspace"] for c in lane.json()["cases"]] == ["case_f1"]

    archived_lane = client.get(
        "/cases", params={"status": "已归档"}, headers=_HEADERS
    )
    assert archived_lane.status_code == 200, archived_lane.text
    assert [c["workspace"] for c in archived_lane.json()["cases"]] == ["case_f3"]

    empty_lane = client.get("/cases", params={"status": "审理中"}, headers=_HEADERS)
    assert empty_lane.status_code == 200, empty_lane.text
    assert empty_lane.json()["cases"] == []

    unknown = client.get("/cases", params={"status": "归档"}, headers=_HEADERS)
    assert unknown.status_code == 400, unknown.text
    assert "status" in unknown.json()["detail"]


# ---------------------------------------------------------------------------
# Stats
# ---------------------------------------------------------------------------


def test_stats_counts_per_status_lane():
    """The kanban aggregate: total plus a zero-filled count per status lane.

    The archived lane rides the same zero-fill (CASE_STATUSES drives it), so a
    board with no archived case still renders a stable fifth lane.
    """
    from lightrag.api.case_registry import CASE_STATUSES, CaseRegistry

    client = _build_client(CaseRegistry())
    lanes = list(CASE_STATUSES)
    for workspace, status in zip(
        [f"case_{i}" for i in range(6)],
        [lanes[0], lanes[0], lanes[1], lanes[2], lanes[2], lanes[3]],
    ):
        response = client.post(
            "/cases",
            json={"case_id": workspace, "title": f"案{workspace}", "status": status},
            headers=_HEADERS,
        )
        assert response.status_code == 201, response.text

    stats = client.get("/cases/stats", headers=_HEADERS)

    assert stats.status_code == 200, stats.text
    assert stats.json()["total"] == 6
    assert stats.json()["status_counts"] == {
        "待立案": 2,
        "调查中": 1,
        "审理中": 2,
        "已结案": 1,
        "已归档": 0,
    }


# ---------------------------------------------------------------------------
# Detail + human status edit
# ---------------------------------------------------------------------------


def test_put_edits_status_and_detail_reflects_it():
    """PUT moves the card between lanes; mirrors and untouched fields stay."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    created = client.post(
        "/cases",
        json={"case_id": "case_u", "title": "案十二", "lead_lawyer": "张三"},
        headers=_HEADERS,
    )
    assert created.status_code == 201, created.text

    edited = client.put(
        "/cases/case_u",
        json={"status": "已结案", "case_number": "2026民初12号"},
        headers=_HEADERS,
    )

    assert edited.status_code == 200, edited.text
    record = edited.json()
    assert record["status"] == "已结案"
    assert record["case_number"] == "2026民初12号"
    assert record["lead_lawyer"] == "张三"  # untouched fields survive
    assert record["uploaded_count"] == 0  # mirrors are not metadata edits
    assert record["ai_analysis_ratio"] == 0.0

    detail = client.get("/cases/case_u", headers=_HEADERS)
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "已结案"


def test_put_error_mapping():
    """An unknown status is 400, an unknown case is 404 (registry contract)."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases", json={"case_id": "case_u2", "title": "案十三"}, headers=_HEADERS
    )

    unknown_status = client.put(
        "/cases/case_u2", json={"status": "调查中2"}, headers=_HEADERS
    )
    assert unknown_status.status_code == 400, unknown_status.text

    unknown_case = client.put(
        "/cases/no_such_case", json={"status": "调查中"}, headers=_HEADERS
    )
    assert unknown_case.status_code == 404, unknown_case.text

    # The refused edit left the record untouched.
    detail = client.get("/cases/case_u2", headers=_HEADERS)
    assert detail.json()["status"] == "待立案"


def test_detail_unknown_case_is_404():
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    response = client.get("/cases/no_such_case", headers=_HEADERS)

    assert response.status_code == 404, response.text


# ---------------------------------------------------------------------------
# Create: validation and conflict mapping
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        pytest.param(
            {"case_id": "case_t"},
            422,
            id="missing-title",
        ),
        pytest.param(
            {"case_id": "case_t", "title": "   "},
            422,
            id="blank-title",
        ),
        pytest.param(
            {"case_id": "../escape", "title": "案"},
            400,
            id="illegal-workspace-name",
        ),
        pytest.param(
            {"case_id": "case_s", "title": "案", "status": "归档中"},
            400,
            id="unknown-status",
        ),
    ],
)
def test_create_validation_error_mapping(payload, expected):
    """Title is required (422); the registry contract maps the rest (400)."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    response = client.post("/cases", json=payload, headers=_HEADERS)

    assert response.status_code == expected, response.text


def test_create_duplicate_workspace_is_409():
    """The same workspace cannot become two cases (conflict, not overwrite)."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    first = client.post(
        "/cases", json={"case_id": "case_d", "title": "案七"}, headers=_HEADERS
    )
    assert first.status_code == 201, first.text

    duplicate = client.post(
        "/cases", json={"case_id": "case_d", "title": "另一个标题"}, headers=_HEADERS
    )

    assert duplicate.status_code == 409, duplicate.text
    # The original case is untouched.
    detail = client.get("/cases/case_d", headers=_HEADERS)
    assert detail.json()["title"] == "案七"


# ---------------------------------------------------------------------------
# Delete: unregistration + busy refusal
# ---------------------------------------------------------------------------


def test_delete_removes_case_then_detail_is_404():
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases", json={"case_id": "case_del", "title": "案四"}, headers=_HEADERS
    )

    deleted = client.delete("/cases/case_del", headers=_HEADERS)

    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["title"] == "案四"

    detail = client.get("/cases/case_del", headers=_HEADERS)
    assert detail.status_code == 404, detail.text

    listed = client.get("/cases", headers=_HEADERS)
    assert listed.json()["cases"] == []


def test_delete_unknown_case_is_404():
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    response = client.delete("/cases/no_such_case", headers=_HEADERS)

    assert response.status_code == 404, response.text


def test_delete_refuses_busy_pipeline_with_409_and_retains_data():
    """A busy pipeline refuses deletion: case and workspace entry both stay."""
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_busy")
    workspace_registry = _workspace_registry({"case_busy": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases", json={"case_id": "case_busy", "title": "案五"}, headers=_HEADERS
    )

    async def _busy_delete(pipeline_status):
        pipeline_status["busy"] = True
        pipeline_status["busy_owner"] = {"token": "p", "kind": "processing"}

        refused = client.delete("/cases/case_busy", headers=_HEADERS)
        assert refused.status_code == 409, refused.text
        # Data retained, workspace not unregistered — retryable once idle.
        detail = client.get("/cases/case_busy", headers=_HEADERS)
        assert detail.status_code == 200, detail.text
        assert workspace_registry.get("case_busy") is not None

        pipeline_status["busy"] = False

        removed = client.delete("/cases/case_busy", headers=_HEADERS)
        assert removed.status_code == 200, removed.text
        assert removed.json()["title"] == "案五"
        assert workspace_registry.get("case_busy") is None

    import asyncio

    asyncio.run(_with_pipeline_status("case_busy", _busy_delete))


# ---------------------------------------------------------------------------
# Archive / restore (round 2)
# ---------------------------------------------------------------------------


def test_archive_moves_case_to_the_archived_lane():
    """Archive records the lane left, the timestamp and a fresh updated_at."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    created = client.post(
        "/cases",
        json={"case_id": "case_ar", "title": "案十四", "status": "审理中"},
        headers=_HEADERS,
    )
    assert created.status_code == 201, created.text
    before = created.json()

    archived = client.post("/cases/case_ar/archive", headers=_HEADERS)

    assert archived.status_code == 200, archived.text
    record = archived.json()
    assert record["status"] == "已归档"
    assert record["archived_from"] == "审理中"
    assert record["archived_at"] != ""
    assert record["archived_at"] == record["updated_at"]
    assert record["updated_at"] != before["updated_at"]
    # A metadata action: mirrors and other fields ride along untouched.
    assert record["title"] == "案十四"
    assert record["uploaded_count"] == 0

    detail = client.get("/cases/case_ar", headers=_HEADERS)
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "已归档"
    assert detail.json()["archived_from"] == "审理中"

    listed = client.get("/cases", headers=_HEADERS)
    assert [c["workspace"] for c in listed.json()["cases"]] == ["case_ar"]


def test_archive_is_idempotent_noop_for_an_archived_case():
    """Re-archiving an archived case returns the record, nothing changes."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases", json={"case_id": "case_ar2", "title": "案十五"}, headers=_HEADERS
    )

    first = client.post("/cases/case_ar2/archive", headers=_HEADERS)
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "已归档"
    first_updated_at = first.json()["updated_at"]

    second = client.post("/cases/case_ar2/archive", headers=_HEADERS)

    assert second.status_code == 200, second.text
    assert second.json()["status"] == "已归档"
    # No-op: no fresh timestamp is stamped, the record is byte-identical.
    assert second.json()["updated_at"] == first_updated_at
    assert second.json()["archived_at"] == first.json()["archived_at"]


def test_archive_unknown_case_is_404():
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    response = client.post("/cases/no_such_case/archive", headers=_HEADERS)

    assert response.status_code == 404, response.text


def test_archive_never_refuses_a_busy_pipeline():
    """Archiving is a metadata action: a busy pipeline still archives (200).

    The contrast pin with DELETE's busy 409 above: archiving destroys
    nothing, so there is structurally no busy refusal.
    """
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_arbusy")
    workspace_registry = _workspace_registry({"case_arbusy": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases",
        json={"case_id": "case_arbusy", "title": "案十六"},
        headers=_HEADERS,
    )

    async def _busy_archive(pipeline_status):
        pipeline_status["busy"] = True
        pipeline_status["busy_owner"] = {"token": "p", "kind": "processing"}

        archived = client.post("/cases/case_arbusy/archive", headers=_HEADERS)
        assert archived.status_code == 200, archived.text
        assert archived.json()["status"] == "已归档"
        # The workspace entry stays registered: archiving never unregisters.
        assert workspace_registry.get("case_arbusy") is not None

        pipeline_status["busy"] = False

    import asyncio

    asyncio.run(_with_pipeline_status("case_arbusy", _busy_archive))


def test_restore_returns_the_case_to_its_archived_from_lane():
    """Restore moves the case back and clears the archived_* bookkeeping."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases",
        json={"case_id": "case_r", "title": "案十七", "status": "调查中"},
        headers=_HEADERS,
    )
    archived = client.post("/cases/case_r/archive", headers=_HEADERS)
    assert archived.status_code == 200, archived.text

    restored = client.post("/cases/case_r/archive/restore", headers=_HEADERS)

    assert restored.status_code == 200, restored.text
    record = restored.json()
    assert record["status"] == "调查中"
    assert record["archived_from"] == ""
    assert record["archived_at"] == ""
    assert record["updated_at"] != archived.json()["updated_at"]

    detail = client.get("/cases/case_r", headers=_HEADERS)
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "调查中"


def test_restore_without_archived_from_falls_back_to_the_default_lane():
    """A case created directly archived (no recorded lane) restores to default."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases",
        json={"case_id": "case_r2", "title": "案十八", "status": "已归档"},
        headers=_HEADERS,
    )

    restored = client.post("/cases/case_r2/archive/restore", headers=_HEADERS)

    assert restored.status_code == 200, restored.text
    assert restored.json()["status"] == "待立案"


def test_restore_of_a_non_archived_case_is_404_with_distinct_detail():
    """Restoring an active case is a state mismatch: 404, not a silent no-op."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases", json={"case_id": "case_r3", "title": "案十九"}, headers=_HEADERS
    )

    response = client.post("/cases/case_r3/archive/restore", headers=_HEADERS)

    assert response.status_code == 404, response.text
    assert "not archived" in response.json()["detail"]

    missing = client.post("/cases/no_such_case/archive/restore", headers=_HEADERS)
    assert missing.status_code == 404, missing.text
    # The two 404s are distinguishable by the client.
    assert "not archived" not in missing.json()["detail"]


def test_delete_after_archive_follows_the_same_path():
    """Archiving does not exempt a case from deletion (same busy/404 semantics)."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    client.post(
        "/cases", json={"case_id": "case_r4", "title": "案二十"}, headers=_HEADERS
    )
    archived = client.post("/cases/case_r4/archive", headers=_HEADERS)
    assert archived.status_code == 200, archived.text

    deleted = client.delete("/cases/case_r4", headers=_HEADERS)

    assert deleted.status_code == 200, deleted.text
    detail = client.get("/cases/case_r4", headers=_HEADERS)
    assert detail.status_code == 404, detail.text


# ---------------------------------------------------------------------------
# Missing registry
# ---------------------------------------------------------------------------


def test_missing_case_registry_is_503():
    """An app without the mounted registry answers 503, never a 500."""
    app = FastAPI()
    app.include_router(create_case_routes(_API_KEY))
    client = TestClient(app)

    response = client.get("/cases", headers=_HEADERS)

    assert response.status_code == 503, response.text
    assert "case registry" in response.json()["detail"]


# ---------------------------------------------------------------------------
# Timeline extraction task
# ---------------------------------------------------------------------------


def test_timeline_returns_structured_nodes_from_case_material():
    """The task feeds the case's documents + graph to the LLM and returns nodes."""
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_tl", doc_counts={"processed": 2})
    workspace_registry = _workspace_registry({"case_tl": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases",
        json={"case_id": "case_tl", "title": "股权纠纷案"},
        headers=_HEADERS,
    )

    response = client.post("/cases/case_tl/timeline", headers=_HEADERS)

    assert response.status_code == 200, response.text
    timeline = response.json()["timeline"]
    assert timeline[0] == {
        "time": "2026-01-05",
        "event": "立案",
        "source": "材料A",
    }
    assert timeline[1]["time"] == ""  # undated events keep an empty time
    assert response.json()["case_id"] == "case_tl"

    # The extraction saw the case's source material: title + doc statuses + graph.
    prompt = rag.llm_model_func.call_args.args[0]
    assert "股权纠纷案" in prompt
    assert "文档处理状态" in prompt
    assert "图谱实体" in prompt
    assert "图谱关系" in prompt


def test_timeline_failure_stores_nothing_and_retry_succeeds():
    """A failed extraction answers 500, stores nothing, and a retry completes it."""
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_tl2", llm_side_effect=RuntimeError("LLM endpoint 500s"))
    workspace_registry = _workspace_registry({"case_tl2": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases",
        json={"case_id": "case_tl2", "title": "案tl2"},
        headers=_HEADERS,
    )

    failed = client.post("/cases/case_tl2/timeline", headers=_HEADERS)

    assert failed.status_code == 500, failed.text
    # The 500 is correlation-id-safe: no raw exception text reaches the client.
    assert "LLM endpoint 500s" not in failed.text
    assert "error_id" in failed.json()["detail"]

    # Retry with a working LLM: the whole extraction re-runs and completes.
    rag.llm_model_func = AsyncMock(return_value=_LLM_TIMELINE)
    retried = client.post("/cases/case_tl2/timeline", headers=_HEADERS)

    assert retried.status_code == 200, retried.text
    assert len(retried.json()["timeline"]) == 2


def test_timeline_unparseable_output_is_500():
    """An LLM answer that is not a timeline list is a failure, not a partial one."""
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_tl3", llm_return="当然可以，时间线是：1. 立案")
    workspace_registry = _workspace_registry({"case_tl3": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases",
        json={"case_id": "case_tl3", "title": "案tl3"},
        headers=_HEADERS,
    )

    response = client.post("/cases/case_tl3/timeline", headers=_HEADERS)

    assert response.status_code == 500, response.text
    assert "error_id" in response.json()["detail"]


def test_timeline_unknown_case_is_404():
    from lightrag.api.case_registry import CaseRegistry

    rag = _fake_rag("case_tl4")
    workspace_registry = _workspace_registry({"case_tl4": rag})
    client = _build_client(CaseRegistry(), workspace_registry)

    response = client.post("/cases/no_such_case/timeline", headers=_HEADERS)

    assert response.status_code == 404, response.text


def test_timeline_without_workspace_registry_is_503():
    """The task needs the case's rag; no workspace channel answers 503."""
    from lightrag.api.case_registry import CaseRegistry

    cases = CaseRegistry()
    client = _build_client(cases)  # app.state.registry never set
    client.post(
        "/cases", json={"case_id": "case_tl5", "title": "案tl5"}, headers=_HEADERS
    )

    response = client.post("/cases/case_tl5/timeline", headers=_HEADERS)

    assert response.status_code == 503, response.text
    assert "workspace registry" in response.json()["detail"]


def test_timeline_without_llm_function_is_503():
    """A workspace rag without an LLM function cannot run the task (503)."""
    from lightrag.api.case_registry import CaseRegistry

    rag = SimpleNamespace(
        workspace="case_tl6",
        doc_status=SimpleNamespace(
            get_all_status_counts=AsyncMock(return_value={})
        ),
        chunk_entity_relation_graph=SimpleNamespace(
            get_all_nodes=AsyncMock(return_value=[]),
            get_all_edges=AsyncMock(return_value=[]),
        ),
        finalize_storages=AsyncMock(),
    )
    workspace_registry = _workspace_registry({"case_tl6": rag})
    cases = CaseRegistry(workspace_registry=workspace_registry)
    client = _build_client(cases, workspace_registry)
    client.post(
        "/cases",
        json={"case_id": "case_tl6", "title": "案tl6"},
        headers=_HEADERS,
    )

    response = client.post("/cases/case_tl6/timeline", headers=_HEADERS)

    assert response.status_code == 503, response.text
    assert "LLM model function" in response.json()["detail"]


# ---------------------------------------------------------------------------
# GET /cases/{case_id}/entities (analysis sidebar data)
# ---------------------------------------------------------------------------


def _client_with_case(workspace, rag):
    """A client whose case registry holds one case mapped to ``rag``."""
    from lightrag.api.case_registry import CaseRegistry

    registry = CaseRegistry(workspace_registry=_workspace_registry(rags={workspace: rag}))
    client = _build_client(registry, _workspace_registry(rags={workspace: rag}))
    created = client.post(
        "/cases", json={"case_id": workspace, "title": f"案{workspace}"}, headers=_HEADERS
    )
    assert created.status_code == 201, created.text
    return client


def test_entities_returns_the_workspaces_graph_entities():
    """The sidebar reads its entities from the case's own workspace graph."""
    rag = _fake_rag(
        "case_e1",
        labels=["原告", "被告"],
        nodes={
            "原告": {"class": "诉讼参与人/原告"},
            # An entity without a class label is still listed, unannotated.
            "被告": {},
        },
    )
    client = _client_with_case("case_e1", rag)

    response = client.get("/cases/case_e1/entities", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["case_id"] == "case_e1"
    assert body["total"] == 2
    by_name = {entity["name"]: entity for entity in body["entities"]}
    assert by_name["原告"]["class"] == "诉讼参与人/原告"
    assert by_name["被告"]["class"] is None


def test_entities_for_an_unknown_case_is_404():
    """A case that is not registered answers 404, not an empty list."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())

    response = client.get("/cases/case_missing/entities", headers=_HEADERS)

    assert response.status_code == 404, response.text


def test_entities_read_only_the_cases_own_workspace():
    """Two cases' entities never leak across the workspace boundary."""
    from lightrag.api.case_registry import CaseRegistry

    rag_a = _fake_rag("case_e2", labels=["原告A"], nodes={"原告A": {"class": "主体"}})
    rag_b = _fake_rag("case_e3", labels=["被告B"], nodes={"被告B": {"class": "主体"}})
    ws_registry = _workspace_registry(rags={"case_e2": rag_a, "case_e3": rag_b})
    registry = CaseRegistry(workspace_registry=ws_registry)
    client = _build_client(registry, ws_registry)
    for case_id in ("case_e2", "case_e3"):
        created = client.post(
            "/cases",
            json={"case_id": case_id, "title": f"案{case_id}"},
            headers=_HEADERS,
        )
        assert created.status_code == 201, created.text

    first = client.get("/cases/case_e2/entities", headers=_HEADERS)
    second = client.get("/cases/case_e3/entities", headers=_HEADERS)

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert [e["name"] for e in first.json()["entities"]] == ["原告A"]
    assert [e["name"] for e in second.json()["entities"]] == ["被告B"]
    # Each workspace's rag answered its own request.
    rag_a.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
    rag_b.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()


def test_entities_without_a_workspace_registry_is_503():
    """No workspace channel (app.state.registry) cannot resolve the case rag."""
    from lightrag.api.case_registry import CaseRegistry

    cases = CaseRegistry()
    client = _build_client(cases)  # app.state.registry never set
    client.post(
        "/cases", json={"case_id": "case_e4", "title": "案e4"}, headers=_HEADERS
    )

    response = client.get("/cases/case_e4/entities", headers=_HEADERS)

    assert response.status_code == 503, response.text
    assert "workspace registry" in response.json()["detail"]


def test_entities_graph_read_failure_is_a_500():
    """A failing graph read fails loud; never a silently empty sidebar."""
    from lightrag.api.case_registry import CaseRegistry

    rag = SimpleNamespace(
        workspace="case_e5",
        initialize_storages=AsyncMock(),
        check_and_migrate_data=AsyncMock(),
        chunk_entity_relation_graph=SimpleNamespace(
            get_all_labels=AsyncMock(side_effect=RuntimeError("graph read blew up")),
            get_nodes_batch=AsyncMock(),
        ),
    )
    ws_registry = _workspace_registry(rags={"case_e5": rag})
    registry = CaseRegistry(workspace_registry=ws_registry)
    client = _build_client(registry, ws_registry)
    client.post(
        "/cases",
        json={"case_id": "case_e5", "title": "案e5"},
        headers=_HEADERS,
    )

    response = client.get("/cases/case_e5/entities", headers=_HEADERS)

    assert response.status_code == 500, response.text
