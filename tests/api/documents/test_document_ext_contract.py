"""HTTP contract of the document extension routes (law-case-workbench Task 3
plus the round-2 markdown edit).

Covers the positive and negative surface of every extension endpoint over
fake rags and a real workspace registry:

- ``GET /documents/stats`` aggregation, ``GET .../okf_summary`` per-document
  attribution (zero counts for a pending document),
- ``GET .../preview`` (physical file, then the summary fallback),
- ``GET .../download`` as an attachment that never removes the document
  from the list,
- ``GET .../markdown`` main path / recorded-path / summary fallbacks,
- ``GET .../versions`` placeholder fallback vs the real version history,
- ``PUT .../markdown``: write location identical to the GET main path,
  version append + 20-entry rolling trim, doc_summary refresh, workspace
  isolation, anchor/empty-body refusals, auth and 404s.

The ``PUT`` never triggers re-extraction: the handler touches only the
markdown file, the version store and two doc_status fields, which the
no-re-extract pins below assert structurally.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Importing the routers loads ``lightrag.api.config`` which parses ``sys.argv``
# via argparse; stash argv so pytest's CLI flags don't trip the parser. The
# document router is pre-imported here because PUT markdown lazily imports
# ``UNKNOWN_FILE_SOURCE`` from it inside the handler.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_document_routes = importlib.import_module("lightrag.api.routers.document_routes")
sys.argv = _original_argv

from lightrag.api.document_ext_routes import (  # noqa: E402
    create_document_ext_routes,
)

pytestmark = pytest.mark.offline

_HEADERS = {"X-API-Key": "test-key"}


def _doc(
    doc_id: str,
    *,
    file_path: str = "contract.pdf",
    status: str = "processed",
    chunks_count: int | None = 5,
    content: str | None = None,
) -> SimpleNamespace:
    """A doc_status row shaped like DocProcessingStatus (the surface the
    extension routes touch)."""
    return SimpleNamespace(
        id=doc_id,
        status=status,
        chunks_count=chunks_count,
        file_path=file_path,
        content_length=len(content) if content else 5000,
        content_summary=content[:100] if content else f"Summary of {doc_id}",
        created_at="2026-01-01T00:00:00+00:00",
        updated_at="2026-01-02T00:00:00+00:00",
    )


class _FakeDocStatus:
    """In-memory doc_status: point reads + the real update-doc-fields shape."""

    def __init__(self, docs):
        self.docs = dict(docs)
        self.updates: list[tuple[str, dict]] = []

    async def get_by_id(self, doc_id):
        return self.docs.get(doc_id)

    async def get_all_docs(self):
        return dict(self.docs)

    async def get_all_status_counts(self):
        return {"processed": len(self.docs)}

    async def update_doc_status_fields(self, doc_id, fields, *, missing_ok=False):
        row = self.docs.get(doc_id)
        if row is None:
            if missing_ok:
                return
            raise RuntimeError(f"no such document: {doc_id}")
        for key, value in fields.items():
            setattr(row, key, value)
        self.updates.append((doc_id, dict(fields)))


def _fake_rag(input_dir: Path, docs):
    return SimpleNamespace(input_dir=str(input_dir), doc_status=_FakeDocStatus(docs))


def _build_registry(rags: dict[str, SimpleNamespace]):
    """A real Wave 1 registry over fake rags (each with its own input dir)."""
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


def _build_single_client(rag: SimpleNamespace):
    """One-workspace app: the registry holds one entry under the default
    workspace so get_workspace_entry resolves it per request."""
    app = FastAPI()
    app.include_router(create_document_ext_routes(rag, api_key="test-key"))
    app.state.registry = _build_registry({"default": rag})
    return TestClient(app)


# ── GET /documents/stats ─────────────────────────────────────────────────


def test_stats_aggregates_conversion_stages_and_storage_buckets(tmp_path):
    """The source page's four stat cards: totals, conversion, OKF, buckets."""
    docs = {
        "doc_a": _doc("doc_a", status="processed", chunks_count=5),
        "doc_b": _doc("doc_b", status="pending", chunks_count=None),
        "doc_c": _doc("doc_c", file_path="photo.jpg", chunks_count=0),
    }
    client = _build_single_client(_fake_rag(tmp_path, docs))

    response = client.get("/documents/stats", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert body["markdown_converted"] == 2  # a + c (processed / has chunks)
    assert body["okf_ready"] == 1  # only doc_a has chunks
    assert body["storage_usage"] == {"documents": 2, "media": 1}


def test_stats_on_an_empty_workspace_is_all_zero(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {}))

    response = client.get("/documents/stats", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.json()["total"] == 0
    assert response.json()["markdown_converted"] == 0
    assert response.json()["okf_ready"] == 0


# ── GET /documents/{doc_id}/okf_summary ──────────────────────────────────


def test_okf_summary_counts_graph_attribution(tmp_path):
    """A processed document's entities/relations are counted from graph nodes."""
    doc = _doc("doc_okf", chunks_count=12)
    rag = _fake_rag(tmp_path, {"doc_okf": doc})

    # Stub the real graph-store contract (get_all_nodes/get_all_edges), not
    # rag.get_graph() — that method never existed on LightRAG, which is why
    # attribution counts were always zero in production.
    rag.chunk_entity_relation_graph = SimpleNamespace(
        get_all_nodes=AsyncMock(
            return_value=[
                {"properties": {"file_path": "contract.pdf"}},
                {"properties": {"file_path": "other.pdf"}},
            ]
        ),
        get_all_edges=AsyncMock(
            return_value=[{"properties": {"file_path": "contract.pdf"}}]
        ),
    )
    client = _build_single_client(rag)

    response = client.get("/documents/doc_okf/okf_summary", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["okf_ready"] is True
    assert body["entity_count"] == 1
    assert body["relation_count"] == 1
    assert body["knowledge_chunk_count"] == 12


def test_okf_summary_without_contribution_is_zeroed(tmp_path):
    """A pending document has no graph contribution: okf_ready false, zeros."""
    client = _build_single_client(_fake_rag(tmp_path, {"doc_pend": _doc("doc_pend", status="pending", chunks_count=None)}))

    response = client.get("/documents/doc_pend/okf_summary", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["okf_ready"] is False
    assert body["entity_count"] == 0
    assert body["relation_count"] == 0
    assert body["knowledge_chunk_count"] == 0


def test_okf_summary_unknown_document_is_404(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {}))

    response = client.get("/documents/no_such/okf_summary", headers=_HEADERS)

    assert response.status_code == 404, response.text


# ── GET /documents/{doc_id}/preview ──────────────────────────────────────


def test_preview_serves_the_physical_file(tmp_path):
    (tmp_path / "contract.pdf").write_text("first page text", encoding="utf-8")
    client = _build_single_client(
        _fake_rag(tmp_path, {"doc-1": _doc("doc-1", content="first page text")})
    )

    response = client.get("/documents/doc-1/preview", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.text == "first page text"


def test_preview_without_the_file_falls_back_to_the_summary(tmp_path):
    """No physical file: the preview still answers from doc_status."""
    client = _build_single_client(
        _fake_rag(tmp_path, {"doc-1": _doc("doc-1", content="stored summary only")})
    )

    response = client.get("/documents/doc-1/preview", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.text == "stored summary only"


# ── GET /documents/{doc_id}/download ─────────────────────────────────────


def test_download_is_an_attachment_and_leaves_the_list_unchanged(tmp_path):
    """The download streams the original file with an attachment header and
    never removes the document from the list (列表不减少)."""
    (tmp_path / "contract.pdf").write_bytes(b"%PDF-1.4 original bytes")
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    listed_before = client.get("/documents/stats", headers=_HEADERS).json()

    response = client.get("/documents/doc-1/download", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.content == b"%PDF-1.4 original bytes"
    assert response.headers["content-disposition"].startswith("attachment")
    assert "contract.pdf" in response.headers["content-disposition"]

    listed_after = client.get("/documents/stats", headers=_HEADERS).json()
    assert listed_after == listed_before
    assert listed_after["total"] == 1


def test_download_without_the_file_is_404(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.get("/documents/doc-1/download", headers=_HEADERS)

    assert response.status_code == 404, response.text
    assert "File not found on disk" in response.json()["detail"]


# ── GET /documents/{doc_id}/markdown ─────────────────────────────────────


def test_markdown_reads_the_main_path_file(tmp_path):
    (tmp_path / "contract.md").write_text("# 证据清单\n正文", encoding="utf-8")
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.get("/documents/doc-1/markdown", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.text == "# 证据清单\n正文"


def test_markdown_falls_back_to_the_recorded_path(tmp_path):
    """A document stored as .md itself: the recorded path is served."""
    (tmp_path / "notes.md").write_text("recorded markdown", encoding="utf-8")
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1", file_path="notes.md")}))

    response = client.get("/documents/doc-1/markdown", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.text == "recorded markdown"


def test_markdown_without_any_file_falls_back_to_the_summary(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.get("/documents/doc-1/markdown", headers=_HEADERS)

    assert response.status_code == 200, response.text
    assert response.text == "Summary of doc-1"


# ── GET /documents/{doc_id}/versions ─────────────────────────────────────


def test_versions_without_history_falls_back_to_the_placeholder(tmp_path):
    """No version store file: the minimal single-entry placeholder."""
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.get("/documents/doc-1/versions", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["doc_id"] == "doc-1"
    assert len(body["versions"]) == 1
    assert body["versions"][0]["version"] == 1
    assert body["versions"][0]["content_summary"] == "Summary of doc-1"


def test_versions_unknown_document_is_404(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {}))

    response = client.get("/documents/no_such/versions", headers=_HEADERS)

    assert response.status_code == 404, response.text


# ── PUT /documents/{doc_id}/markdown ─────────────────────────────────────


def test_put_markdown_writes_where_get_reads_and_get_reads_it_back(tmp_path):
    """PUT writes Path(input_dir)/{stem}.md — byte-identical to the GET main
    path — and the GET immediately reads the edit back."""
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.put(
        "/documents/doc-1/markdown",
        headers=_HEADERS,
        json={"markdown": "# 修订后正文\n新证据"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["doc_id"] == "doc-1"
    assert body["version"] == 1
    assert body["content_summary"] == "# 修订后正文\n新证据"
    assert body["size_bytes"] == len("# 修订后正文\n新证据".encode("utf-8"))
    assert body["timestamp"] != ""

    read_back = client.get("/documents/doc-1/markdown", headers=_HEADERS)
    assert read_back.status_code == 200, read_back.text
    assert read_back.text == "# 修订后正文\n新证据"

    # The physical file IS the GET main path.
    assert (tmp_path / "contract.md").read_text(encoding="utf-8") == (
        "# 修订后正文\n新证据"
    )


def test_put_markdown_appends_versions_and_trims_to_twenty(tmp_path):
    """Each PUT appends one entry; the store keeps the newest 20."""
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    for i in range(25):
        response = client.put(
            "/documents/doc-1/markdown",
            headers=_HEADERS,
            json={"markdown": f"revision {i}"},
        )
        assert response.status_code == 200, response.text
        assert response.json()["version"] == i + 1

    history = client.get("/documents/doc-1/versions", headers=_HEADERS).json()

    assert len(history["versions"]) == 20
    assert history["versions"][0]["version"] == 6  # oldest five dropped
    assert history["versions"][-1]["version"] == 25
    assert history["versions"][-1]["content_summary"] == "revision 24"


def test_put_markdown_refreshes_the_doc_status_summary(tmp_path):
    """doc_status gains the new first-100-chars summary + a fresh updated_at."""
    rag = _fake_rag(tmp_path, {"doc-1": _doc("doc-1")})
    client = _build_single_client(rag)

    response = client.put(
        "/documents/doc-1/markdown",
        headers=_HEADERS,
        json={"markdown": "# 新摘要开头"},
    )

    assert response.status_code == 200, response.text
    assert rag.doc_status.updates == [
        (
            "doc-1",
            {
                "content_summary": "# 新摘要开头",
                "updated_at": response.json()["timestamp"],
            },
        )
    ]


def test_put_markdown_survives_a_restart(tmp_path):
    """The version store is a file: a fresh rag (same input dir) reads it."""
    rag_a = _fake_rag(tmp_path, {"doc-1": _doc("doc-1")})
    client_a = _build_single_client(rag_a)
    put = client_a.put(
        "/documents/doc-1/markdown",
        headers=_HEADERS,
        json={"markdown": "first edit"},
    )
    assert put.status_code == 200, put.text

    # A process restart: brand-new rag object, same workspace directory.
    rag_b = _fake_rag(tmp_path, {"doc-1": _doc("doc-1")})
    client_b = _build_single_client(rag_b)

    history = client_b.get("/documents/doc-1/versions", headers=_HEADERS).json()

    assert [entry["version"] for entry in history["versions"]] == [1]
    assert history["versions"][0]["content_summary"] == "first edit"
    assert (tmp_path / ".markdown_versions" / "doc-1.json").exists()


def test_put_markdown_is_workspace_isolated(tmp_path):
    """Two workspaces with same-named documents never share files or history."""
    dir_a = tmp_path / "ws_a"
    dir_b = tmp_path / "ws_b"
    rag_a = _fake_rag(dir_a, {"doc-1": _doc("doc-1")})
    rag_b = _fake_rag(dir_b, {"doc-1": _doc("doc-1")})
    rags = {"default": rag_a, "ws_b": rag_b}
    app = FastAPI()
    app.include_router(create_document_ext_routes(rag_a, api_key="test-key"))
    app.state.registry = _build_registry(rags)
    client = TestClient(app)

    response = client.put(
        "/documents/doc-1/markdown",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "ws_b"},
        json={"markdown": "edited in workspace b"},
    )

    assert response.status_code == 200, response.text
    assert (dir_b / "contract.md").read_text(encoding="utf-8") == "edited in workspace b"
    assert not (dir_a / "contract.md").exists()
    assert not (dir_a / ".markdown_versions" / "doc-1.json").exists()
    assert (dir_b / ".markdown_versions" / "doc-1.json").exists()


def test_put_markdown_without_the_anchor_is_400(tmp_path):
    """A document without a locatable file anchor cannot be edited."""
    for file_path in ("", "unknown_source"):
        rag = _fake_rag(tmp_path, {"doc-1": _doc("doc-1", file_path=file_path)})
        client = _build_single_client(rag)

        response = client.put(
            "/documents/doc-1/markdown",
            headers=_HEADERS,
            json={"markdown": "# edited"},
        )

        assert response.status_code == 400, response.text
        assert "no file anchor" in response.json()["detail"]


@pytest.mark.parametrize("markdown", ["", "   ", "\n\t"])
def test_put_markdown_with_an_empty_body_is_400(markdown, tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.put(
        "/documents/doc-1/markdown", headers=_HEADERS, json={"markdown": markdown}
    )

    assert response.status_code == 400, response.text
    assert "must not be empty" in response.json()["detail"]


def test_put_markdown_unknown_document_is_404(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {}))

    response = client.put(
        "/documents/no_such/markdown",
        headers=_HEADERS,
        json={"markdown": "# edited"},
    )

    assert response.status_code == 404, response.text


def test_put_markdown_requires_auth(tmp_path):
    client = _build_single_client(_fake_rag(tmp_path, {"doc-1": _doc("doc-1")}))

    response = client.put(
        "/documents/doc-1/markdown", json={"markdown": "# edited"}
    )

    assert response.status_code in (401, 403)


def test_put_markdown_never_triggers_re_extraction(tmp_path):
    """The edit touches only the file, the version store and the doc_status
    summary: file_path, content_length and created_at stay untouched, and no
    pipeline surface is consulted (the fake rag has none to consult)."""
    doc = _doc("doc-1", content="原始正文")
    rag = _fake_rag(tmp_path, {"doc-1": doc})
    client = _build_single_client(rag)

    before = SimpleNamespace(
        file_path=doc.file_path,
        content_length=doc.content_length,
        created_at=doc.created_at,
    )

    response = client.put(
        "/documents/doc-1/markdown",
        headers=_HEADERS,
        json={"markdown": "# 全新正文"},
    )

    assert response.status_code == 200, response.text
    assert doc.file_path == before.file_path
    assert doc.content_length == before.content_length
    assert doc.created_at == before.created_at


def test_put_markdown_write_failure_is_500_without_a_half_file(tmp_path):
    """A write failure fails loud and leaves no half-written markdown."""
    input_dir = tmp_path / "blocked"
    input_dir.write_text("not a directory", encoding="utf-8")  # a FILE, not a dir
    rag = _fake_rag(tmp_path, {"doc-1": _doc("doc-1")})
    rag.input_dir = str(input_dir)
    client = _build_single_client(rag)

    response = client.put(
        "/documents/doc-1/markdown",
        headers=_HEADERS,
        json={"markdown": "# edited"},
    )

    assert response.status_code == 500, response.text
    # No temp file survived the failed atomic write.
    assert list(input_dir.parent.glob(".contract.md.*")) == []
