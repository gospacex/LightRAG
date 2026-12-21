"""Offline tests for /analysis/similar-cases dual-source fan-out.

The route is exercised through fastapi's TestClient (the repo's async-test
convention), so no real httpx client ever enters the picture; httpx is
stubbed on the module namespace exactly like the Devnors probe tests do.
"""
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytestmark = pytest.mark.offline


class _StubResponse:
    def __init__(self, status_code: int, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class _StubHttpClient:
    """Stands in for httpx.AsyncClient for both sources."""
    status_code = 200
    payload: dict = {}
    text: str = ""
    error: Exception | None = None
    requests: list = []

    def __init__(self, timeout):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, headers=None, json=None):
        _StubHttpClient.requests.append({"url": url, "headers": headers, "json": json})
        if _StubHttpClient.error is not None and "devnors" in url:
            raise _StubHttpClient.error
        if "devnors" in url:
            return _StubResponse(_StubHttpClient.status_code, _StubHttpClient.payload)
        return _StubResponse(_StubHttpClient.status_code, {
            "result": {"content": [{"type": "text", "text": _StubHttpClient.text}]}
        })


_ENV = {
    "DEVNORS_API_KEY": "devnors_sk_test",
    "DEVNORS_DATA_BASE_URL": "https://data.test.devnors.com",
    "ANYSEARCH_API_KEY": "anysearch_sk_test",
}


@pytest.fixture
def client(monkeypatch):
    # Importing similar_cases_routes pulls config_routes, whose AuthHandler
    # parses sys.argv at import time; pytest's argv must not leak into
    # the server argparse (see tests/api/config/test_config_routes.py).
    _original_argv = sys.argv[:]
    sys.argv = [sys.argv[0]]
    from lightrag.api import similar_cases_routes as mod

    sys.argv = _original_argv
    app = FastAPI()
    app.include_router(mod.create_similar_cases_routes(api_key=None))
    monkeypatch.setattr(mod.httpx, "AsyncClient", _StubHttpClient)
    monkeypatch.setattr(mod, "_saved_env_value", lambda key: _ENV.get(key, ""))
    return TestClient(app)


@pytest.fixture(autouse=True)
def _reset_stubs():
    _StubHttpClient.status_code = 200
    _StubHttpClient.payload = {}
    _StubHttpClient.text = ""
    _StubHttpClient.error = None
    _StubHttpClient.requests = []
    # test_unconfigured_devnors_makes_no_network_call empties the key and must
    # not leak into the tests that run after it.
    _ENV["DEVNORS_API_KEY"] = "devnors_sk_test"
    # The discovery cache is module state; a test that populated it (or
    # degraded it to ("", {})) must not answer the next test's discovery.
    mod = sys.modules.get("lightrag.api.similar_cases_routes")
    if mod is not None:
        mod._CACHED_LEGAL_SUBDOMAIN = None


def _devnors_envelope(cases):
    return {"data": {"cases": [
        {"case_number": "(2023)京01民终123号", "court": "北京市第一中级人民法院",
         "date": "2023-06-15", "title": "合同纠纷案", "snippet": "违约责任…", "url": "https://example.com/1"}
        for c in cases
    ]}}


def _anysearch_text(results):
    import json
    return json.dumps({"results": results})


def _post(client, **overrides):
    body = {"query": "买卖合同 违约责任"}
    body.update(overrides)
    return client.post("/analysis/similar-cases", json=body, headers={"LIGHTRAG-WORKSPACE": "case-a"})


def test_dual_source_query_normalizes_both_segments(client):
    _StubHttpClient.payload = _devnors_envelope([{"case_number": "(2023)京01民终123号"}])
    _StubHttpClient.text = _anysearch_text([
        {"title": "最高法发布买卖合同司法解释", "url": "https://news.example.com/1",
         "published_at": "2026-12-01", "snippet": "新解释出台", "source": "人民法院报"},
    ])
    response = _post(client)
    assert response.status_code == 200
    body = response.json()
    assert body["cases"][0]["title"] == "合同纠纷案"
    assert body["cases"][0]["court"] == "北京市第一中级人民法院"
    assert body["cases"][0]["date"] == "2023-06-15"
    assert body["cases"][0]["url"].endswith("1")
    assert body["updates"][0]["title"] == "最高法发布买卖合同司法解释"
    assert body["updates"][0]["published"] == "2026-12-01"
    assert body["updates"][0]["source"] == "人民法院报"
    assert body["meta"]["devnors"]["status"] == "ok"
    assert body["meta"]["anysearch"]["status"] == "ok"
    assert "elapsed_ms" in body


def test_devnors_timeout_does_not_block_anysearch(client):
    _StubHttpClient.error = TimeoutError("timed out")
    _StubHttpClient.text = _anysearch_text([{"title": "动态", "url": "u"}])
    response = _post(client)
    assert response.status_code == 200
    body = response.json()
    assert body["cases"] == []
    assert body["meta"]["devnors"]["status"] == "error"
    assert "timed out" in body["meta"]["devnors"]["error"]
    assert body["meta"]["anysearch"]["status"] == "ok"
    assert len(body["updates"]) == 1


def test_devnors_401_reports_rejected_credential(client):
    _StubHttpClient.status_code = 401
    response = _post(client)
    assert response.status_code == 200
    meta = response.json()["meta"]["devnors"]
    assert meta["status"] == "error"
    assert "rejected" in meta["error"]


def test_unconfigured_devnors_makes_no_network_call(client):
    _ENV["DEVNORS_API_KEY"] = ""
    _StubHttpClient.text = _anysearch_text([{"title": "x", "url": "u"}])
    response = _post(client)
    assert response.status_code == 200
    assert response.json()["meta"]["devnors"]["status"] == "unconfigured"
    assert all("devnors" not in r["url"] for r in _StubHttpClient.requests)
    assert response.json()["updates"] != []


def test_empty_query_without_auto_derivation_is_422(client):
    response = client.post(
        "/analysis/similar-cases", json={"query": "   "}, headers={"LIGHTRAG-WORKSPACE": "case-a"}
    )
    assert response.status_code == 422
    assert _StubHttpClient.requests == []


def test_sources_parameter_queries_single_source(client):
    response = _post(client, sources=["devnors"])
    assert response.status_code == 200
    assert response.json()["updates"] == []
    assert response.json()["meta"]["anysearch"]["status"] == "skipped"
    assert len(_StubHttpClient.requests) == 1
    assert "devnors" in _StubHttpClient.requests[0]["url"]


def test_legal_subdomain_required_params_survive_discovery(client):
    """The discovery record's domain-specific parameters must reach the
    search call — routing it through the update normalizer would drop
    every field that normalizer does not know."""
    import json

    _StubHttpClient.text = json.dumps(
        {
            "sub_domains": [
                {
                    "sub_domain": "legal.china_court",
                    "filters": {"court_level": "supreme"},
                    "date_range": {"gte": "2024-01-01"},
                }
            ]
        }
    )
    response = _post(client, sources=["anysearch"])
    assert response.status_code == 200
    anysearch_calls = [r for r in _StubHttpClient.requests if "anysearch" in r["url"]]
    assert len(anysearch_calls) == 2  # discovery, then search
    arguments = anysearch_calls[1]["json"]["params"]["arguments"]
    assert arguments["sub_domain"] == "legal.china_court"
    assert arguments["filters"] == {"court_level": "supreme"}
    assert arguments["date_range"] == {"gte": "2024-01-01"}
    assert arguments["domain"] == "legal"
