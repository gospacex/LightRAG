"""Ontology domain routes: class tree, alignments, extraction, export, concepts.

Offline tests against a fake rag whose graph exposes N entities with ``class``
labels; the extraction LLM is an AsyncMock returning scripted JSON outputs.
"""

import asyncio
import importlib
import json
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Importing the router loads ``lightrag.api.config`` which parses ``sys.argv``.
_original_argv = sys.argv[:]
sys.argv = [sys.argv[0]]
_ontology_routes = importlib.import_module("lightrag.api.ontology_routes")
sys.argv = _original_argv

pytestmark = pytest.mark.offline

_API_KEY = "test-key"
_HEADERS = {"X-API-Key": _API_KEY}

_VALID_TREE = {
    "class_tree": [
        {"label": "机构实体", "children": [{"label": "银行", "children": []}]},
        {"label": "自然人", "children": []},
    ],
    "atomic_concepts": ["存款利率", "准备金率"],
}
_FAILED_OUTPUT = "the model refused to produce JSON"


class _FakeGraph:
    """Minimal graph surface the routes touch."""

    def __init__(self, nodes):
        self._nodes = nodes

    async def get_all_labels(self):
        return list(self._nodes)

    async def get_nodes_batch(self, node_ids):
        return {nid: self._nodes[nid] for nid in node_ids if nid in self._nodes}

    async def has_node(self, node_id):
        return node_id in self._nodes

    async def get_node_edges(self, node_id):
        if node_id == "中央银行":
            return [("中央银行", n) for n in ("商业银行", "投资银行")]
        return [(node_id, "中央银行")] if node_id in self._nodes else []


_NODES = {
    name: {"class": cls, "description": f"{name} 的描述"}
    for cls, names in {
        "机构实体": ["商业银行", "投资银行"],
        "机构实体/银行": ["中央银行"],
        "自然人": ["张三"],
    }.items()
    for name in names
}


def _rag(llm=None, workspace=""):
    return SimpleNamespace(
        workspace=workspace,
        chunk_entity_relation_graph=_FakeGraph(_NODES),
        llm_model_func=llm if llm is not None else AsyncMock(),
    )


def _client(rag):
    app = FastAPI()
    app.include_router(_ontology_routes.create_ontology_routes(rag, api_key=_API_KEY))
    return TestClient(app)


@pytest.fixture(autouse=True)
def _clean_stores():
    _ontology_routes._reset_stores_for_tests()
    yield
    _ontology_routes._reset_stores_for_tests()


async def _wait_task(store, task_id, timeout=10.0):
    """Poll the extraction task until it leaves pending/running."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        task = store.tasks[task_id]
        if task["status"] not in ("pending", "running"):
            return task
        await asyncio.sleep(0.02)
    raise AssertionError(f"extraction task {task_id} never finished: {store.tasks[task_id]}")


def test_class_tree_aggregates_entity_class_labels():
    rag = _rag()

    response = _client(rag).get("/ontology/classes", headers=_HEADERS)

    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "aggregated"
    assert body["total_entities"] == 4
    # 机构实体 holds 商业银行, 投资银行, 中央银行; 自然人 holds 张三.
    labels = {node["label"]: node["count"] for node in body["class_tree"]}
    assert labels == {"机构实体": 3, "自然人": 1}
    bank = body["class_tree"][0]["children"][0]
    assert bank["label"] == "银行"
    assert bank["count"] == 1


def test_class_tree_excludes_entities_without_class_label():
    nodes = {"A": {"description": "no class"}, "B": {"class": "机构实体"}}
    rag = SimpleNamespace(
        workspace="",
        chunk_entity_relation_graph=_FakeGraph(nodes),
    )
    response = _client(rag).get("/ontology/classes", headers=_HEADERS)

    assert response.status_code == 200
    body = response.json()
    assert body["total_entities"] == 2
    assert body["class_tree"] == [{"label": "机构实体", "count": 1, "children": []}]


def test_alignment_is_established_with_stored_similarity():
    rag = _rag()
    client = _client(rag)

    response = client.post(
        "/ontology/alignments",
        json={"concept_a": "商业银行", "concept_b": "投资银行"},
        headers=_HEADERS,
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert {data["concept_a"], data["concept_b"]} == {"商业银行", "投资银行"}
    # Both hang on 中央银行 at distance 2 → 1/(1+2).
    assert data["similarity_method"] == "graph-distance-2"
    assert data["similarity"] == round(1 / 3, 4)

    listing = client.get("/ontology/alignments", headers=_HEADERS)
    assert listing.status_code == 200
    alignments = listing.json()["alignments"]
    assert len(alignments) == 1
    assert alignments[0]["id"] == data["id"]


def test_duplicate_alignment_is_rejected_with_409():
    rag = _rag()
    client = _client(rag)
    payload = {"concept_a": "商业银行", "concept_b": "投资银行"}
    assert client.post("/ontology/alignments", json=payload, headers=_HEADERS).status_code == 200

    response = client.post("/ontology/alignments", json=payload, headers=_HEADERS)

    assert response.status_code == 409


@pytest.mark.asyncio
async def test_extraction_failure_leaves_no_partial_state_and_is_retryable():
    rag = _rag(llm=AsyncMock(side_effect=ValueError(_FAILED_OUTPUT)))
    store = _ontology_routes._store_for(rag)
    store.alignments = [{"id": "a1", "concept_a": "x", "concept_b": "y"}]
    store.concepts = ["保留概念"]

    client = _client(rag)
    first = client.post("/ontology/extract", headers=_HEADERS)

    assert first.status_code == 200
    task_id = first.json()["data"]["task_id"]
    task = await _wait_task(store, task_id)

    assert task["status"] == "failed"
    # The existing tree/alignments/concepts are untouched.
    assert store.extracted_tree is None
    assert store.alignments == [{"id": "a1", "concept_a": "x", "concept_b": "y"}]
    assert store.concepts == ["保留概念"]
    classes = client.get("/ontology/classes", headers=_HEADERS).json()
    assert classes["source"] == "aggregated"

    # Retry with a working LLM applies the complete output only.
    rag.llm_model_func = AsyncMock(return_value=json.dumps(_VALID_TREE))
    second = client.post("/ontology/extract", headers=_HEADERS)
    assert second.status_code == 200
    task = await _wait_task(store, second.json()["data"]["task_id"])
    assert task["status"] == "done"
    assert client.get("/ontology/classes", headers=_HEADERS).json()["source"] == "extracted"
    assert store.concepts == ["存款利率", "准备金率"]


@pytest.mark.asyncio
async def test_running_extraction_conflicts_without_force():
    rag = _rag()
    store = _ontology_routes._store_for(rag)
    store.tasks["taskbusy"] = {"status": "running"}

    response = _client(rag).post("/ontology/extract", headers=_HEADERS)

    assert response.status_code == 409
    assert "taskbusy" in response.json()["detail"]


def test_concept_crud_with_uniqueness():
    rag = _rag()
    client = _client(rag)

    added = client.post("/ontology/concepts", json={"name": "存款利率"}, headers=_HEADERS)
    assert added.status_code == 200
    assert added.json()["data"]["name"] == "存款利率"

    listed = client.get("/ontology/concepts", headers=_HEADERS).json()
    assert listed["concepts"] == ["存款利率"]

    duplicate = client.post("/ontology/concepts", json={"name": "存款利率"}, headers=_HEADERS)
    assert duplicate.status_code == 409
    assert "存款利率" in duplicate.json()["detail"]


def test_export_returns_downloadable_artifact():
    rag = _rag()
    client = _client(rag)
    client.post("/ontology/alignments", json={"concept_a": "x", "concept_b": "y"}, headers=_HEADERS)
    client.post("/ontology/concepts", json={"name": "存款利率"}, headers=_HEADERS)

    response = client.get("/ontology/export", headers=_HEADERS)

    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith("attachment;")
    assert response.headers["content-type"] == "application/json"
    document = response.json()
    assert document["workspace"] == ""
    assert document["alignments"]
    assert document["atomic_concepts"] == ["存款利率"]
    top = document["class_tree"][0]
    assert top["label"] == "机构实体"
    assert top["count"] == 3
    assert top["children"] == [{"label": "银行", "count": 1, "children": []}]


def test_routes_require_api_key():
    rag = _rag()
    client = _client(rag)

    for method, path in (
        ("get", "/ontology/classes"),
        ("get", "/ontology/alignments"),
        ("get", "/ontology/concepts"),
        ("get", "/ontology/export"),
    ):
        response = getattr(client, method)(path)
        assert response.status_code == 403, path
