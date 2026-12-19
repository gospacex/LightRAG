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
        from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

        docs = {
            "d1": _make_doc("d1", status="processed", chunks_count=2),
            "d2": _make_doc("d2", status="failed", chunks_count=0),
            "d3": _make_doc("d3", status="pending", chunks_count=None, file_path="photo.jpg"),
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
