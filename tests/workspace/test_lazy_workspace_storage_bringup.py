"""Bring-up verification for lazily created workspaces (PR #18 follow-up).

A workspace built on first header use used to be cached straight away, so its
storages stayed in ``CREATED`` state and every data read answered
``StorageNotInitializedError`` (surfaced by the API layer as a 500). PR #18
brings the lazy build path up exactly like the lifespan brings the default
workspace up: ``initialize_storages()`` — the nine-step sequence that opens the
configuration storage, the embedding baselines and every business storage —
plus data migration, before the entry is cached.

These tests exercise the real bring-up with real file-backed storages (JSON
KV/doc-status, NetworkX graph, NanoVectorDB vector — the offline default set;
Chroma rides the same initialize loop as every other vector backend but needs
``chromadb``, which the offline environment does not install). They pin:

- after ``get_or_create`` the rag's storages are INITIALIZED and a real
  storage read works — the readiness the cached entry must have;
- the built rag is the one cached (the single instance serves it);
- a rag built WITHOUT the bring-up (the pre-PR-#18 behavior) fails its reads
  with StorageNotInitializedError, so the regression test can go red.
"""

import pytest

pytestmark = pytest.mark.offline


def _build_real_rag(working_dir: str, workspace: str):
    """A real LightRAG with the offline default (file-backed) storages."""
    from lightrag import LightRAG
    from lightrag.utils import EmbeddingFunc, Tokenizer
    from tests._graph_lifecycle import _Characters, _embed, _no_llm

    return LightRAG(
        working_dir=working_dir,
        workspace=workspace,
        llm_model_func=_no_llm,
        embedding_func=EmbeddingFunc(embedding_dim=8, func=_embed),
        tokenizer=Tokenizer("characters", _Characters()),
        max_parallel_insert=1,
    )


async def _probe_reads(rag) -> None:
    """Fail unless every storage family answers a probe read."""
    await rag.doc_status.get_all_status_counts()
    await rag.full_docs.get_by_id("__probe__")
    await rag.chunks_vdb.get_by_ids(["__probe__"])
    await rag.chunk_entity_relation_graph.get_all_labels()


class TestLazyWorkspaceBringUp:
    """The #18 bring-up verified against real storages, not mocks."""

    async def test_lazily_built_rag_has_all_storages_ready(self, tmp_path):
        """After get_or_create the cached rag's storages are up and reading."""
        from lightrag.api.workspace_registry import WorkspaceRegistry

        registry = WorkspaceRegistry(
            rag_factory=lambda ws: _build_real_rag(str(tmp_path / "ws"), ws),
            doc_manager_factory=lambda ws: None,
        )

        entry = await registry.get_or_create("lazy_real")

        assert entry.rag._storages_status.name == "INITIALIZED"
        await _probe_reads(entry.rag)
        # the instance got up is the one cached (single-instance invariant)
        assert registry.get("lazy_real").rag is entry.rag

    async def test_built_without_bring_up_fails_storage_reads(self, tmp_path):
        """A rag cached uninitialized (the pre-#18 build path) fails reads.

        This is the regression's red side: without the bring-up in
        get_or_create, the same construction leaves every storage read
        raising StorageNotInitializedError.
        """
        from lightrag.exceptions import StorageNotInitializedError

        rag = _build_real_rag(str(tmp_path / "ws"), "unbrought")
        # the rag exists but its storages were never initialized:
        # _storages_status stays CREATED, exactly like a lazily built entry
        # cached before PR #18.
        assert rag._storages_status.name == "CREATED"

        with pytest.raises(StorageNotInitializedError):
            await _probe_reads(rag)
