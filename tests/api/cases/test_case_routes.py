"""HTTP surface of the ``/cases`` routes (law-case-workbench, Task 2).

Pins the six endpoints plus the timeline task over the process-level case
registry: list with a status filter, stats aggregation, detail, human
status edits, create (title required) and delete (workspace unregistration,
pipeline-busy refusal keeps the data), and the LLM timeline extraction task
(failure leaves nothing stored, a retry re-runs the whole extraction).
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
    """Lanes are status-filtered views of one list; an unknown lane is a 400."""
    from lightrag.api.case_registry import CaseRegistry

    client = _build_client(CaseRegistry())
    for case_id, status in (("case_f1", "调查中"), ("case_f2", "已结案")):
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
    ]

    lane = client.get("/cases", params={"status": "调查中"}, headers=_HEADERS)
    assert lane.status_code == 200, lane.text
    assert [c["workspace"] for c in lane.json()["cases"]] == ["case_f1"]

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
    """The kanban aggregate: total plus a zero-filled count per status lane."""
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
            {"case_id": "case_s", "title": "案", "status": "已归档"},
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
