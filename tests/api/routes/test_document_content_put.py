"""HTTP contract for ``PUT /documents/{doc_id}/content`` (markdown content edit).

The endpoint replaces one document's stored ``full_docs`` text body — the edit
half of the content endpoint's ``format=markdown`` read — preserving every
other field of the row. These tests pin the HTTP layer: auth, that an edit
rewrites the body without touching identity/parse bookkeeping, the
content_hash recompute rule, optimistic concurrency (409 on a stale
``updated_at`` read from the GET echo), workspace isolation (a doc_id from
another workspace is a 404, never a leak), input validation (422 on an
empty body) and the byte limit (413).
"""

import importlib
import sys
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_document_routes = importlib.import_module("lightrag.api.routers.document_routes")
sys.argv = _original_argv

create_document_routes = _document_routes.create_document_routes

pytestmark = pytest.mark.offline

_HEADERS = {"X-API-Key": "test-key"}
_EPOCH = 1700000000
_UPDATE_TOKEN = datetime.fromtimestamp(_EPOCH, tz=timezone.utc).isoformat()


def _full_docs_row(
    doc_id: str,
    content: str,
    *,
    parse_format: str = "raw",
    content_hash: str | None = None,
    update_time: int = _EPOCH,
    other: dict | None = None,
) -> dict:
    row: dict = {
        "content": content,
        "file_path": f"{doc_id}.pdf",
        "parse_format": parse_format,
        "content_hash": content_hash,
        "update_time": update_time,
    }
    row.update(other or {})
    return row


class _FakeDocStatusStorage:
    """In-memory doc_status: ``get_full_docs_by_ids`` only (a content edit
    writes doc_status nothing, so update tracking is unneeded here)."""

    def __init__(self, docs):
        self.docs = dict(docs)

    async def get_full_docs_by_ids(self, doc_ids, *, strict=False):
        return {
            doc_id: doc for doc_id in doc_ids if (doc := self.docs.get(doc_id))
        }


class _FakeFullDocsStorage:
    """In-memory full_docs: point reads + the real upsert contract shape.

    ``supports_strict_point_reads`` true so the endpoint's strict read path
    runs; ``upsert`` replaces the row so the edit's merge is observable.
    """

    supports_strict_point_reads = True

    def __init__(self, docs):
        self.docs = dict(docs)
        self.upserts: list[tuple[str, dict]] = []

    async def get_by_id(self, doc_id):
        return self.docs.get(doc_id)

    async def get_by_id_strict(self, doc_id):
        return self.docs.get(doc_id)

    async def upsert(self, data):
        for key, row in data.items():
            self.docs[key] = dict(row)
            self.upserts.append((key, dict(row)))

    async def index_done_callback(self):
        pass


def _doc_status(doc_id: str):
    return {
        "content_summary": f"{doc_id} summary",
        "content_length": 10,
        "file_path": f"{doc_id}.pdf",
        "status": "processed",
        "created_at": "2024-01-01T00:00:00+00:00",
        "updated_at": "2024-01-01T00:00:00+00:00",
        "metadata": {},
    }


def _build_client(docs, *, workspace="default", max_text_bytes=None):
    full_docs = _FakeFullDocsStorage(docs)
    rag = SimpleNamespace(
        full_docs=full_docs,
        doc_status=_FakeDocStatusStorage({doc_id: _doc_status(doc_id) for doc_id in docs}),
        workspace=workspace,
    )
    if max_text_bytes is not None:
        rag.max_document_text_bytes = max_text_bytes
    app = FastAPI()
    app.include_router(
        create_document_routes(rag, SimpleNamespace(), api_key="test-key")
    )
    return TestClient(app), full_docs


def test_content_edit_succeeds_and_stores_the_new_body():
    """A PUT replaces the body; every other row field is preserved."""
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["content"] == "edited body"
    assert body["format"] == "markdown"
    assert body["doc_id"] == "doc-1"
    assert body["updated_at"] == _UPDATE_TOKEN
    stored = storage.docs["doc-1"]
    assert stored["content"] == "edited body"
    assert stored["file_path"] == "doc-1.pdf"
    assert stored["parse_format"] == "raw"


def test_content_edit_recomputes_the_dedup_hash():
    """A raw/lightrag body carries a hash of its text; the edit recomputes it
    so the row never claims a fingerprint of text it no longer holds."""
    from lightrag.utils_pipeline import compute_text_content_hash

    storage_hash = compute_text_content_hash("original body")
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body", content_hash=storage_hash)}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 200
    assert storage.docs["doc-1"]["content_hash"] == compute_text_content_hash(
        "edited body"
    )


@pytest.mark.parametrize(
    "stored_hash, parse_format, expected",
    [
        (None, "raw", None),
        ("abc123", "markdown", "abc123"),
        ("abc123", "docling", "abc123"),
    ],
)
def test_content_hash_update_matches_the_pipeline_rule(stored_hash, parse_format, expected):
    """Only raw/lightrag rows carry a pipeline-computed hash; other formats'
    rows keep theirs untouched, and a hashless raw row gains none from an edit."""
    client, storage = _build_client(
        {
            "doc-1": _full_docs_row(
                "doc-1",
                "original body",
                parse_format=parse_format,
                content_hash=stored_hash,
            )
        }
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 200
    assert storage.docs["doc-1"]["content_hash"] == expected


def test_content_edit_leaves_the_pipeline_status_store_untouched():
    """The edit writes full_docs only: doc_status carries processing state,
    never document text."""
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 200
    assert len(storage.upserts) == 1


def test_content_edit_sanitizes_control_characters():
    """The body lands sanitized exactly as an ingestion write would be."""
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited\x00body\nwith\x1bchars"},
    )

    assert response.status_code == 200
    assert "\x00" not in storage.docs["doc-1"]["content"]
    assert "\x1b" not in storage.docs["doc-1"]["content"]


def test_stale_updated_at_is_409():
    """An edit echoing a superseded token refuses; the body is not stored."""
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={
            "content": "edited body",
            "updated_at": "2024-01-01T00:00:00+00:00",
        },
    )

    assert response.status_code == 409
    assert response.json()["detail"].startswith(
        f"Document doc-1 was changed by another request "
        f"(updated_at {_UPDATE_TOKEN})"
    )
    assert storage.docs["doc-1"]["content"] == "original body"


def test_current_updated_at_is_accepted():
    """The GET echo token keeps an edit from overwriting a concurrent change."""
    client, _ = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    seen = client.get(
        "/documents/doc-1/content",
        headers=_HEADERS,
        params={"format": "markdown"},
    )
    assert seen.status_code == 200
    assert seen.json()["updated_at"] == _UPDATE_TOKEN

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={
            "content": "edited body",
            "updated_at": seen.json()["updated_at"],
        },
    )

    assert response.status_code == 200
    assert response.json()["content"] == "edited body"


def test_no_token_overwrites_unconditionally():
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 200
    assert storage.docs["doc-1"]["content"] == "edited body"


def test_missing_document_is_404():
    client, _ = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-missing/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 404
    assert "doc-missing" in response.json()["detail"]


def test_document_without_stored_content_is_404():
    """A doc_status row without a full_docs body cannot be edited."""
    docs = {"doc-1": _full_docs_row("doc-1", "original body")}
    docs["doc-2"] = {
        "file_path": "doc-2.pdf",
        "parse_format": "raw",
        "update_time": _EPOCH,
    }
    client, storage = _build_client(docs)

    response = client.put(
        "/documents/doc-2/content",
        headers=_HEADERS,
        json={"content": "edited body"},
    )

    assert response.status_code == 404
    assert "no stored content" in response.json()["detail"]


@pytest.mark.parametrize(
    "payload",
    [{"content": ""}, {"content": "   "}, {"content": "\n\t"}],
)
def test_empty_or_whitespace_content_is_422(payload):
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content", headers=_HEADERS, json=payload
    )

    assert response.status_code == 422
    assert storage.upserts == [], "a rejected body must not write"


def test_oversized_content_is_413():
    client, storage = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")},
        max_text_bytes=16,
    )

    response = client.put(
        "/documents/doc-1/content",
        headers=_HEADERS,
        json={"content": "x" * 40},
    )

    assert response.status_code == 413
    assert "over the 16-byte" in response.json()["detail"]
    assert storage.upserts == [], "an oversized body must not write"


def test_requires_auth():
    client, _ = _build_client(
        {"doc-1": _full_docs_row("doc-1", "original body")}
    )

    response = client.put(
        "/documents/doc-1/content", json={"content": "edited body"}
    )

    assert response.status_code in (401, 403)


def test_cross_workspace_doc_id_is_404():
    """A doc_id that exists in ANOTHER workspace is 404 here, and the other
    workspace's storage is never written."""
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    full_a = _FakeFullDocsStorage({"doc-1": _full_docs_row("doc-1", "body a")})
    full_b = _FakeFullDocsStorage({"doc-x": _full_docs_row("doc-x", "body x")})
    rag_a = SimpleNamespace(
        full_docs=full_a,
        doc_status=_FakeDocStatusStorage({"doc-1": _doc_status("doc-1")}),
        workspace="case_a",
    )
    rag_b = SimpleNamespace(
        full_docs=full_b,
        doc_status=_FakeDocStatusStorage({"doc-x": _doc_status("doc-x")}),
        workspace="case_b",
    )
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

    response = client.put(
        "/documents/doc-x/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
        json={"content": "edited body"},
    )

    assert response.status_code == 404
    assert full_a.upserts == [], "another workspace's storage is never written"

    accepted = client.put(
        "/documents/doc-x/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
        json={"content": "edited body"},
    )

    assert accepted.status_code == 200
    assert len(full_b.upserts) == 1
    assert full_b.docs["doc-x"]["content"] == "edited body"
