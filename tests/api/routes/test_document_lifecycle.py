"""Document lifecycle contract: upload -> list -> preview/download -> delete.

Pins the source page's document flow end to end over the real document
router with a fake rag and a real DocumentManager:

- ``POST /documents/upload`` writes the physical file and the document
  appears in ``GET /documents/paginated`` (the list grows),
- ``GET .../preview`` and ``GET .../download`` serve the file; the download
  is an attachment and never removes the document from the list,
- ``POST /documents/delete_document`` removes the document: the list
  shrinks and the physical file is gone.

The pipeline behind an upload is stubbed at its module boundary
(``pipeline_enqueue_file``): the endpoint's own contract — file write,
duplicate refusal surface, response shape — is what these tests exercise;
the pipeline's internals are pinned by its own suite.
"""

from __future__ import annotations

import asyncio
import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_document_routes = importlib.import_module("lightrag.api.routers.document_routes")
sys.argv = _original_argv

create_document_routes = _document_routes.create_document_routes
create_document_ext_routes = importlib.import_module(
    "lightrag.api.document_ext_routes"
).create_document_ext_routes
DocumentManager = _document_routes.DocumentManager
DocumentWorkspaceContext = _document_routes.DocumentWorkspaceContext
DeleteDocRequest = _document_routes.DeleteDocRequest

pytestmark = pytest.mark.offline

_HEADERS = {"X-API-Key": "test-key"}
_FILE_BYTES = b"%PDF-1.4 contract body"


@pytest.fixture(autouse=True)
def _ensure_shared_storage_initialized():
    """The upload/delete guards read pipeline_status via shared storage."""
    import lightrag.kg.shared_storage as shared_storage

    shared_storage.initialize_share_data()
    yield
    if shared_storage._shared_dicts is not None:
        for key in list(shared_storage._shared_dicts.keys()):
            if key.endswith("pipeline_status") or key == "pipeline_status":
                ns = shared_storage._shared_dicts[key]
                if isinstance(ns, dict):
                    ns["busy"] = False
                    ns["scanning"] = False


def _doc(doc_id: str, *, file_path: str | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        id=doc_id,
        status="processed",
        chunks_count=3,
        file_path=file_path or f"{doc_id}.pdf",
        content_length=len(_FILE_BYTES),
        track_id="track-1",
        error_msg=None,
        content_summary=f"Summary of {doc_id}",
        created_at="2026-01-01T00:00:00+00:00",
        updated_at="2026-01-02T00:00:00+00:00",
        metadata={},
    )


class _FakeDocStatus:
    """In-memory doc_status covering the surface upload/paginated/delete touch."""

    def __init__(self, docs):
        self.docs = dict(docs)

    async def get_by_id(self, doc_id):
        return self.docs.get(doc_id)

    async def get_doc_by_file_basename(self, basename):
        return None

    async def get_full_docs_by_ids(self, doc_ids, *, strict=False):
        # The document router's download hydrates through full_docs; the
        # fake rows are the same doc_status objects (attribute-accessible).
        return {
            doc_id: doc
            for doc_id in doc_ids
            if (doc := self.docs.get(doc_id)) is not None
        }

    async def get_all_docs(self):
        return dict(self.docs)

    async def get_all_status_counts(self):
        return {"processed": len(self.docs)}

    async def get_docs_paginated(self, **kwargs):
        docs = list(self.docs.values())
        return [(doc.id, doc) for doc in docs], len(docs)

    async def update_doc_status_fields(self, doc_id, fields, *, missing_ok=False):
        row = self.docs.get(doc_id)
        if row is None:
            if missing_ok:
                return
            raise RuntimeError(f"no such document: {doc_id}")
        for key, value in fields.items():
            setattr(row, key, value)


class _FakeRag:
    """The rag surface the document routes touch; deletions pop doc_status."""

    def __init__(self, input_dir: Path, docs):
        self.workspace = "default"
        self.input_dir = str(input_dir)
        self.doc_status = _FakeDocStatus(docs)
        self.adelete_by_doc_id = AsyncMock(side_effect=self._delete)
        # The processing loop behind an upload is stubbed at the pipeline
        # boundary; the fake rag only needs to not explode when driven.
        self.apipeline_process_enqueue_documents = AsyncMock(return_value=None)

    async def _delete(self, doc_id, delete_file=True, delete_llm_cache=False):
        self.doc_status.docs.pop(doc_id, None)
        return {"status": "success", "doc_id": doc_id}


def _workspace_registry(rag: _FakeRag, doc_manager):
    """A one-entry Wave 1 registry so both routers resolve the request's
    workspace (the default) to the fake rag AND the real doc_manager."""
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    entry = WorkspaceEntry(rag=rag, doc_manager=doc_manager)
    return WorkspaceRegistry(
        rag_factory=lambda ws: rag,
        doc_manager_factory=lambda ws: doc_manager,
        initial_entries={"default": entry},
    )


def _build_client(rag: _FakeRag, doc_manager, monkeypatch) -> TestClient:
    """The document router on a bare app; the pipeline stubbed at its boundary."""
    monkeypatch.setattr(
        _document_routes,
        "global_args",
        SimpleNamespace(max_upload_size=None),
    )
    enqueues: list[tuple] = []

    async def _fake_enqueue(rag, file_path, track_id=None, **kwargs):
        enqueues.append((str(file_path), kwargs))
        # The pipeline would register the document; the fake does it here so
        # the list endpoint can observe the upload (keyed by the stored
        # basename, like the pipeline's doc_id derivation).
        stored_name = Path(file_path).name
        rag.doc_status.docs[stored_name] = _doc(stored_name, file_path=stored_name)
        # ...and archive the source under __parsed__ like the pipeline does,
        # so the document router's download resolution finds it.
        parsed_dir = Path(doc_manager.input_dir) / "__parsed__"
        parsed_dir.mkdir(parents=True, exist_ok=True)
        (parsed_dir / stored_name).write_bytes(Path(file_path).read_bytes())
        return True, track_id or "track-1"

    monkeypatch.setattr(_document_routes, "pipeline_enqueue_file", _fake_enqueue)
    app = FastAPI()
    app.include_router(create_document_routes(rag, doc_manager, api_key="test-key"))
    # The source page's preview/download ride the extension router, which
    # resolves the workspace through the Wave 1 registry.
    app.include_router(create_document_ext_routes(rag, api_key="test-key"))
    app.state.registry = _workspace_registry(rag, doc_manager)
    app.state.background_tasks = set()
    return TestClient(app), enqueues


def test_upload_adds_the_document_to_the_list(tmp_path, monkeypatch):
    """An upload writes the physical file and the list grows by one."""
    rag = _FakeRag(tmp_path, {})
    doc_manager = DocumentManager(str(tmp_path))
    client, enqueues = _build_client(rag, doc_manager, monkeypatch)

    listed_before = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["pagination"]["total_count"]

    response = client.post(
        "/documents/upload",
        headers=_HEADERS,
        files={"file": ("contract.pdf", _FILE_BYTES, "application/pdf")},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "success"
    assert "contract.pdf" in body["message"]
    assert body["track_id"] != ""
    assert (tmp_path / "contract.pdf").read_bytes() == _FILE_BYTES
    assert len(enqueues) == 1

    listed_after = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["pagination"]["total_count"]
    assert listed_after == listed_before + 1


def test_preview_and_download_serve_the_uploaded_file(tmp_path, monkeypatch):
    """Preview serves text; download is an attachment (列表不减少)."""
    rag = _FakeRag(tmp_path, {})
    doc_manager = DocumentManager(str(tmp_path))
    client, _ = _build_client(rag, doc_manager, monkeypatch)
    client.post(
        "/documents/upload",
        headers=_HEADERS,
        files={"file": ("contract.pdf", _FILE_BYTES, "application/pdf")},
    )

    listed_before = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["pagination"]["total_count"]

    listed = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["documents"]
    doc_id = listed[0]["id"]

    preview = client.get(f"/documents/{doc_id}/preview", headers=_HEADERS)
    assert preview.status_code == 200, preview.text

    download = client.get(f"/documents/{doc_id}/download", headers=_HEADERS)
    assert download.status_code == 200, download.text
    assert download.content == _FILE_BYTES
    assert download.headers["content-disposition"].startswith("attachment")

    listed_after = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["pagination"]["total_count"]
    assert listed_after == listed_before


def test_delete_removes_the_document_and_its_file(tmp_path, monkeypatch):
    """A deletion shrinks the list and removes the physical file."""
    rag = _FakeRag(tmp_path, {})
    doc_manager = DocumentManager(str(tmp_path))
    client, _ = _build_client(rag, doc_manager, monkeypatch)
    client.post(
        "/documents/upload",
        headers=_HEADERS,
        files={"file": ("contract.pdf", _FILE_BYTES, "application/pdf")},
    )
    listed = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["documents"]
    doc_id = listed[0]["id"]

    tasks: set = set()

    async def _fake_background_delete(rag, doc_manager, doc_ids, delete_file, delete_llm_cache, token):
        # The deletion body is pinned by its own suite; here the contract is
        # that the documents (and their files, when asked) are gone afterwards.
        for doc_id in doc_ids:
            doc = rag.doc_status.docs.get(doc_id)
            await rag.adelete_by_doc_id(doc_id, delete_file=delete_file)
            if delete_file and doc is not None:
                # The deletion removes the source wherever the pipeline left it:
                # the input copy and the archived copy under __parsed__.
                (Path(doc_manager.input_dir) / doc.file_path).unlink(missing_ok=True)
                (Path(doc_manager.input_dir) / "__parsed__" / doc.file_path).unlink(
                    missing_ok=True
                )

    monkeypatch.setattr(
        _document_routes, "background_delete_documents", _fake_background_delete
    )

    async def _drive_delete():
        endpoint = [
            route.endpoint
            for route in create_document_routes(rag, doc_manager).routes
            if getattr(route, "name", "") == "delete_document"
        ][-1]
        response = await endpoint(
            DeleteDocRequest(doc_ids=[doc_id], delete_file=True),
            managed_tasks=tasks,
            workspace_ctx=DocumentWorkspaceContext(
                rag=rag, doc_manager=doc_manager, workspace="default"
            ),
        )
        assert response.status == "deletion_started", response
        for task in list(tasks):
            await task

    asyncio.run(_drive_delete())

    listed_after = client.post(
        "/documents/paginated", headers=_HEADERS, json={}
    ).json()["pagination"]["total_count"]
    assert listed_after == 0
    assert not (tmp_path / "contract.pdf").exists()
