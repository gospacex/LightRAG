"""Tests for the /config route family and env_writer (law-case-workbench Task 7).

Covers: atomic .env write preserving comments/format, save failure leaving
the original file intact with a structured error, the restart-hint field,
env.example-driven field display, and structured connectivity-probe results
including the offline failure path.
"""

from __future__ import annotations

import asyncio
import sys
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Importing config_routes pulls utils_api, whose AuthHandler parses sys.argv at
# import time; pytest's argv must not leak into the server argparse.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
from lightrag.api import config_routes  # noqa: E402
from lightrag.api.config_routes import create_config_routes  # noqa: E402
from lightrag.api.env_writer import (  # noqa: E402
    EnvWriteError,
    atomic_write_env,
)

sys.argv = _original_argv

pytestmark = pytest.mark.offline


# ── Fixtures ───────────────────────────────────────────────────────────


EXAMPLE_ENV = """\
# Example file
# comments survive a save

EMBEDDING_BINDING=openai
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIM=1536

LLM_BINDING=openai
LLM_MODEL=gpt-4o-mini
MAX_ASYNC_LLM=4

TOP_K=60
CHUNK_TOP_K=20
"""

LIVE_ENV = """\
# Live configuration
EMBEDDING_BINDING=openai
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIM=1536

LLM_BINDING=openai
LLM_MODEL=gpt-4o
MAX_ASYNC_LLM=8

TOP_K=60
LLM_TIMEOUT=120
"""


class StubEmbedding:
    """Async embedding callable reporting model metadata."""

    model_name = "stub-embedding"
    embedding_dim = 1536

    async def __call__(self, texts):
        return [[0.1, 0.2, 0.3] for _ in texts]


class StubRag:
    """Stub LightRAG with injectable probe outcomes."""

    def __init__(self, llm_error: Exception | None = None, embedding_error: bool = False):
        self.llm_error = llm_error
        self.embedding_func = StubEmbedding()
        if embedding_error:

            async def _down(texts):
                raise ConnectionError("embedding down")

            self.embedding_func = _down

    async def aquery_llm(self, query, param=None, **kwargs):
        if self.llm_error is not None:
            raise self.llm_error
        return {"response": "OK", "mode": "bypass"}


@pytest.fixture
def env_dir(tmp_path, monkeypatch):
    """Isolated .env + env.example with the routes pointed at them."""
    live = tmp_path / ".env"
    live.write_text(LIVE_ENV, encoding="utf-8")
    example = tmp_path / "env.example"
    example.write_text(EXAMPLE_ENV, encoding="utf-8")
    monkeypatch.setattr(config_routes, "_find_env_file", lambda: live)
    monkeypatch.setattr(config_routes, "_find_example_file", lambda: example)
    return tmp_path


@pytest.fixture
def client(env_dir):
    app = FastAPI()
    app.include_router(create_config_routes(StubRag(), api_key=None))
    return TestClient(app)


# ── Atomic .env write ──────────────────────────────────────────────────


def test_atomic_write_preserves_comments_and_format(tmp_path):
    env_file = tmp_path / ".env"
    original = LIVE_ENV
    env_file.write_text(original, encoding="utf-8")

    atomic_write_env(env_file, {"LLM_MODEL": "gpt-4o-mini", "NEW_KEY": "v"})

    content = env_file.read_text(encoding="utf-8")
    # Comments and blank lines survive untouched, in their original positions.
    lines = content.splitlines()
    assert lines[0] == "# Live configuration"
    assert lines[4] == ""  # blank line between groups preserved
    assert lines[8] == ""
    # Updated value, untouched values, appended key.
    assert "LLM_MODEL=gpt-4o-mini" in content
    assert "MAX_ASYNC_LLM=8" in content
    assert "TOP_K=60" in content
    assert "NEW_KEY=v" in content.splitlines()[-1]
    # No leftover temp files, file ends with a newline.
    assert not list(tmp_path.glob(".env_*.tmp"))
    assert content.endswith("\n")


def test_atomic_write_failure_preserves_original(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    original = LIVE_ENV
    env_file.write_text(original, encoding="utf-8")

    def _fail_replace(src, dst):
        raise OSError("simulated disk error")

    monkeypatch.setattr("os.replace", _fail_replace)
    with pytest.raises(EnvWriteError):
        atomic_write_env(env_file, {"LLM_MODEL": "hacked"})

    assert env_file.read_text(encoding="utf-8") == original
    assert not list(tmp_path.glob(".env_*.tmp"))


def test_atomic_write_missing_file_raises(tmp_path):
    with pytest.raises(EnvWriteError, match="not found"):
        atomic_write_env(tmp_path / "missing.env", {"KEY": "val"})


# ── POST /config/save ─────────────────────────────────────────────────


def test_save_rewrites_env_and_returns_restart_hint(client, env_dir):
    response = client.post(
        "/config/save", json={"config": {"LLM_MODEL": "gpt-4o", "LLM_TIMEOUT": "90"}}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["restart_required"] is True
    assert "restart" in body["message"].lower()
    assert sorted(body["updated_keys"]) == ["LLM_MODEL", "LLM_TIMEOUT"]

    live = (env_dir / ".env").read_text(encoding="utf-8")
    assert "LLM_MODEL=gpt-4o" in live
    assert "LLM_TIMEOUT=90" in live  # appended (absent from the original)
    assert "# Live configuration" in live  # comments preserved


def test_save_failure_preserves_original_and_structured_error(client, env_dir, monkeypatch):
    original = (env_dir / ".env").read_text(encoding="utf-8")

    def _fail(env_path, updates):
        raise EnvWriteError("disk full")

    monkeypatch.setattr(config_routes, "atomic_write_env", _fail)
    response = client.post("/config/save", json={"config": {"LLM_MODEL": "x"}})

    assert response.status_code == 500
    detail = response.json()["detail"]
    assert detail["success"] is False
    assert "preserved" in detail["message"]

    assert (env_dir / ".env").read_text(encoding="utf-8") == original


def test_save_empty_config_is_noop_with_restart_hint(client):
    response = client.post("/config/save", json={"config": {}})
    assert response.status_code == 200
    assert response.json()["restart_required"] is True


def test_save_rejects_blank_keys(client, env_dir):
    """A blank key would write a corrupt `=value` line; rejected before write (422)."""
    response = client.post("/config/save", json={"config": {"": "x", "   ": "y"}})
    assert response.status_code == 422
    assert (env_dir / ".env").read_text(encoding="utf-8") == LIVE_ENV


# ── GET /config display ───────────────────────────────────────────────


def test_display_fields_align_with_env_example_keys(client):
    response = client.get("/config")
    assert response.status_code == 200
    groups = response.json()["groups"]
    assert [g["group"] for g in groups] == ["embedding", "llm", "advanced"]

    shown: dict[str, str] = {}
    for group in groups:
        for field in group["fields"]:
            shown[field["key"]] = field["value"]

    # Every env.example key appears, nothing else does.
    expected = [
        line.split("=", 1)[0].strip()
        for line in EXAMPLE_ENV.splitlines()
        if line.strip() and not line.strip().startswith("#") and "=" in line
    ]
    assert sorted(shown) == sorted(expected)
    # Values come from .env (not the example defaults).
    assert shown["LLM_MODEL"] == "gpt-4o"
    assert shown["EMBEDDING_MODEL"] == "text-embedding-3-small"
    # Defaults come from env.example.
    fields = {(g["group"], f["key"]): f for g in groups for f in g["fields"]}
    assert fields[("llm", "LLM_MODEL")]["default"] == "gpt-4o-mini"
    assert fields[("llm", "MAX_ASYNC_LLM")]["default"] == "4"


def test_display_group_membership_follows_prefixes(client):
    groups = {g["group"]: {f["key"] for f in g["fields"]} for g in client.get("/config").json()["groups"]}
    assert "EMBEDDING_DIM" in groups["embedding"]
    assert "MAX_ASYNC_LLM" in groups["llm"]
    assert "TOP_K" in groups["advanced"]


# ── POST /config/test ─────────────────────────────────────────────────


def test_connection_test_reports_success(client):
    response = client.post("/config/test")
    assert response.status_code == 200
    body = response.json()
    assert body["llm"]["connected"] is True
    assert body["llm"]["latency_ms"] >= 0
    assert isinstance(body["llm"]["model"], str)
    assert body["embedding"]["connected"] is True
    assert body["embedding"]["dimensions"] == 1536


def test_connection_test_failure_is_structured_offline():
    """A probe failure must return structured results, never a crash."""
    rag = StubRag(llm_error=RuntimeError("LLM unreachable"), embedding_error=True)
    app = FastAPI()
    app.include_router(create_config_routes(rag, api_key=None))
    client = TestClient(app)

    response = client.post("/config/test")
    assert response.status_code == 200
    body = response.json()
    assert body["llm"] == {
        "connected": False,
        "latency_ms": 0,
        "model": "",
        "error": "LLM unreachable",
    }
    assert body["embedding"]["connected"] is False
    assert "embedding down" in body["embedding"]["error"]
    assert body["embedding"]["dimensions"] == 0


# ── POST /config/reset ────────────────────────────────────────────────


class _StubRagSlowLLM(StubRag):
    """Stub whose LLM probe never answers — a stalled provider."""

    async def aquery_llm(self, query, param=None, **kwargs):
        await asyncio.sleep(120)  # far beyond any client timeout
        return {"response": "OK", "mode": "bypass"}


def test_connection_test_probes_are_bounded_by_a_timeout(monkeypatch):
    """A stalled provider must not hold the endpoint: the probe answers with
    a failure instead of waiting for the provider client's own timeout."""
    monkeypatch.setattr(config_routes, "PROBE_TIMEOUT_SECONDS", 1.0)
    rag = _StubRagSlowLLM()  # sleeps 120s; cancelled by the 1s bound
    app = FastAPI()
    app.include_router(create_config_routes(rag, api_key=None))
    client = TestClient(app)

    start = time.perf_counter()
    response = client.post("/config/test")
    elapsed = time.perf_counter() - start

    assert response.status_code == 200
    assert elapsed < 1.0 * 2  # answered inside the patched bound
    assert response.json()["llm"]["connected"] is False
    assert response.json()["llm"]["error"]


# ── POST /config/reset ────────────────────────────────────────────────


def test_reset_restores_env_defaults_atomically(client, env_dir):
    response = client.post("/config/reset")
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["restart_required"] is True
    assert "LLM_MODEL" in body["updated_keys"]

    live = (env_dir / ".env").read_text(encoding="utf-8")
    assert "LLM_MODEL=gpt-4o-mini" in live  # default restored
    assert "# Live configuration" in live  # original layout preserved
    assert "LLM_TIMEOUT=120" in live  # save-path semantics: untouched keys kept


def test_reset_failure_preserves_original(env_dir, monkeypatch):
    original = (env_dir / ".env").read_text(encoding="utf-8")
    from lightrag.api import env_writer

    def _fail(env_path, updates):
        raise EnvWriteError("disk full")

    monkeypatch.setattr(env_writer, "atomic_write_env", _fail)
    app = FastAPI()
    app.include_router(create_config_routes(StubRag(), api_key=None))
    client = TestClient(app)

    response = client.post("/config/reset")
    assert response.status_code == 500
    assert (env_dir / ".env").read_text(encoding="utf-8") == original


# ── Integrations group and the Devnors probe ─────────────────────────


INTEGRATION_KEYS = ["DEVNORS_API_KEY", "DEVNORS_DATA_BASE_URL", "ANYSEARCH_API_KEY"]


class _StubDevnorsResponse:
    def __init__(self, status_code: int):
        self.status_code = status_code


class _StubDevnorsClient:
    """Replaces httpx.AsyncClient with one answering a fixed status code."""

    status_code = 422
    requests: list[dict] = []

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, headers=None, json=None):
        _StubDevnorsClient.requests.append({"url": url, "headers": headers, "json": json})
        return _StubDevnorsResponse(_StubDevnorsClient.status_code)


@pytest.fixture
def devnors_env(env_dir, monkeypatch):
    """An env.example declaring the integration keys and a saved Devnors key."""
    example = env_dir / "env.example"
    example.write_text(
        EXAMPLE_ENV + "\nDEVNORS_API_KEY=\nDEVNORS_DATA_BASE_URL=https://data.devnors.com\nANYSEARCH_API_KEY=\n",
        encoding="utf-8",
    )
    live = env_dir / ".env"
    live.write_text(LIVE_ENV + "\nDEVNORS_API_KEY=devnors_sk_live_test\n", encoding="utf-8")
    # Never let a developer's real environment reach the network from a test.
    monkeypatch.delenv("DEVNORS_API_KEY", raising=False)
    monkeypatch.delenv("DEVNORS_DATA_BASE_URL", raising=False)
    _StubDevnorsClient.requests = []
    return env_dir


def test_integration_keys_form_their_own_group(client, devnors_env):
    response = client.get("/config")
    assert response.status_code == 200
    groups = {group["group"]: [field["key"] for field in group["fields"]] for group in response.json()["groups"]}

    assert groups["integrations"] == INTEGRATION_KEYS
    # Neither the LLM nor the advanced group leaks an integration key.
    assert not set(INTEGRATION_KEYS) & set(groups["llm"])
    assert not set(INTEGRATION_KEYS) & set(groups["advanced"])
    # The saved key is what the display reports for its field.
    fields = {field["key"]: field["value"] for field in client.get("/config").json()["groups"][2]["fields"]}
    assert fields["DEVNORS_API_KEY"] == "devnors_sk_live_test"


def test_devnors_probe_is_omitted_while_unconfigured(client, env_dir, monkeypatch):
    monkeypatch.delenv("DEVNORS_API_KEY", raising=False)

    assert asyncio.run(config_routes._probe_devnors()) is None
    response = client.post("/config/test")
    assert response.status_code == 200
    assert "devnors" not in response.json()


def test_devnors_probe_reports_a_saved_key_without_restart(client, devnors_env, monkeypatch):
    """422 to the empty body means the credential was accepted first."""
    monkeypatch.setattr("httpx.AsyncClient", _StubDevnorsClient)
    _StubDevnorsClient.status_code = 422

    response = client.post("/config/test")

    probe = response.json()["devnors"]
    assert probe["connected"] is True
    assert probe["error"] == ""
    # The probe sends no query: it must never spend the user's units.
    request = _StubDevnorsClient.requests[0]
    assert request["json"] == {}
    assert request["url"] == "https://data.devnors.com/v1/data/query"
    assert request["headers"]["Authorization"] == "Bearer devnors_sk_live_test"


@pytest.mark.parametrize("status_code", [401, 403])
def test_devnors_probe_reports_a_rejected_key(client, devnors_env, monkeypatch, status_code):
    monkeypatch.setattr("httpx.AsyncClient", _StubDevnorsClient)
    _StubDevnorsClient.status_code = status_code

    probe = client.post("/config/test").json()["devnors"]

    assert probe["connected"] is False
    assert f"HTTP {status_code}" in probe["error"]


def test_devnors_probe_reads_the_key_saved_through_config_save(client, env_dir, monkeypatch):
    """A key saved via /config/save is probed at once: no restart needed."""
    example = env_dir / "env.example"
    example.write_text(EXAMPLE_ENV + "\nDEVNORS_API_KEY=\n", encoding="utf-8")
    monkeypatch.delenv("DEVNORS_API_KEY", raising=False)
    assert client.post("/config/test").json().get("devnors") is None

    assert client.post("/config/save", json={"config": {"DEVNORS_API_KEY": "devnors_sk_live_saved"}}).status_code == 200

    monkeypatch.setattr("httpx.AsyncClient", _StubDevnorsClient)
    _StubDevnorsClient.status_code = 422
    assert client.post("/config/test").json()["devnors"]["connected"] is True
    assert _StubDevnorsClient.requests[-1]["headers"]["Authorization"] == "Bearer devnors_sk_live_saved"
