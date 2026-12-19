"""Tests for the /query filter parameters (law-case-workbench Task 4)."""

import os
import sys
import tempfile

# Set minimal env + argv before importing query_routes (which triggers config init).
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
from pydantic import ValidationError

from lightrag.api.routers.query_routes import QueryRequest


@pytest.mark.offline
class TestSourceFilter:
    """source_filter: raw/markdown/okf, backward compatible when absent."""

    def test_valid_raw(self):
        req = QueryRequest(query="test query", source_filter="raw")
        assert req.source_filter == "raw"

    def test_valid_markdown(self):
        req = QueryRequest(query="test query", source_filter="markdown")
        assert req.source_filter == "markdown"

    def test_valid_okf(self):
        req = QueryRequest(query="test query", source_filter="okf")
        assert req.source_filter == "okf"

    def test_absent_is_none(self):
        req = QueryRequest(query="test query")
        assert req.source_filter is None

    def test_invalid_rejected(self):
        with pytest.raises(ValidationError):
            QueryRequest(query="test query", source_filter="invalid")


@pytest.mark.offline
class TestChunkType:
    """chunk_type: entity/relation/chunk, invalid → 400."""

    def test_valid_single(self):
        req = QueryRequest(query="test query", chunk_type=["entity"])
        assert req.chunk_type == ["entity"]

    def test_valid_multiple(self):
        req = QueryRequest(query="test query", chunk_type=["entity", "relation"])
        assert req.chunk_type == ["entity", "relation"]

    def test_valid_all(self):
        req = QueryRequest(query="test query", chunk_type=["entity", "relation", "chunk"])
        assert len(req.chunk_type) == 3

    def test_absent_is_none(self):
        req = QueryRequest(query="test query")
        assert req.chunk_type is None

    def test_invalid_rejected(self):
        with pytest.raises(ValidationError):
            QueryRequest(query="test query", chunk_type=["invalid"])


@pytest.mark.offline
class TestToQueryParamsExcludesFilters:
    """to_query_params must exclude source_filter and chunk_type from QueryParam."""

    def test_excludes_source_filter(self):
        req = QueryRequest(query="test query", source_filter="okf")
        param = req.to_query_params(False)
        assert not hasattr(param, "source_filter") or getattr(param, "source_filter", None) is None

    def test_excludes_chunk_type(self):
        req = QueryRequest(query="test query", chunk_type=["entity"])
        param = req.to_query_params(False)
        assert not hasattr(param, "chunk_type") or getattr(param, "chunk_type", None) is None
