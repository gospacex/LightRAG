"""HTTP contract for ``PATCH /documents/{doc_id}/status`` (kanban lane drag).

The endpoint moves one document to a kanban swimlane (pending / investigating /
trial / closed / archived) by writing the lane into ``doc_status.metadata`` —
the pipeline
``status`` column keeps its meaning. These tests pin the HTTP layer: auth, the
lane vocabulary, workspace isolation (a doc_id from another workspace is a 404,
never a leak), optimistic concurrency (409 on a stale version / updated_at),
and that a successful move leaves the pipeline status untouched while echoing
the updated record.
"""

import dataclasses
import importlib
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_document_routes = importlib.import_module("lightrag.api.routers.document_routes")
_base = importlib.import_module("lightrag.base")
sys.argv = _original_argv

create_document_routes = _document_routes.create_document_routes
DocProcessingStatus = _base.DocProcessingStatus
DocStatus = _base.DocStatus

pytestmark = pytest.mark.offline

_HEADERS = {"X-API-Key": "test-key"}
_LANE = "kanban_lane"
_LANE_VERSION = "kanban_lane_version"


def _doc(
    doc_id: str,
    status: DocStatus = DocStatus.PROCESSED,
    updated_at: str = "2024-01-01T00:00:00+00:00",
    metadata: dict | None = None,
) -> DocProcessingStatus:
    return DocProcessingStatus(
        content_summary=f"{doc_id} summary",
        content_length=10,
        file_path=f"{doc_id}.pdf",
        status=status,
        created_at="2024-01-01T00:00:00+00:00",
        updated_at=updated_at,
        metadata=metadata if metadata is not None else {},
    )


class _FakeDocStatusStorage:
    """In-memory doc_status: get_full_docs_by_ids + update_doc_status_fields.

    ``update_doc_status_fields`` is the real base-contract shape (atomic
    read-merge-write of the given fields), so the endpoint's write path is
    exercised, not stubbed away.
    """

    def __init__(self, docs: dict[str, DocProcessingStatus]):
        self.docs = dict(docs)
        self.updates: list[tuple[str, dict]] = []

    async def get_full_docs_by_ids(self, doc_ids, *, strict=False):
        return {
            doc_id: doc
            for doc_id in doc_ids
            if (doc := self.docs.get(doc_id)) is not None
        }

    async def update_doc_status_fields(self, doc_id, fields, *, missing_ok=False):
        row = self.docs.get(doc_id)
        if row is None:
            if missing_ok:
                return
            raise RuntimeError(f"no such document: {doc_id}")
        merged = {**dataclasses.asdict(row), **fields}
        merged.pop("_id", None)
        self.docs[doc_id] = DocProcessingStatus.from_stored(merged)
        self.updates.append((doc_id, fields))


def _build_client(docs, workspace="default"):
    storage = _FakeDocStatusStorage(docs)
    rag = SimpleNamespace(doc_status=storage, workspace=workspace)
    app = FastAPI()
    app.include_router(
        create_document_routes(rag, SimpleNamespace(), api_key="test-key")
    )
    return TestClient(app), storage


def test_lane_move_succeeds_and_leaves_pipeline_status():
    """A drag records the lane in metadata; the pipeline status is untouched."""
    client, storage = _build_client({"doc-1": _doc("doc-1")})

    response = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": "investigating"}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == "doc-1"
    # Pipeline status column unchanged: the lane is an overlay in metadata.
    assert body["status"] == "processed"
    assert body["metadata"][_LANE] == "investigating"
    assert body["metadata"][_LANE_VERSION] == 1
    # The storage saw exactly one targeted metadata write.
    assert storage.updates == [
        ("doc-1", {"metadata": {_LANE: "investigating", _LANE_VERSION: 1}})
    ]


def test_repeated_drags_increment_the_lane_version():
    """Each successful move bumps kanban_lane_version (the CAS token)."""
    client, _ = _build_client({"doc-1": _doc("doc-1")})

    first = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": "trial"}
    )
    second = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": "closed"}
    )

    assert first.status_code == 200 and second.status_code == 200
    assert first.json()["metadata"][_LANE_VERSION] == 1
    assert second.json()["metadata"][_LANE_VERSION] == 2
    assert second.json()["metadata"][_LANE] == "closed"


def test_unknown_lane_is_422():
    client, storage = _build_client({"doc-1": _doc("doc-1")})

    response = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": "unknown-lane"}
    )

    assert response.status_code == 422
    assert storage.updates == [], "a rejected lane must not write"


@pytest.mark.parametrize(
    "lane", ["pending", "investigating", "trial", "closed", "archived"]
)
def test_every_lane_is_accepted(lane):
    client, _ = _build_client({"doc-1": _doc("doc-1")})

    response = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": lane}
    )

    assert response.status_code == 200
    assert response.json()["metadata"][_LANE] == lane


def test_missing_document_is_404():
    client, _ = _build_client({"doc-1": _doc("doc-1")})

    response = client.patch(
        "/documents/doc-missing/status", headers=_HEADERS, json={"status": "trial"}
    )

    assert response.status_code == 404
    assert "doc-missing" in response.json()["detail"]


def test_requires_auth():
    client, _ = _build_client({"doc-1": _doc("doc-1")})

    response = client.patch("/documents/doc-1/status", json={"status": "trial"})

    assert response.status_code in (401, 403)


def test_cross_workspace_doc_id_is_404():
    """A doc_id that exists in ANOTHER workspace is 404 here, and the other
    workspace's storage is never written.

    The per-request resolution (Wave 1 registry, wired in ``app.state``)
    binds one rag per workspace: doc-x lives only in case_b's storage, so
    dragging it under case_a is refused, and dragging it under case_b
    succeeds on case_b's storage alone.
    """
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    storage_a = _FakeDocStatusStorage({"doc-1": _doc("doc-1")})
    storage_b = _FakeDocStatusStorage({"doc-x": _doc("doc-x")})
    rag_a = SimpleNamespace(doc_status=storage_a, workspace="case_a")
    rag_b = SimpleNamespace(doc_status=storage_b, workspace="case_b")
    registry = WorkspaceRegistry(
        rag_factory=lambda ws: rag_a if ws == "case_a" else rag_b,
        doc_manager_factory=lambda ws: SimpleNamespace(workspace=ws),
        initial_entries={
            "case_a": WorkspaceEntry(rag=rag_a, doc_manager=SimpleNamespace()),
            "case_b": WorkspaceEntry(rag=rag_b, doc_manager=SimpleNamespace()),
        },
    )
    app = FastAPI()
    app.include_router(
        create_document_routes(rag_a, SimpleNamespace(), api_key="test-key")
    )
    app.state.registry = registry
    client = TestClient(app)

    response = client.patch(
        "/documents/doc-x/status",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
        json={"status": "trial"},
    )

    assert response.status_code == 404
    assert storage_a.updates == [], "another workspace's storage is never written"

    accepted = client.patch(
        "/documents/doc-x/status",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
        json={"status": "trial"},
    )

    assert accepted.status_code == 200
    assert len(storage_b.updates) == 1


def test_cross_workspace_patch_with_sync_factory_is_404():
    """A sync rag_factory (the server's ``create_rag_instance`` shape) over an
    uncached workspace must build the entry instead of failing.

    ``WorkspaceRegistry.get_or_create`` awaited the factory's result, and a
    sync factory returns the LightRAG instance — awaiting it raised
    TypeError, so a drag targeting an uncached workspace 500'd instead of
    resolving the doc's real workspace and 404ing. The registry now serves
    both factory shapes; this pins the cross-workspace drag against one.
    """
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    storage_a = _FakeDocStatusStorage({"doc-x": _doc("doc-x")})
    rag_a = SimpleNamespace(
        doc_status=storage_a,
        workspace="case_a",
        initialize_storages=AsyncMock(),
        check_and_migrate_data=AsyncMock(),
    )
    rag_b = SimpleNamespace(
        doc_status=_FakeDocStatusStorage({}),
        workspace="case_b",
        initialize_storages=AsyncMock(),
        check_and_migrate_data=AsyncMock(),
    )
    registry = WorkspaceRegistry(
        rag_factory=lambda ws: rag_a if ws == "case_a" else rag_b,
        doc_manager_factory=lambda ws: SimpleNamespace(workspace=ws),
        initial_entries={"default": WorkspaceEntry(rag=rag_a, doc_manager=SimpleNamespace())},
    )
    app = FastAPI()
    app.include_router(
        create_document_routes(rag_a, SimpleNamespace(), api_key="test-key")
    )
    app.state.registry = registry
    client = TestClient(app)

    response = client.patch(
        "/documents/doc-x/status",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
        json={"status": "trial"},
    )

    assert response.status_code == 404, "uncached workspace: 404, never a 500"
    assert storage_a.updates == [], "another workspace's storage is never written"

    accepted = client.patch(
        "/documents/doc-x/status",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
        json={"status": "trial"},
    )

    assert accepted.status_code == 200
    assert len(storage_a.updates) == 1


def test_stale_version_is_409():
    client, _ = _build_client(
        {"doc-1": _doc("doc-1", metadata={_LANE_VERSION: 7})}
    )

    response = client.patch(
        "/documents/doc-1/status",
        headers=_HEADERS,
        json={"status": "closed", "version": 6},
    )

    assert response.status_code == 409
    assert "7" in response.json()["detail"]


def test_current_version_is_accepted():
    client, _ = _build_client(
        {"doc-1": _doc("doc-1", metadata={_LANE_VERSION: 3})}
    )

    response = client.patch(
        "/documents/doc-1/status",
        headers=_HEADERS,
        json={"status": "closed", "version": 3},
    )

    assert response.status_code == 200
    assert response.json()["metadata"][_LANE_VERSION] == 4


def test_stale_updated_at_is_409():
    docs = {"doc-1": _doc("doc-1", updated_at="2024-05-05T00:00:00+00:00")}
    client, _ = _build_client(docs)

    response = client.patch(
        "/documents/doc-1/status",
        headers=_HEADERS,
        json={"status": "closed", "updated_at": "2024-01-01T00:00:00+00:00"},
    )

    assert response.status_code == 409


def test_no_tokens_overwrites_unconditionally():
    """Without version/updated_at the move lands even after a concurrent change."""
    client, _ = _build_client(
        {"doc-1": _doc("doc-1", updated_at="2024-05-05T00:00:00+00:00")}
    )

    response = client.patch(
        "/documents/doc-1/status", headers=_HEADERS, json={"status": "closed"}
    )

    assert response.status_code == 200
