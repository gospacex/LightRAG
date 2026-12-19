"""Workspace resolution for the ontology routes.

``create_ontology_routes`` resolves the LightRAG instance per request from the
``LIGHTRAG-WORKSPACE`` header through the workspace registry (the same
resolution the query / graph / document routers perform): no header or a blank
one means the default workspace, an unknown-but-legal workspace is lazily
auto-created and cached, an illegal name is fail-closed (400, never silently
rewritten), and a factory call without a registry on ``app.state`` keeps the
previous behavior of serving the injected rag for every request.

Before this fix the router was closure-bound to the default workspace's rag, so
``/ontology/*`` never saw a case's graph and the ontology extraction step failed
on every non-default workspace.
"""

import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Importing routers loads ``lightrag.api.config`` which parses ``sys.argv`` via
# argparse. Stash argv so pytest's CLI flags don't trip the parser.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_ontology_routes = __import__(
    "lightrag.api.ontology_routes", fromlist=["create_ontology_routes"]
)
sys.argv = _original_argv

create_ontology_routes = _ontology_routes.create_ontology_routes
_reset_stores_for_tests = _ontology_routes._reset_stores_for_tests

pytestmark = pytest.mark.offline

_API_KEY = "fixture-key"
_HEADERS = {"X-API-Key": _API_KEY}


def _make_mock_rag(workspace: str, labels: list[str], nodes: dict) -> SimpleNamespace:
    """A rag whose graph answers one workspace's entity class labels.

    Carries the bring-up hooks the workspace registry runs before caching a
    lazily built entry (initialize_storages / check_and_migrate_data).
    """
    graph = SimpleNamespace(
        get_all_labels=AsyncMock(return_value=labels),
        get_nodes_batch=AsyncMock(return_value=nodes),
    )
    return SimpleNamespace(
        workspace=workspace,
        chunk_entity_relation_graph=graph,
        initialize_storages=AsyncMock(),
        check_and_migrate_data=AsyncMock(),
    )


def _build_registry(default_rag=None):
    """A registry whose factories record every build; returns (registry, built).

    ``default_rag`` seeds an initial workspace entry keyed by its own
    ``workspace``; ``built`` records every lazily built rag.
    """
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    built = []

    async def rag_factory(workspace):
        rag = _make_mock_rag(workspace, [], {})
        built.append(rag)
        return rag

    def doc_manager_factory(workspace):
        return SimpleNamespace(workspace=workspace)

    default_workspace = getattr(default_rag, "workspace", "default")
    initial_entries = (
        {
            default_workspace: WorkspaceEntry(
                rag=default_rag,
                doc_manager=SimpleNamespace(workspace=default_workspace),
            )
        }
        if default_rag is not None
        else None
    )
    registry = WorkspaceRegistry(
        rag_factory=rag_factory,
        doc_manager_factory=doc_manager_factory,
        initial_entries=initial_entries,
    )
    return registry, built


def _build_client(rag, workspace_registry=None) -> TestClient:
    app = FastAPI()
    app.include_router(create_ontology_routes(rag, api_key=_API_KEY))
    if workspace_registry is not None:
        app.state.registry = workspace_registry
    return TestClient(app)


@pytest.fixture(autouse=True)
def _clean_stores():
    """The ontology store is process-level; start every test empty."""
    _reset_stores_for_tests()
    yield
    _reset_stores_for_tests()


def test_no_header_is_served_by_the_injected_rag():
    """No header means the default workspace: its adopted entry serves."""
    rag = _make_mock_rag("default", ["alice"], {"alice": {"class": "person"}})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    response = client.get("/ontology/classes", headers=_HEADERS)

    assert response.status_code == 200, response.text
    rag.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
    assert built == [], "the adopted entry must not be rebuilt"


def test_blank_header_is_served_by_the_injected_rag():
    """A blank header is the default workspace, not a build trigger."""
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    response = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "   "}
    )

    assert response.status_code == 200, response.text
    rag.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
    assert built == []


def test_header_naming_the_default_workspace_is_served_by_the_injected_rag():
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    response = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "default"}
    )

    assert response.status_code == 200, response.text
    rag.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
    assert built == [], "the default workspace must serve its adopted rag"


@pytest.mark.parametrize(
    "header",
    ["team b!x", "../etc", "a/b", "..", "$team"],
)
def test_an_illegal_workspace_header_is_refused_400(header):
    """An illegal name is fail-closed: 400, never silently rewritten."""
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    response = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": header}
    )

    assert response.status_code == 400, response.text
    assert built == [], "a refused name must never build a workspace"


def test_another_workspace_is_served_by_a_lazily_built_instance():
    """An unknown-but-legal workspace is auto-created on first use."""
    rag = _make_mock_rag("default", ["alice"], {"alice": {"class": "person"}})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    response = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_alpha"}
    )

    assert response.status_code == 200, response.text
    assert built[0].workspace == "case_alpha"
    built[0].chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
    # The default rag owns an entity; the lazily built one does not.
    assert response.json()["total_entities"] == 0
    assert response.json()["entities_with_class"] == 0
    rag.chunk_entity_relation_graph.get_all_labels.assert_not_awaited()


def test_a_lazily_built_instance_is_cached():
    """A workspace is built once and reused on later requests."""
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    first = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"}
    )
    second = client.get(
        "/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_b"}
    )

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert len(built) == 1
    assert built[0].chunk_entity_relation_graph.get_all_labels.await_count == 2
    assert registry.list_workspaces() == ["default", "case_b"]


def test_workspaces_are_isolated_per_workspace():
    """Two workspaces served in one app never share a rag instance."""
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    client.get("/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case1"})
    client.get("/ontology/classes", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case2"})

    assert built[0].workspace == "case1"
    assert built[1].workspace == "case2"
    assert built[0] is not built[1]
    rag.chunk_entity_relation_graph.get_all_labels.assert_not_awaited()


def test_ontology_writes_stay_inside_their_workspace():
    """A concept written through one workspace header stays invisible to the next."""
    rag = _make_mock_rag("default", [], {})
    registry, built = _build_registry(default_rag=rag)
    client = _build_client(rag, registry)

    written = client.post(
        "/ontology/concepts",
        json={"name": "存款利率"},
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_w"},
    )
    assert written.status_code == 200, written.text

    seen = client.get(
        "/ontology/concepts", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_w"}
    )
    default_view = client.get(
        "/ontology/concepts", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "default"}
    )

    assert seen.json() == {"concepts": ["存款利率"], "total": 1}
    assert default_view.json() == {"concepts": [], "total": 0}


def test_a_factory_without_a_registry_keeps_single_rag_behavior():
    """A factory call without a registry resolves every request to the rag."""
    rag = _make_mock_rag("default", ["alice"], {"alice": {"class": "person"}})
    client = _build_client(rag)

    response = client.get(
        "/ontology/classes",
        headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "any_workspace"},
    )

    assert response.status_code == 200, response.text
    rag.chunk_entity_relation_graph.get_all_labels.assert_awaited_once()
