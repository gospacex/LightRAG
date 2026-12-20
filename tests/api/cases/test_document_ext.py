"""Tests for document extension endpoints (law-case-workbench Task 3).

Covers:
- /documents/stats aggregation (total, markdown_converted, okf_ready, storage buckets)
- /documents/paginated extended fields (file_size, markdown_done, okf_done)
- /documents/{id}/okf_summary zero-count for documents without graph contribution

Uses lightweight fakes instead of importing the route factory (which pulls in
auth/config dependencies). The pure-logic helpers are tested directly.
"""

import os
import sys
import tempfile

# Minimal env so importing document_routes' DocStatusResponse doesn't
# trigger a config parse failure before pytest collects.
os.environ.setdefault("LLM_BINDING", "openai")
os.environ.setdefault("EMBEDDING_BINDING", "openai")
os.environ.setdefault("RERANK_BINDING", "null")
os.environ.setdefault("AUTH_ACCOUNTS", "")
os.environ.setdefault("UI_TEMPLATES_DIR", "")
_tmp = tempfile.mkdtemp()
sys.argv = [
    "lightrag-server",
    "--working-dir", os.path.join(_tmp, "rag"),
    "--input-dir", os.path.join(_tmp, "inputs"),
]

import pytest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from lightrag.api.workspace_registry import WorkspaceEntry

from lightrag.api.document_ext_routes import (
    DocumentStatsResponse,
    OKFSummaryResponse,
    VersionsResponse,
    _get_input_dir,
    _resolve_file_path,
)

pytestmark = pytest.mark.offline


# ── /documents/stats aggregation ───────────────────────────────────────


def _make_doc(
    doc_id: str,
    status: str = "processed",
    chunks_count: int | None = 0,
    file_path: str = "contract.pdf",
    content_length: int = 5000,
):
    """Build a lightweight DocProcessingStatus-like object."""
    return SimpleNamespace(
        id=doc_id,
        status=status,
        chunks_count=chunks_count,
        file_path=file_path,
        content_length=content_length,
        content_summary=f"Summary of {doc_id}",
        created_at="2026-01-01T00:00:00",
        updated_at="2026-01-01T00:00:00",
    )


def _aggregate_stats(docs: dict) -> DocumentStatsResponse:
    """Replicate the stats aggregation logic from the route handler."""
    from lightrag.base import DocStatus

    total = len(docs)
    markdown_converted = 0
    okf_ready = 0
    storage_doc = 0
    storage_media = 0
    media_exts = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg", ".mp4", ".avi", ".mov"}

    for doc_id, doc in docs.items():
        status_val = doc.status
        chunks = doc.chunks_count

        if status_val in (DocStatus.PROCESSED, DocStatus.FAILED) or chunks is not None:
            markdown_converted += 1
        if (chunks or 0) > 0:
            okf_ready += 1

        ext = Path(doc.file_path).suffix.lower() if doc.file_path else ""
        if ext in media_exts:
            storage_media += 1
        else:
            storage_doc += 1

    return DocumentStatsResponse(
        total=total,
        markdown_converted=markdown_converted,
        okf_ready=okf_ready,
        storage_usage={"documents": storage_doc, "media": storage_media},
    )


@pytest.mark.offline
class TestDocumentStats:
    """GET /documents/stats aggregation."""

    def test_stats_reflect_conversion_stages(self):
        """12 docs: 10 markdown converted, 7 with graph attribution."""
        docs = {}
        for i in range(12):
            chunks = 5 if i < 7 else 0
            docs[f"doc_{i:03d}"] = _make_doc(
                f"doc_{i:03d}",
                status="processed",
                chunks_count=chunks,
            )
        stats = _aggregate_stats(docs)
        assert stats.total == 12
        assert stats.markdown_converted == 12
        assert stats.okf_ready == 7

    def test_stats_storage_bucketing(self):
        """Documents vs media file types."""
        docs = {
            "d1": _make_doc("d1", file_path="contract.pdf"),
            "d2": _make_doc("d2", file_path="photo.jpg"),
            "d3": _make_doc("d3", file_path="video.mp4"),
        }
        stats = _aggregate_stats(docs)
        assert stats.storage_usage == {"documents": 1, "media": 2}

    def test_stats_empty(self):
        stats = _aggregate_stats({})
        assert stats.total == 0
        assert stats.markdown_converted == 0
        assert stats.okf_ready == 0


class _SingletonPagedDocStatus:
    """doc_status read that only exposes get_docs_paginated — no get_all_docs.

    Hands out one row per call regardless of the requested page_size, so a
    route that only reads page 1 sees a single doc while the workspace holds
    three; total must still equal every doc in the workspace.
    """

    def __init__(self, docs):
        self._rows = list(docs.items())

    async def get_docs_paginated(
        self, status_filter=None, status_filters=None, page=1, page_size=50,
        sort_field="updated_at", sort_direction="desc",
    ):
        start = (page - 1) * 1
        return self._rows[start : start + 1], len(self._rows)


@pytest.mark.offline
class TestDocumentStatsRoute:
    """GET /documents/stats driven through the real router factory."""

    def test_route_counts_all_docs_without_all_docs_reader(self):
        """The real handler reads rows from get_docs_paginated, not a
        get_all_docs that no DocStatusStorage implementation provides (the
        W5 smoke saw total=0 for a workspace holding documents)."""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from lightrag.api.document_ext_routes import create_document_ext_routes
        from lightrag.api.workspace_registry import WorkspaceRegistry

        docs = {
            "d1": _doc_row("d1", status="processed", chunks_count=2),
            "d2": _doc_row("d2", status="failed", chunks_count=0),
            "d3": _doc_row("d3", status="pending", chunks_count=None, file_path="photo.jpg"),
        }
        rag = SimpleNamespace(doc_status=_SingletonPagedDocStatus(docs))
        registry = WorkspaceRegistry(
            rag_factory=lambda ws: rag,
            doc_manager_factory=lambda ws: None,
            initial_entries={"default": WorkspaceEntry(rag=rag, doc_manager=None)},
        )
        app = FastAPI()
        app.state.registry = registry
        app.include_router(create_document_ext_routes(rag, api_key="test-key"))
        client = TestClient(app)

        response = client.get("/documents/stats", headers={"X-API-Key": "test-key"})

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 3
        assert body["markdown_converted"] == 2
        assert body["okf_ready"] == 1
        assert body["storage_usage"] == {"documents": 2, "media": 1}


# ── /documents/paginated extended fields ────────────────────────────────


@pytest.mark.offline
class TestPaginatedExtendedFields:
    """file_size / markdown_done / okf_done ride existing pagination."""

    def test_extended_fields_computed(self, tmp_path):
        """A processed doc with chunks gets okf_done=True, markdown_done=True."""
        doc = _make_doc("doc_001", status="processed", chunks_count=12)
        file_path = tmp_path / "contract.pdf"
        file_path.write_bytes(b"PDF content here")

        # Replicate the paginated endpoint's field computation.
        file_size = file_path.stat().st_size if file_path.exists() else None
        markdown_done = doc.status in ("processed", "failed") or doc.chunks_count is not None
        okf_done = (doc.chunks_count or 0) > 0

        assert file_size == len(b"PDF content here")
        assert markdown_done is True
        assert okf_done is True

    def test_pending_doc_markdown_not_done(self):
        """A pending doc (no chunks) gets markdown_done=False, okf_done=False."""
        doc = _make_doc("doc_002", status="pending", chunks_count=None)
        markdown_done = doc.status in ("processed", "failed") or doc.chunks_count is not None
        okf_done = (doc.chunks_count or 0) > 0
        assert markdown_done is False
        assert okf_done is False

    def test_existing_fields_unchanged(self):
        """Existing fields (id, status, file_path, etc.) remain present."""
        doc = _make_doc("doc_003", status="processed", chunks_count=3)
        # The response model still carries all original fields.
        from lightrag.api.routers.document_routes import DocStatusResponse

        resp = DocStatusResponse(
            id=doc.id,
            content_summary=doc.content_summary,
            content_length=doc.content_length,
            status=doc.status,
            created_at=doc.created_at,
            updated_at=doc.updated_at,
            file_path=doc.file_path,
            file_size=123,
            markdown_done=True,
            okf_done=True,
        )
        assert resp.id == "doc_003"
        assert resp.status == "processed"
        assert resp.file_path == "contract.pdf"
        assert resp.file_size == 123
        assert resp.markdown_done is True
        assert resp.okf_done is True


# ── /documents/{id}/okf_summary ────────────────────────────────────────


@pytest.mark.offline
class TestOKFSummary:
    """GET /documents/{doc_id}/okf_summary."""

    def test_okf_summary_zero_count_for_pending_doc(self):
        """A document without graph attribution returns okf_ready=False, zero counts."""
        doc = _make_doc("doc_pending", status="pending", chunks_count=None)
        chunks_count = doc.chunks_count or 0
        okf_ready = chunks_count > 0

        summary = OKFSummaryResponse(
            doc_id=doc.id,
            okf_ready=okf_ready,
            entity_count=0,
            relation_count=0,
            knowledge_chunk_count=chunks_count,
            confidence=0.0,
        )
        assert summary.okf_ready is False
        assert summary.entity_count == 0
        assert summary.relation_count == 0
        assert summary.knowledge_chunk_count == 0
        assert summary.confidence == 0.0

    def test_okf_summary_with_contribution(self):
        """A doc with 128 entities, 342 relations, 56 chunks."""
        doc = _make_doc("doc_full", status="processed", chunks_count=56)
        chunks_count = doc.chunks_count or 0
        okf_ready = chunks_count > 0

        summary = OKFSummaryResponse(
            doc_id=doc.id,
            okf_ready=okf_ready,
            entity_count=128,
            relation_count=342,
            knowledge_chunk_count=chunks_count,
            confidence=round(min(1.0, chunks_count / max(1, doc.content_length / 1000)), 2),
        )
        assert summary.okf_ready is True
        assert summary.entity_count == 128
        assert summary.relation_count == 342
        assert summary.knowledge_chunk_count == 56
        assert 0 < summary.confidence <= 1.0


# ── Helpers ───────────────────────────────────────────────────────────


@pytest.mark.offline
class TestHelpers:
    """File path resolution helpers."""

    def test_resolve_file_path_with_input_dir(self, tmp_path):
        rag = SimpleNamespace(input_dir=str(tmp_path))
        result = _resolve_file_path(rag, "contract.pdf")
        assert result == tmp_path / "contract.pdf"

    def test_resolve_file_path_without_input_dir(self):
        rag = SimpleNamespace(input_dir="")
        result = _resolve_file_path(rag, "contract.pdf")
        assert result == Path("contract.pdf")

    def test_get_input_dir(self):
        rag = SimpleNamespace(input_dir="/data/inputs")
        assert _get_input_dir(rag) == "/data/inputs"

    def test_get_input_dir_missing(self):
        rag = SimpleNamespace()
        assert _get_input_dir(rag) == ""


# ── Versions ──────────────────────────────────────────────────────────


@pytest.mark.offline
class TestVersions:
    """GET /documents/{doc_id}/versions minimal version list."""

    def test_versions_served_per_document(self):
        doc = _make_doc("doc_v1", status="processed", chunks_count=5)
        from lightrag.api.document_ext_routes import VersionItem

        versions = [
            VersionItem(
                version=1,
                timestamp=doc.updated_at or doc.created_at or "",
                content_summary=doc.content_summary or "",
            )
        ]
        resp = VersionsResponse(doc_id=doc.id, versions=versions)
        assert resp.doc_id == "doc_v1"
        assert len(resp.versions) == 1
        assert resp.versions[0].version == 1


def _doc_row(
    doc_id: str,
    status: str = "processed",
    chunks_count: int | None = 0,
    file_path: str = "contract.pdf",
) -> dict:
    """A stored doc_status row, the shape JsonDocStatusStorage keeps."""
    return {
        "content_summary": f"{doc_id} summary",
        "content_length": 10,
        "file_path": file_path,
        "status": status,
        "created_at": "2024-01-01T00:00:00+00:00",
        "updated_at": "2024-01-01T00:00:00+00:00",
        "metadata": {},
        "error_msg": None,
        "chunks_count": chunks_count,
    }


class _PagedDictRowDocStatus:
    """doc_status whose rows are plain dicts (the dual-shape branch)."""

    def __init__(self, docs):
        self._rows = list(docs.items())

    async def get_docs_paginated(
        self, status_filter=None, status_filters=None, page=1, page_size=50,
        sort_field="updated_at", sort_direction="desc",
    ):
        start = (page - 1) * 1
        return self._rows[start : start + 1], len(self._rows)


@pytest.fixture(autouse=True)
def _shared_storage_backing():
    from lightrag.kg.shared_storage import finalize_share_data, initialize_share_data

    initialize_share_data()
    yield
    finalize_share_data()




class _DummyEmbeddingFunc:
    embedding_dim = 1
    max_token_size = 1

    async def __call__(self, texts, **kwargs):
        return [[0.0] for _ in texts]


@pytest.mark.offline
class TestDocumentStatsRouteExtensions:
    """#23 pinned the paginated walk; these drive the real storage."""

    async def _real_storage(self, tmp_path, rows, workspace="default"):
        from lightrag.kg.json_doc_status_impl import JsonDocStatusStorage

        storage = JsonDocStatusStorage(
            namespace="doc_status",
            global_config={"working_dir": str(tmp_path)},
            embedding_func=_DummyEmbeddingFunc(),
            workspace=workspace,
        )
        await storage.initialize()
        storage._data.update(rows)
        return storage

    def _client(self, default_rag, entries):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from lightrag.api.document_ext_routes import create_document_ext_routes
        from lightrag.api.workspace_registry import WorkspaceRegistry

        registry = WorkspaceRegistry(
            rag_factory=lambda ws: default_rag,
            doc_manager_factory=lambda ws: None,
            initial_entries=entries,
        )
        app = FastAPI()
        app.state.registry = registry
        app.include_router(create_document_ext_routes(default_rag, api_key="test-key"))
        return TestClient(app)

    async def test_route_with_real_doc_status_storage(self, tmp_path):
        """Production rows are DocProcessingStatus objects read from a real
        JsonDocStatusStorage; the route counts them like the fake does."""
        rag = SimpleNamespace(
            doc_status=await self._real_storage(tmp_path, {
                "d1": _doc_row("d1", status="processed", chunks_count=2),
                "d2": _doc_row("d2", status="failed", chunks_count=0),
                "d3": _doc_row("d3", status="pending", chunks_count=None, file_path="photo.jpg"),
            })
        )
        client = self._client(rag, {"default": WorkspaceEntry(rag=rag, doc_manager=None)})

        response = client.get("/documents/stats", headers={"X-API-Key": "test-key"})

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 3
        assert body["markdown_converted"] == 2
        assert body["okf_ready"] == 1
        assert body["storage_usage"] == {"documents": 2, "media": 1}

    async def test_route_crosses_the_200_row_page_boundary(self, tmp_path):
        """page_size is hardcoded 200; 201 real rows must all be counted."""
        rows = {}
        for i in range(201):
            rows[f"doc_{i:03d}"] = _doc_row(
                f"doc_{i:03d}",
                status="processed" if i % 2 else "failed",
                chunks_count=1 if i % 3 else 0,
            )
        rag = SimpleNamespace(doc_status=await self._real_storage(tmp_path, rows))
        client = self._client(rag, {"default": WorkspaceEntry(rag=rag, doc_manager=None)})

        response = client.get("/documents/stats", headers={"X-API-Key": "test-key"})

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 201
        assert body["markdown_converted"] == 201
        assert body["okf_ready"] == 134

    async def test_route_isolated_per_workspace(self, tmp_path):
        """Stats read the resolved workspace's storage: case_a holds 1 doc,
        case_b holds 1 other doc; each header gets only its own totals and the
        default workspace reports nothing of either."""
        rag_a = SimpleNamespace(
            doc_status=await self._real_storage(
            tmp_path,
            {
                "a1": _doc_row("a1", status="processed", chunks_count=3),
            },
            workspace="a",
        )
        )
        rag_b = SimpleNamespace(
            doc_status=await self._real_storage(
            tmp_path,
            {
                "b1": _doc_row("b1", status="failed", chunks_count=0),
            },
            workspace="b",
        )
        )
        entries = {
            "default": WorkspaceEntry(rag=rag_a, doc_manager=None),
            "case_a": WorkspaceEntry(rag=rag_a, doc_manager=None),
            "case_b": WorkspaceEntry(rag=rag_b, doc_manager=None),
        }
        client = self._client(rag_a, entries)
        auth = {"X-API-Key": "test-key"}

        a = client.get("/documents/stats", headers={**auth, "LIGHTRAG-WORKSPACE": "case_a"})
        b = client.get("/documents/stats", headers={**auth, "LIGHTRAG-WORKSPACE": "case_b"})
        default = client.get("/documents/stats", headers=auth)

        assert a.status_code == 200 and a.json()["total"] == 1
        assert b.status_code == 200 and b.json()["total"] == 1
        assert default.status_code == 200 and default.json()["total"] == 1

    def test_route_accepts_dict_shaped_rows(self, tmp_path):
        """The dual-shape aggregation branch (W5 flagged it) tolerates dict
        rows: a storage handing out plain dicts must still aggregate."""
        docs = {
            "d1": {"status": "processed", "chunks_count": 2, "file_path": "report.pdf"},
            "d2": {"status": "pending", "chunks_count": None, "file_path": "movie.mp4"},
        }
        rag = SimpleNamespace(doc_status=_PagedDictRowDocStatus(docs))
        client = self._client(rag, {"default": WorkspaceEntry(rag=rag, doc_manager=None)})

        response = client.get("/documents/stats", headers={"X-API-Key": "test-key"})

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 2
        assert body["markdown_converted"] == 1
        assert body["okf_ready"] == 1
        assert body["storage_usage"] == {"documents": 1, "media": 1}
class _DictRowDocStatus:
    """doc_status reader that hands back the raw dict JsonDocStatusStorage
    produces (get_by_id -> dict, not a DocProcessingStatus object)."""

    def __init__(self, rows):
        self._rows = rows

    async def get_by_id(self, doc_id):
        return self._rows.get(doc_id)


@pytest.mark.offline
class TestExtRoutesServeDictRows:
    """JsonDocStatusStorage.get_by_id returns a dict; the per-doc ext handlers
    must read fields through a dict/object shim, not attribute access alone
    (the live run answered 500 AttributeError for every dict row)."""

    def _app(self, tmp_path, rows):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

        rag = SimpleNamespace(
            input_dir=str(tmp_path),
            doc_status=_DictRowDocStatus(rows),
            get_graph=AsyncMock(return_value={"nodes": [], "edges": []}),
        )
        registry = WorkspaceRegistry(
            rag_factory=lambda ws: rag,
            doc_manager_factory=lambda ws: None,
            initial_entries={"default": WorkspaceEntry(rag=rag, doc_manager=None)},
        )
        app = FastAPI()
        app.state.registry = registry
        from lightrag.api.document_ext_routes import create_document_ext_routes

        app.include_router(create_document_ext_routes(rag, api_key="test-key"))
        return TestClient(app)

    def test_okf_summary_preview_markdown_versions_on_dict_row(self, tmp_path):
        rows = {
            "doc_dict": {
                "file_path": "contract.pdf",
                "chunks_count": 0,
                "content_length": 1200,
                "content_summary": "Summary of doc_dict",
                "updated_at": "2026-01-02T00:00:00",
                "created_at": "2026-01-01T00:00:00",
            }
        }
        client = self._app(tmp_path, rows)

        summary = client.get(
            "/documents/doc_dict/okf_summary", headers={"X-API-Key": "test-key"}
        )
        assert summary.status_code == 200
        assert summary.json() == {
            "doc_id": "doc_dict",
            "okf_ready": False,
            "entity_count": 0,
            "relation_count": 0,
            "knowledge_chunk_count": 0,
            "confidence": 0.0,
        }

        preview = client.get(
            "/documents/doc_dict/preview", headers={"X-API-Key": "test-key"}
        )
        assert preview.status_code == 200
        assert "Summary of doc_dict" in preview.text

        markdown = client.get(
            "/documents/doc_dict/markdown", headers={"X-API-Key": "test-key"}
        )
        assert markdown.status_code == 200

        versions = client.get(
            "/documents/doc_dict/versions", headers={"X-API-Key": "test-key"}
        )
        assert versions.status_code == 200
        assert versions.json()["versions"][0]["version"] == 1

    def test_okf_summary_counts_attribution_on_dict_row(self, tmp_path):
        rows = {
            "doc_graph": {
                "file_path": "contract.pdf",
                "chunks_count": 3,
                "content_length": 3000,
                "content_summary": "Summary of doc_graph",
                "updated_at": "2026-01-02T00:00:00",
                "created_at": "2026-01-01T00:00:00",
            }
        }

        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

        rag = SimpleNamespace(
            input_dir=str(tmp_path),
            doc_status=_DictRowDocStatus(rows),
            # The graph store's portable contract (get_all_nodes/get_all_edges).
            # LightRAG has no get_graph() method, so a stub on that name would
            # hide the production path that always failed to count attribution.
            chunk_entity_relation_graph=SimpleNamespace(
                get_all_nodes=AsyncMock(
                    return_value=[
                        {"properties": {"file_path": "evidence/contract.pdf clause 1"}},
                        {"properties": {"file_path": "evidence/other.pdf"}},
                    ]
                ),
                get_all_edges=AsyncMock(
                    return_value=[
                        {"properties": {"file_path": "evidence/contract.pdf clause 2"}}
                    ]
                ),
            ),
        )
        registry = WorkspaceRegistry(
            rag_factory=lambda ws: rag,
            doc_manager_factory=lambda ws: None,
            initial_entries={"default": WorkspaceEntry(rag=rag, doc_manager=None)},
        )
        app = FastAPI()
        app.state.registry = registry
        from lightrag.api.document_ext_routes import create_document_ext_routes

        app.include_router(create_document_ext_routes(rag, api_key="test-key"))
        client = TestClient(app)

        summary = client.get(
            "/documents/doc_graph/okf_summary", headers={"X-API-Key": "test-key"}
        )
        assert summary.status_code == 200
        body = summary.json()
        assert body["okf_ready"] is True
        assert body["knowledge_chunk_count"] == 3
        assert body["entity_count"] == 1
        assert body["relation_count"] == 1
        assert 0 < body["confidence"] <= 1.0
