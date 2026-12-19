"""Test that create_app mounts the document extension router.

The W5 smoke saw GET /documents/stats answer 404 while the source page's
stat cards stayed '—': document_ext_routes.py defines the extension surface
(stats, preview, download, markdown, versions, okf_summary) but
create_document_ext_routes was never included via app.include_router in
lightrag_server.py. This pins the mount on the real app.

The shared /documents/{doc_id}/download path also exists on the main
document router (mounted earlier), which reaches first — that is the
intended resolution, so this test asserts the ext-only paths disjoint from
it rather than the shared one.
"""

import os
import sys

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient


pytestmark = pytest.mark.offline

# Minimal env so lightrag_server's import-time config parse does not trip
# before pytest fixtures run.
os.environ.setdefault("LLM_BINDING", "openai")
os.environ.setdefault("EMBEDDING_BINDING", "openai")
os.environ.setdefault("RERANK_BINDING", "null")
os.environ.setdefault("AUTH_ACCOUNTS", "")
os.environ.setdefault("UI_TEMPLATES_DIR", "")


def _unrolled_paths(app) -> set[str]:
    """Paths of every router mounted on app, unrolled.

    FastAPI >= 0.139 defers include_router into an _IncludedRouter entry
    that resolves at request time; a flat {route.path for route in
    app.routes} walk misses every mounted sub-router, so unroll through
    each mount's original_router.
    """
    paths: set[str] = set()

    def visit(node):
        if isinstance(node, str) or node is None:
            return
        if type(node).__name__ == "_IncludedRouter":
            visit(getattr(node, "original_router", None))
            return
        nested = getattr(node, "routes", None)
        if nested:
            for child in nested:
                visit(child)
            return
        path = getattr(node, "path", None)
        if path:
            paths.add(path)

    for route in app.routes:
        visit(route)
    return paths

_ENV_VARS_TO_ISOLATE = (
    "LLM_BINDING",
    "EMBEDDING_BINDING",
    "AUTH_ACCOUNTS",
    "TOKEN_SECRET",
    "LIGHTRAG_API_KEY",
    "WHITELIST_PATHS",
    "LIGHTRAG_API_PREFIX",
)


@pytest.fixture(autouse=True)
def _isolate_env(monkeypatch):
    for var in _ENV_VARS_TO_ISOLATE:
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("AUTH_ACCOUNTS", "")
    monkeypatch.setenv("LIGHTRAG_API_KEY", "")
    monkeypatch.setenv("TOKEN_SECRET", "")
    monkeypatch.setenv("LLM_BINDING", "openai")
    monkeypatch.setenv("EMBEDDING_BINDING", "openai")

    import lightrag.api.config as config

    config._global_args = None
    config._initialized = False
    yield
    config._global_args = None
    config._initialized = False


class _FakeLightRAG:
    """Minimal stand-in standing in for the default workspace's rag."""

    def __init__(self, *_args, **_kwargs):
        pass

    def register_role_llm_builder(self, _builder):
        return None

    def get_llm_role_config(self):
        return {}

    async def get_llm_queue_status(self, include_base=True):
        return {}

    async def get_embedding_queue_status(self):
        return {}

    async def get_rerank_queue_status(self):
        return {}


class _FakeOllamaAPI:
    def __init__(self, *_args, **_kwargs):
        self.router = APIRouter()


def _build_app(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from lightrag.api.config import parse_args, initialize_config

    original_argv = sys.argv.copy()
    try:
        sys.argv = ["lightrag-server"]
        args = parse_args()
    finally:
        sys.argv = original_argv
    initialize_config(args, force=True)

    import lightrag.api.lightrag_server as lightrag_server

    monkeypatch.setattr(
        lightrag_server, "__file__", str(tmp_path / "lightrag_server.py")
    )
    monkeypatch.setattr(lightrag_server, "LightRAG", _FakeLightRAG)
    monkeypatch.setattr(
        lightrag_server, "create_document_routes", lambda *_a, **_k: APIRouter()
    )
    monkeypatch.setattr(
        lightrag_server, "create_query_routes", lambda *_a, **_k: APIRouter()
    )
    monkeypatch.setattr(
        lightrag_server, "create_graph_routes", lambda *_a, **_k: APIRouter()
    )
    monkeypatch.setattr(lightrag_server, "OllamaAPI", _FakeOllamaAPI)
    monkeypatch.setattr(
        lightrag_server, "get_namespace_data", AsyncMock(return_value={"busy": False})
    )
    monkeypatch.setattr(lightrag_server, "get_default_workspace", lambda: "default")
    monkeypatch.setattr(
        lightrag_server,
        "cleanup_keyed_lock",
        lambda: {"cleanup_performed": {}, "current_status": {}},
    )

    return lightrag_server.create_app(args)


class TestDocumentExtRouterMount:
    def test_ext_routes_mounted_on_app(self, tmp_path, monkeypatch):
        app = _build_app(tmp_path, monkeypatch)

        paths = _unrolled_paths(app)

        for expected in (
            "/documents/stats",
            "/documents/{doc_id}/okf_summary",
            "/documents/{doc_id}/preview",
            "/documents/{doc_id}/markdown",
            "/documents/{doc_id}/versions",
        ):
            assert expected in paths, expected

    def test_stats_endpoint_reachable(self, tmp_path, monkeypatch):
        """Unmounted, the app answers 404 for this literal path. Mounted,
        get_workspace_entry answers 503 (app.state.registry is None outside
        lifespan) — any non-404 proves the router is on the app."""
        app = _build_app(tmp_path, monkeypatch)
        client = TestClient(app)

        response = client.get("/documents/stats")

        assert response.status_code != 404, (
            "document_ext_routes must be mounted: a 404 here is the "
            "unmounted-router root cause"
        )

    def test_shared_download_path_present(self, tmp_path, monkeypatch):
        """The ext router contributes /documents/{doc_id}/download next to
        the document router's own copy; whichever reaches first on the real
        app owns the path (an earlier mount wins in route order)."""
        app = _build_app(tmp_path, monkeypatch)

        assert "/documents/{doc_id}/download" in _unrolled_paths(app)
