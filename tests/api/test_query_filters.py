"""POST /query's source_filter and chunk_type stage/type filters.

``source_filter`` turns one document-processing stage into the document ids
the retrieval may use (raw = still PENDING, markdown = converted with no
graph attribution, okf = graph attribution recorded); ``chunk_type`` filters
``/query/data``'s typed arrays. Both are optional and layered on the existing
doc_ids chain; an unknown value is refused with 400 before any retrieval.
"""

import copy
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI

from lightrag.base import DocStatus

pytestmark = pytest.mark.offline

PROCESSED_OKF = {"metadata": {"kg_write_state": "graph_mutation_started"}}
PROCESSED_MARKDOWN = {"metadata": {"kg_write_state": "pre_graph"}}
# PROCESSED document predating the marker: its stage is UNKNOWN, so neither
# the markdown nor the okf stage may select it.
PROCESSED_UNKNOWN = {}

DEFAULT_RAG = {
    DocStatus.PROCESSED: {
        "doc-okf": PROCESSED_OKF,
        "doc-markdown": PROCESSED_MARKDOWN,
        "doc-unknown": PROCESSED_UNKNOWN,
    }
}

DATA_RESPONSE = {
    "status": "success",
    "message": "",
    "data": {
        "entities": [{"entity_name": "e1"}],
        "relationships": [{"src_id": "e1", "tgt_id": "e2"}],
        "chunks": [{"content": "c1"}],
    },
    "metadata": {},
}

TEXT_RESPONSE = {"llm_response": {"content": "answer"}, "data": {"references": [], "chunks": []}}


@pytest.fixture
def make_app(monkeypatch):
    """Build a fresh app per call; query_routes is import-gated on argv/auth."""
    monkeypatch.setattr(sys, "argv", ["lightrag-server"])
    monkeypatch.setattr("lightrag.api.utils_api.auth_configured", False)
    from lightrag.api.routers.query_routes import create_query_routes

    def factory(doc_status, *, aquery_llm=None, aquery_data=None):
        # Keyed by the single DocStatus the handler asks for (PENDING for raw,
        # PROCESSED for markdown/okf); keying on tuple(statuses) would miss it.
        get_statuses = AsyncMock(side_effect=lambda statuses, strict=False: doc_status.get(statuses[0], {}))

        def fresh_data_response(*args, **kwargs):
            # A new dict per call: the filter pops arrays in place, so a shared
            # return_value would leak one test's filtering into the next.
            return copy.deepcopy(DATA_RESPONSE)

        rag = SimpleNamespace(
            aquery_llm=aquery_llm or AsyncMock(return_value=TEXT_RESPONSE),
            aquery_data=(
                aquery_data or AsyncMock(side_effect=fresh_data_response)
            ),
            doc_status=SimpleNamespace(get_docs_by_statuses=get_statuses),
        )
        app = FastAPI()
        app.include_router(create_query_routes(rag))
        return app, rag

    return factory


async def _post_json(app, path, payload):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://lightrag.test"
    ) as client:
        return await client.post(path, json=payload)


async def test_source_filter_okf_selects_graph_attributed_docs(make_app):
    """okf narrows retrieval to documents whose graph attribution is recorded."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", {"query": "Which doc?", "source_filter": "okf"})

    assert response.status_code == 200
    param = rag.aquery_llm.await_args.kwargs["param"]
    assert param.doc_ids == ["doc-okf"]


async def test_source_filter_markdown_selects_converted_without_graph(make_app):
    """markdown selects documents converted but carrying no graph attribution."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", {"query": "Which doc?", "source_filter": "markdown"})

    assert response.status_code == 200
    assert rag.aquery_llm.await_args.kwargs["param"].doc_ids == ["doc-markdown"]


async def test_source_filter_raw_selects_pending_documents(make_app):
    """raw selects documents still unconverted, bypassing the graph marker entirely."""
    app, rag = make_app({**DEFAULT_RAG, DocStatus.PENDING: {"doc-r1": {}, "doc-r2": {}}})
    response = await _post_json(app, "/query", {"query": "Which doc?", "source_filter": "raw"})

    assert response.status_code == 200
    assert rag.aquery_llm.await_args.kwargs["param"].doc_ids == ["doc-r1", "doc-r2"]


async def test_source_filter_intersects_doc_ids(make_app):
    """A doc_ids set intersects with the stage, so both filters still bind."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(
        app,
        "/query",
        {"query": "Which doc?", "source_filter": "okf", "doc_ids": ["doc-markdown", "doc-okf"]},
    )

    assert response.status_code == 200
    assert rag.aquery_llm.await_args.kwargs["param"].doc_ids == ["doc-okf"]


async def test_source_filter_without_match_is_400(make_app):
    """A stage matching no document is a client mistake, refused before retrieval."""
    # No pre_graph document exists, so the markdown stage selects nothing.
    app, rag = make_app({DocStatus.PROCESSED: {"doc-okf": PROCESSED_OKF}})
    response = await _post_json(app, "/query", {"query": "Which doc?", "source_filter": "markdown"})

    assert response.status_code == 400
    assert "matched no documents" in response.json()["detail"]
    rag.aquery_llm.assert_not_awaited()


async def test_missing_filters_keep_existing_behavior(make_app):
    """Omitting both filters queries everything, the backward-compatible baseline."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", {"query": "Which doc?"})

    assert response.status_code == 200
    rag.aquery_llm.assert_awaited_once()
    assert rag.aquery_llm.await_args.kwargs["param"].doc_ids is None


async def test_invalid_source_filter_is_400(make_app):
    """An unknown source_filter is refused with a clear message, never reaching retrieval."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", {"query": "Which doc?", "source_filter": "converted"})

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert "source_filter" in detail and "raw" in detail and "okf" in detail
    rag.aquery_llm.assert_not_awaited()


async def test_source_filter_rejects_bypass(make_app):
    """bypass never touches doc_status, so a stage filter has nothing to select."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", {"query": "bend it", "mode": "bypass", "source_filter": "okf"})

    assert response.status_code == 400
    assert "bypass" in response.json()["detail"]
    rag.aquery_llm.assert_not_awaited()


@pytest.mark.parametrize(
    "invalid",
    ["bogus", ["entity", "graph"]],
    ids=["single-invalid", "mixed-valid-invalid"],
)
async def test_invalid_chunk_type_is_400(make_app, invalid):
    """An invalid chunk_type value is refused before retrieval, naming the bad values."""
    payload = {"query": "Which doc?"}
    if isinstance(invalid, list):
        payload["chunk_type"] = invalid
    else:
        payload["chunk_type"] = [invalid]

    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(app, "/query", payload)

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert "chunk_type" in detail
    if isinstance(invalid, list):
        assert "graph" in detail  # the invalid member is named
    rag.aquery_llm.assert_not_awaited()


@pytest.mark.parametrize(
    "chunk_type",
    [["entity", "relation"], ["chunk"], ["entity", "relation", "chunk"]],
    ids=["entity-relation", "chunk", "all"],
)
async def test_chunk_type_filters_data_arrays(make_app, chunk_type):
    """/query/data keeps only the typed arrays the filter selected."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(
        app, "/query/data", {"query": "Which elements?", "chunk_type": chunk_type}
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert ("entities" in data) == ("entity" in chunk_type)
    assert ("relationships" in data) == ("relation" in chunk_type)
    assert ("chunks" in data) == ("chunk" in chunk_type)
    rag.aquery_data.assert_awaited_once()


async def test_chunk_type_is_inert_but_validated_on_text_query(make_app):
    """/query answers in text, so a valid chunk_type validates and changes nothing else."""
    app, rag = make_app(DEFAULT_RAG)
    response = await _post_json(
        app, "/query/stream", {"query": "Which doc?", "stream": True, "chunk_type": ["entity"]}
    )

    assert response.status_code == 200
    rag.aquery_llm.assert_awaited_once()
    param = rag.aquery_llm.await_args.kwargs["param"]
    assert param.doc_ids is None
