"""Workspace isolation across the document surface (case = workspace).

Each HTTP request carries the ``LIGHTRAG-WORKSPACE`` header; the document
routers resolve it through the Wave 1 registry, so one app serves several
(``LightRAG``, doc-manager) pairs at once. These tests pin the isolation each
pair gets at the HTTP level:

- a document held by workspace ``A`` shows up in ``A``'s status counts and
  paginated listing, and is a 404 there — unknown — when the same doc_id is
  asked for in ``B`` or when the header is missing (the default workspace,
  never A or B);
- an illegal workspace name is refused 400 fail-closed, before any document
  is looked up;
- ``raw`` content and the download of one document read and serve only that
  document's own archived source — a doc_id belonging to one workspace
  answers 404 in the other's, never the outer workspace's bytes;
- a ``__parsed__`` holding several archived copies of one basename answers
  409 for both the raw content read and the download, in the workspace that
  owns the ambiguity only.
- a workspace lazily built on first header use gets its storages brought up
  (initialize_storages + data migration) before serving, exactly like the
  lifespan brings the default workspace up — so a data read on it is the
  documented 404 for an unknown doc_id, never a 500
  StorageNotInitializedError.

Query and graph header routing is pinned by ``test_query_workspace_routes``
and ``test_graph_routes_workspace``; the kanban status surface by
``test_document_status_patch``. This file adds the document-listing /
content / download side of the same contract.
"""

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytestmark = pytest.mark.offline

# Importing routers loads ``lightrag.api.config`` which parses ``sys.argv``
# via argparse; stash argv so pytest's CLI flags don't trip the parser.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_document_routes = __import__(
    "lightrag.api.routers.document_routes", fromlist=["create_document_routes"]
)
sys.argv = _original_argv

create_document_routes = _document_routes.create_document_routes
PARSED_DIR_NAME = _document_routes.PARSED_DIR_NAME

from lightrag.api.workspace_registry import (  # noqa: E402
    WorkspaceEntry,
    WorkspaceRegistry,
)
from lightrag.base import DocProcessingStatus, DocStatus  # noqa: E402
from lightrag.exceptions import StorageNotInitializedError  # noqa: E402

_HEADERS = {"X-API-Key": "test-key"}


class _FakeDocStatusStorage:
    """In-memory doc_status for one workspace.

    Implements the two reads the document surface needs: full-row hydration
    (``get_full_docs_by_ids``) and status counts (``get_all_status_counts``).
    Two workspaces get two instances, so a doc_id is never shared between
    them.
    """

    def __init__(self, docs):
        self.docs = dict(docs)

    async def get_full_docs_by_ids(self, doc_ids, *, strict=False):
        return {
            doc_id: doc
            for doc_id in doc_ids
            if (doc := self.docs.get(doc_id)) is not None
        }

    async def get_all_status_counts(self):
        counts = {}
        for doc in self.docs.values():
            counts[doc.status.value] = counts.get(doc.status.value, 0) + 1
        return counts

    async def get_docs_paginated(
        self,
        status_filter=None,
        status_filters=None,
        page=1,
        page_size=50,
        sort_field="updated_at",
        sort_direction="desc",
    ):
        """Paginated listing over this workspace's own rows only."""
        rows = list(self.docs.items())
        start = (page - 1) * page_size
        return rows[start : start + page_size], len(rows)


def _doc(doc_id, file_path=None):
    return DocProcessingStatus(
        content_summary=f"{doc_id} summary",
        content_length=10,
        file_path=file_path or f"{doc_id}.pdf",
        status=DocStatus.PROCESSED,
        created_at="2024-01-01T00:00:00+00:00",
        updated_at="2024-01-01T00:00:00+00:00",
        metadata={},
    )


def _build_client(
    tmp_path: Path,
    docs_by_workspace: dict[str, dict[str, DocProcessingStatus]] | None = None,
    source_files: dict[str, dict[str, bytes]] | None = None,
):
    """One app serving N workspaces, each a (rag, doc_manager) pair.

    ``docs_by_workspace`` seeds one storage per workspace; ``source_files``
    maps workspace → {basename: bytes} written under that workspace's
    ``input_dir/__parsed__``. The default workspace's pair is adopted by the
    registry up front; every other workspace is lazily built on first header
    use, exactly like the server's lifespan does for the default pair.
    """
    docs_by_workspace = docs_by_workspace or {}
    source_files = source_files or {}
    fixtures: dict[str, dict] = {}

    def doc_manager_factory(workspace):
        fixture = fixtures.setdefault(
            workspace, {"sources": source_files.get(workspace, {})}
        )
        doc_manager = SimpleNamespace(input_dir=tmp_path / workspace)
        (doc_manager.input_dir / PARSED_DIR_NAME).mkdir(parents=True, exist_ok=True)
        fixture["doc_manager"] = doc_manager
        fixture["rag"] = SimpleNamespace(
            doc_status=_FakeDocStatusStorage(docs_by_workspace.get(workspace, {})),
            workspace=workspace,
            initialize_storages=AsyncMock(),
            check_and_migrate_data=AsyncMock(),
            finalize_storages=AsyncMock(),
        )
        return doc_manager

    async def rag_factory(workspace):
        # Build (or reuse) the whole pair, since the registry asks for the
        # rag before the doc_manager.
        doc_manager_factory(workspace)
        return fixtures[workspace]["rag"]

    seed: dict[str, WorkspaceEntry] = {}
    for name in docs_by_workspace:
        doc_manager_factory(name)  # builds and records the fixture
        seed[name] = WorkspaceEntry(
            rag=fixtures[name]["rag"],
            doc_manager=fixtures[name]["doc_manager"],
        )
    if "default" not in fixtures:
        doc_manager_factory("default")

    registry = WorkspaceRegistry(
        rag_factory=rag_factory,
        doc_manager_factory=doc_manager_factory,
        initial_entries=seed,
    )

    app = FastAPI()
    # The document resolver reads the registry from app.state, not from the
    # factory (single-workspace servers wire nothing and keep closure-bound
    # behavior) — mount it the way the server's lifespan does.
    app.state.registry = registry
    app.include_router(
        create_document_routes(
            fixtures["default"]["rag"],
            fixtures["default"]["doc_manager"],
            api_key="test-key",
        )
    )
    client = TestClient(app)

    for workspace, sources in source_files.items():
        doc_manager_factory(workspace)
        parsed_dir = fixtures[workspace]["doc_manager"].input_dir / PARSED_DIR_NAME
        for basename, payload in sources.items():
            (parsed_dir / basename).write_bytes(payload)

    return client


def test_a_document_is_visible_only_in_its_workspace(tmp_path):
    """A's doc appears in A's counts; B and the default workspace see none."""
    client = _build_client(
        Path("/tmp/unused-isolation"),  # path never read, only per-workspace dirs
        docs_by_workspace={
            "case_a": {"doc-1": _doc("doc-1")},
        },
    )

    a_counts = client.get(
        "/documents/status_counts", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"}
    )
    b_counts = client.get(
        "/documents/status_counts", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"}
    )
    default_counts = client.get("/documents/status_counts", headers=_HEADERS)

    assert a_counts.status_code == 200
    assert a_counts.json() == {"status_counts": {"processed": 1}}
    assert b_counts.status_code == 200
    assert b_counts.json() == {"status_counts": {}}
    assert default_counts.status_code == 200
    assert default_counts.json() == {"status_counts": {}}


def test_paginated_listing_is_isolated_per_workspace(tmp_path):
    """A's paginated page lists A's doc; B's page is empty, never A's rows.

    The listing endpoint reads the resolved workspace's doc_status only, so
    a doc_id's presence is workspace-scoped: B neither sees A's row nor
    reports it in its total/status counts.
    """
    client = _build_client(
        Path("/tmp/unused-isolation"),
        docs_by_workspace={
            "case_a": {"doc-1": _doc("doc-1")},
        },
    )

    page_a = client.post(
        "/documents/paginated",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
        json={},
    )
    page_b = client.post(
        "/documents/paginated",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
        json={},
    )

    assert page_a.status_code == 200
    body_a = page_a.json()
    assert body_a["pagination"]["total_count"] == 1
    assert [d["id"] for d in body_a["documents"]] == ["doc-1"]
    assert body_a["status_counts"] == {"processed": 1}

    assert page_b.status_code == 200
    body_b = page_b.json()
    assert body_b["pagination"]["total_count"] == 0
    assert body_b["documents"] == []
    assert body_b["status_counts"] == {}


def test_a_document_content_and_download_stay_404_in_other_workspaces(tmp_path):
    """The same doc_id answers 200 in A, 404 in B and in the no-header default."""
    client = _build_client(
        tmp_path,
        docs_by_workspace={"case_a": {"doc-1": _doc("doc-1")}},
        source_files={"case_a": {"doc-1.pdf": b"alpha bytes"}},
    )

    content_a = client.get(
        "/documents/doc-1/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
    )
    download_a = client.get(
        "/documents/doc-1/download",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
    )
    content_b = client.get(
        "/documents/doc-1/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
    )
    download_default = client.get(
        "/documents/doc-1/download", headers=_HEADERS
    )

    assert content_a.status_code == 200
    assert content_a.text == "alpha bytes"
    assert download_a.status_code == 200
    assert download_a.content == b"alpha bytes"
    assert content_b.status_code == 404
    assert download_default.status_code == 404


def test_an_illegal_workspace_header_is_refused_400_before_any_lookup(tmp_path):
    """A bad workspace name answers 400, never a document from another case."""
    client = _build_client(
        tmp_path,
        docs_by_workspace={"case_a": {"doc-1": _doc("doc-1")}},
        source_files={"case_a": {"doc-1.pdf": b"alpha bytes"}},
    )

    for bad_header in ("a/b", "../etc", "case a", "$internal"):
        response = client.get(
            "/documents/doc-1/content",
            headers={**_HEADERS, "LIGHTRAG-WORKSPACE": bad_header},
        )
        assert response.status_code == 400, bad_header
        # 404 would mean the name was silently rewritten into a real workspace.
        assert response.json()["detail"] != "Document doc-1 not found"


def test_ambiguous_archived_copies_answer_409_only_in_the_owning_workspace(tmp_path):
    """Two archived copies of one basename: 409 in the owning workspace only.

    The exact recorded basename is absent, so resolution falls to the
    numbered variants — two of them make the source ambiguous, and the
    refusal must not leak into the workspace that holds no such archive.
    """
    client = _build_client(
        tmp_path,
        docs_by_workspace={
            "case_a": {"doc-1": _doc("doc-1", file_path="report.pdf")},
        },
        source_files={
            "case_a": {
                "report_001.pdf": b"first copy",
                "report_002.pdf": b"second copy",
            }
        },
    )

    content_a = client.get(
        "/documents/doc-1/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
    )
    download_a = client.get(
        "/documents/doc-1/download",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
    )
    content_b = client.get(
        "/documents/doc-1/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"},
    )

    assert content_a.status_code == 409
    assert "report_001.pdf" in content_a.json()["detail"]
    assert download_a.status_code == 409
    # B never resolves A's archive: the document itself is unknown there.
    assert content_b.status_code == 404


def test_lone_archived_variant_is_served_as_the_renamed_source(tmp_path):
    """One numbered variant is the document's renamed source, not an error."""
    client = _build_client(
        tmp_path,
        docs_by_workspace={
            "case_a": {"doc-1": _doc("doc-1", file_path="report.pdf")},
        },
        source_files={"case_a": {"report_001.pdf": b"renamed copy"}},
    )

    content_a = client.get(
        "/documents/doc-1/content",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_a"},
    )

    assert content_a.status_code == 200
    assert content_a.text == "renamed copy"


class TestLazyWorkspaceStorages:
    """A workspace built on first header use must be brought up like the default.

    The lifespan brings the default workspace's rag up (initialize_storages +
    data migration) at startup; a lazily built one used to be cached straight
    away, so every storage read on it failed with StorageNotInitializedError
    and surfaced as a 500 instead of the documented 404 for a doc_id the
    workspace does not hold. The rag fake below mimics that: an uninitialized
    rag raises StorageNotInitializedError from its reads until brought up.
    """

    def test_lazily_built_workspace_is_brought_up_before_serving(self, tmp_path):
        """A first request on an unknown workspace initializes its rags.

        The lazily built rag mimics a real one: its storage reads raise
        StorageNotInitializedError until initialize_storages() has run. Before
        the fix the rag was cached uninitialized, so this read answered 500;
        it must now answer the documented 404 for a doc_id it does not hold.
        """
        docs: dict[str, DocProcessingStatus] = {}

        class _GatedRag:
            """A rag whose storages are uninitialized until brought up."""

            def __init__(self, workspace: str):
                self.workspace = workspace
                self.initialized = False
                self.migrated = False
                self.doc_status = _FakeDocStatusStorage(docs)

            async def get_full_docs_by_ids(self, doc_ids, *, strict=False):
                if not self.initialized:
                    raise StorageNotInitializedError("storages not initialized")
                return {}

            async def get_all_status_counts(self):
                raise NotImplementedError

            async def initialize_storages(self):
                self.initialized = True

            async def check_and_migrate_data(self):
                self.migrated = True

            async def finalize_storages(self):
                return None

        built: list[_GatedRag] = []

        async def rag_factory(workspace):
            rag = _GatedRag(workspace)
            built.append(rag)
            return rag

        rag_default = _GatedRag("default")  # adopted, never brought up here
        registry = WorkspaceRegistry(
            rag_factory=rag_factory,
            doc_manager_factory=lambda ws: SimpleNamespace(workspace=ws),
            initial_entries={
                "default": WorkspaceEntry(
                    rag=rag_default,
                    doc_manager=SimpleNamespace(workspace="default"),
                )
            },
        )
        app = FastAPI()
        app.include_router(
            create_document_routes(
                rag_default, SimpleNamespace(input_dir=tmp_path), api_key="test-key"
            )
        )
        app.state.registry = registry
        client = TestClient(app)

        response = client.get(
            "/documents/doc-1/content",
            headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_lazy"},
        )

        assert response.status_code == 404, response.text
        lazy_rag = built[0]
        assert lazy_rag.initialized, "the lazily built rag was never initialized"
        assert lazy_rag.migrated, "the lazily built rag never ran data migration"
        assert registry.get("case_lazy").rag is lazy_rag
