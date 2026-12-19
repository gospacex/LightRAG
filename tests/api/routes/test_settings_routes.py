"""Settings routes resolve the LIGHTRAG-WORKSPACE header per request.

Covers the workspace-isolated settings surface (``GET/PUT /ui/settings``):
per-workspace read/write isolation, fail-closed 400 on an illegal header
name, save-then-re-read consistency, the Vary/Cache-Control cache contract,
and schema refusal mapped to 400.
"""

import sys
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

pytestmark = pytest.mark.offline


@pytest.fixture
def apps(monkeypatch):
    """Isolate auth-derived module state and defer the router import until a
    test runs (module-level import would parse server args against pytest's
    argv during collection)."""
    original_argv = sys.argv.copy()
    monkeypatch.setattr(sys, "argv", ["lightrag-server"])
    monkeypatch.setattr("lightrag.api.utils_api.auth_configured", False)
    monkeypatch.delenv("LIGHTRAG_API_KEY", raising=False)
    try:
        from lightrag.api.routers.settings_routes import create_settings_routes

        yield create_settings_routes
    finally:
        monkeypatch.setattr(sys, "argv", original_argv)


@pytest.fixture
def rag(tmp_path):
    """A default workspace rag: settings only need its working_dir."""
    return SimpleNamespace(working_dir=str(tmp_path), workspace="default")


def _build_app(create_settings_routes, rag):
    app = FastAPI()
    app.include_router(create_settings_routes(rag, None))
    return app


async def _call(app, method, path, workspace=None, json_body=None):
    headers = {"LIGHTRAG-WORKSPACE": workspace} if workspace else {}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://lightrag.test"
    ) as client:
        return await client.request(method, path, headers=headers, json=json_body)


async def test_read_returns_defaults_without_header(apps, rag):
    """No header means the default workspace: fresh document, defaults filled in."""
    response = await _call(_build_app(apps, rag), "GET", "/ui/settings")
    assert response.status_code == 200
    assert response.json()["llm"]["temperature"] == 0.7
    assert response.json()["members"] == []
    assert response.headers["Vary"] == "LIGHTRAG-WORKSPACE"
    assert response.headers["Cache-Control"] == "no-store"


async def test_save_then_reread_is_consistent(apps, rag):
    """The save button's batch write, re-read, is the stored document."""
    app = _build_app(apps, rag)
    body = {
        "embedding": {"provider": "OpenAI", "dimensions": 3072},
        "members": [{"name": "张律师", "email": "zhang@lawfirm.com", "role": "lead"}],
        "permissions": {"lead": {"settings": True}},
    }
    saved = await _call(app, "PUT", "/ui/settings", json_body=body)
    assert saved.status_code == 200
    assert saved.json()["embedding"]["provider"] == "OpenAI"
    assert saved.json()["advanced"]["top_k"] == 60, "untouched groups keep defaults"

    reread = await _call(app, "GET", "/ui/settings")
    assert reread.status_code == 200
    assert reread.json() == saved.json()


async def test_two_workspaces_are_isolated(apps, rag):
    """Two workspaces write the same key; neither sees the other's value."""
    app = _build_app(apps, rag)
    alpha = await _call(app, "PUT", "/ui/settings", workspace="alpha",
                        json_body={"llm": {"model": "gpt-4o"}})
    assert alpha.status_code == 200
    beta = await _call(app, "PUT", "/ui/settings", workspace="beta",
                       json_body={"llm": {"model": "claude-3-5-sonnet"}})
    assert beta.status_code == 200

    alpha_read = await _call(app, "GET", "/ui/settings", workspace="alpha")
    beta_read = await _call(app, "GET", "/ui/settings", workspace="beta")
    assert alpha_read.json()["llm"]["model"] == "gpt-4o"
    assert beta_read.json()["llm"]["model"] == "claude-3-5-sonnet"

    # a write under one workspace leaves the other's document untouched
    await _call(app, "PUT", "/ui/settings", workspace="alpha",
                json_body={"llm": {"model": "gpt-4o-mini"}})
    beta_read = await _call(app, "GET", "/ui/settings", workspace="beta")
    assert beta_read.json()["llm"]["model"] == "claude-3-5-sonnet"


async def test_unknown_workspace_header_is_fail_closed_400(apps, rag):
    """An illegal workspace header is refused 400, never silently rewritten."""
    app = _build_app(apps, rag)
    response = await _call(app, "GET", "/ui/settings", workspace="../escape")
    assert response.status_code == 400
    assert "Invalid workspace name" in response.json()["detail"]


async def test_single_key_write(apps, rag):
    """PUT /ui/settings/{group}/{key} writes one field and returns the document."""
    app = _build_app(apps, rag)
    response = await _call(
        app, "PUT", "/ui/settings/llm/temperature", json_body={"value": 0.3}
    )
    assert response.status_code == 200
    assert response.json()["llm"]["temperature"] == 0.3
    assert response.json()["llm"]["model"] == ""


async def test_unknown_group_and_key_are_400(apps, rag):
    """Writes outside the schema are refused 400 before anything is stored."""
    app = _build_app(apps, rag)
    unknown_group = await _call(
        app, "PUT", "/ui/settings", json_body={"nope": {"x": 1}}
    )
    assert unknown_group.status_code == 400
    assert "Unknown settings group" in unknown_group.json()["detail"]

    unknown_key = await _call(
        app, "PUT", "/ui/settings", json_body={"llm": {"nope": 1}}
    )
    assert unknown_key.status_code == 400
    assert "Unknown settings key" in unknown_key.json()["detail"]

    write_after_refusal = await _call(app, "GET", "/ui/settings")
    assert write_after_refusal.json()["llm"] == {
        "provider": "",
        "model": "",
        "api_key": "",
        "api_base": "",
        "temperature": 0.7,
        "max_tokens": 4096,
    }, "a refused write must not store anything"


async def test_write_goes_to_the_header_workspace(apps, rag):
    """The write lands under the header's workspace directory, not the default."""
    import lightrag.api.settings_store as store

    app = _build_app(apps, rag)
    response = await _call(
        app, "PUT", "/ui/settings/advanced/top_k", workspace="alpha",
        json_body={"value": 42},
    )
    assert response.status_code == 200
    assert response.json()["advanced"]["top_k"] == 42
    stored = store.load_settings(rag.working_dir, "alpha")
    assert stored["advanced"]["top_k"] == 42
    default = store.load_settings(rag.working_dir, "default")
    assert default["advanced"]["top_k"] == 60
