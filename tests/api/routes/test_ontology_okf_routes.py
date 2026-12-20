"""OKF-derived ontology endpoint (law-case-workbench follow-up).

``GET /ontology/okf`` derives the ontology's three faces (concepts /
alignments / coverage) from the workspace's OKF products — documents whose
graph attribution exists (``kg_write_state == graph_mutation_started``). The
build is synchronous and LLM-free: one request is the whole derivation, no
task id, no polling.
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


def _doc(doc_id: str, file_path: str, *, chunks: int, state: str | None) -> dict:
    """A doc-status row; ``state=None`` writes no marker (legacy shape)."""
    record = {"doc_id": doc_id, "file_path": file_path, "chunks_count": chunks}
    if state is not None:
        record["metadata"] = {"kg_write_state": state}
    return record


def _node(name: str, class_label: str | None, file_path: str) -> dict:
    """A graph node: ``name``/``class`` properties plus file attribution."""
    properties = {"file_path": file_path}
    if class_label:
        properties["class"] = class_label
    return {"name": name, "properties": properties}


def _make_mock_rag(workspace: str, docs: dict, nodes: list, edges: list | None = None):
    """A rag whose doc-status store and graph answer the OKF derivation reads."""
    graph = SimpleNamespace(
        get_all_nodes=AsyncMock(return_value=nodes),
        get_all_edges=AsyncMock(return_value=edges if edges is not None else []),
    )
    rag = SimpleNamespace(
        workspace=workspace,
        chunk_entity_relation_graph=graph,
        doc_status=SimpleNamespace(get_all_docs=AsyncMock(return_value=docs)),
        initialize_storages=AsyncMock(),
        check_and_migrate_data=AsyncMock(),
    )
    return rag


def _build_client(rag) -> TestClient:
    app = FastAPI()
    app.include_router(create_ontology_routes(rag, api_key=_API_KEY))
    return TestClient(app)


@pytest.fixture(autouse=True)
def _clean_stores():
    """The ontology store is process-level; start every test empty."""
    _reset_stores_for_tests()
    yield
    _reset_stores_for_tests()


def test_derives_concepts_from_okf_documents():
    """OKF-attributed entities induce the class tree; the entities are the concepts."""
    docs = {
        "doc-listed": _doc(
            "doc-listed", "case_materials/listed-company.md", chunks=6, state="graph_mutation_started"
        ),
        "doc-raw": _doc("doc-raw", "case_materials/raw-note.txt", chunks=0, state="pre_graph"),
    }
    nodes = [
        _node("甲公司", "corporation/listed", "case_materials/listed-company.md"),
        _node("控制人", "person/controller", "case_materials/listed-company.md"),
        _node("无关实体", "person/other", "case_materials/raw-note.txt"),
    ]
    rag = _make_mock_rag("default", docs, nodes)
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    tree = {n["label"]: n["count"] for path in body["concepts"]["class_tree"] for n in [path]}
    assert tree["corporation"] == 1
    assert tree["person"] == 1
    assert body["concepts"]["atomic_concepts"] == ["控制人", "甲公司"]
    assert body["concepts"]["entities_with_class"] == 2
    # Only the graph_attribution document counts; the pre_graph one does not.
    assert body["coverage"]["documents_okf_ready"] == 1
    assert body["coverage"]["total_documents"] == 2
    assert body["coverage"]["ratio"] == 0.5


def test_a_document_without_the_marker_but_with_chunks_counts_as_okf():
    """A legacy PROCESSED document (no marker, chunks present) is OKF-ready."""
    docs = {
        "doc-legacy": _doc("doc-legacy", "legacy.md", chunks=3, state=None),
    }
    rag = _make_mock_rag("default", docs, [_node("旧概念", None, "legacy.md")])
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["concepts"]["atomic_concepts"] == ["旧概念"]
    assert body["concepts"]["class_tree"] == []
    assert body["coverage"]["documents_okf_ready"] == 1


def test_a_document_with_no_chunks_and_no_marker_is_not_okf():
    """A PENDING document (no attribution) contributes nothing and is not ready."""
    docs = {"doc-pending": _doc("doc-pending", "pending.txt", chunks=0, state=None)}
    rag = _make_mock_rag("default", docs, [])
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["concepts"]["atomic_concepts"] == []
    assert body["alignments"]["total"] == 0
    assert body["coverage"]["documents_okf_ready"] == 0
    assert body["coverage"]["ratio"] == 0.0


def test_derive_counts_okf_relations_and_entity_coverage():
    """An edge attributed to an OKF document raises ``relations_okf``."""
    docs = {"doc-1": _doc("doc-1", "a.md", chunks=2, state="graph_mutation_started")}
    nodes = [_node("甲方", "company", "a.md"), _node("乙方", "company", "a.md")]
    edges = [
        {"source": "甲方", "target": "乙方", "properties": {"file_path": "a.md"}},
        {"source": "甲方", "target": "外部", "properties": {"file_path": "outside.md"}},
    ]
    rag = _make_mock_rag("default", docs, nodes, edges)
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["coverage"]["relations_okf"] == 1
    assert body["coverage"]["entities_okf"] == 2
    assert body["coverage"]["documents"][0]["entity_count"] == 2


def test_alignments_need_two_docs_attesting_both_names():
    """Aggregated spans must hold two names attested in both documents."""
    docs = {
        "doc-alpha": _doc("doc-alpha", "alpha.md", chunks=2, state="graph_mutation_started"),
        "doc-beta": _doc("doc-beta", "beta.md", chunks=2, state="graph_mutation_started"),
    }
    nodes = [
        _node("商业银行", "bank", "alpha.md"),
        _node("商业银行体系", "bank", "beta.md"),
        _node("独立概念", "bank", "alpha.md"),
    ]
    rag = _make_mock_rag("default", docs, nodes)
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    alignments = body["alignments"]["alignments"]
    # 商业银行 (alpha) ≈ 商业银行体系 (beta): same class, shared doc span, similar names.
    # 商业银行 and 商业银行体系 are attested in different documents though, so
    # 'shared_documents' holds only documents both names appear in — alpha has
    # 商业银行, beta has 商业银行体系, and no document attests both, so this pair
    # must NOT be derived; the alignment below is therefore empty.
    assert alignments == []


def test_a_name_attested_in_two_documents_is_one_concept_no_alignment():
    """Only *distinct* names can align; a name attested in two documents is one concept."""
    docs = {
        "doc-alpha": _doc("doc-alpha", "alpha.md", chunks=2, state="graph_mutation_started"),
        "doc-beta": _doc("doc-beta", "beta.md", chunks=2, state="graph_mutation_started"),
    }
    nodes = [
        _node("商业银行", "bank", "alpha.md"),
        _node("商业银行", "bank", "beta.md"),
    ]
    rag = _make_mock_rag("default", docs, nodes)
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["alignments"]["total"] == 0
    assert body["concepts"]["atomic_concepts"] == ["商业银行"]
    assert len(body["coverage"]["documents"]) == 2
    assert {d["entity_count"] for d in body["coverage"]["documents"]} == {1}


def test_derive_runs_against_the_request_workspace_rag():
    """The header's workspace rag is read, not the factory rag's."""
    default_docs = {
        "doc-default": _doc("doc-default", "default.md", chunks=2, state="graph_mutation_started")
    }
    default_rag = _make_mock_rag(
        "default", default_docs, [_node("默认概念", "x", "default.md")]
    )
    from lightrag.api.workspace_registry import WorkspaceEntry, WorkspaceRegistry

    async def rag_factory(workspace):
        return _make_mock_rag(
            workspace,
            {
                f"doc-{workspace}": _doc(
                    f"doc-{workspace}", f"{workspace}.md", chunks=2, state="graph_mutation_started"
                )
            },
            [_node(f"{workspace}概念", "y", f"{workspace}.md")],
        )

    registry = WorkspaceRegistry(
        rag_factory=rag_factory,
        doc_manager_factory=lambda workspace: SimpleNamespace(workspace=workspace),
        initial_entries={
            "default": WorkspaceEntry(rag=default_rag, doc_manager=SimpleNamespace(workspace="default"))
        },
    )
    app = FastAPI()
    app.include_router(create_ontology_routes(default_rag, api_key=_API_KEY))
    app.state.registry = registry
    client = TestClient(app)

    response = client.get(
        "/ontology/okf", headers={**_HEADERS, "LIGHTRAG-WORKSPACE": "case_alpha"}
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["concepts"]["atomic_concepts"] == ["case_alpha概念"]
    assert body["coverage"]["documents_okf_ready"] == 1
    default_rag.doc_status.get_all_docs.assert_not_awaited()


def test_reads_flat_graph_node_properties():
    """Production graph nodes carry properties at top level; the name is the id."""
    docs = {"doc-1": _doc("doc-1", "a.md", chunks=2, state="graph_mutation_started")}
    nodes = [
        {"id": "甲公司", "file_path": "a.md", "class": "corporation/listed"},
        {"id": "控制人", "file_path": "a.md", "class": "person/controller"},
        {"id": "无类实体", "file_path": "a.md"},
    ]
    rag = _make_mock_rag("default", docs, nodes)
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["concepts"]["atomic_concepts"] == ["控制人", "无类实体", "甲公司"]
    assert body["concepts"]["entities_with_class"] == 2
    assert body["coverage"]["entities_okf"] == 3


def test_a_doc_status_read_failure_fails_loud():
    """A failed doc-status read is a 500, never an empty derivation."""
    rag = _make_mock_rag("default", {}, [])
    rag.doc_status.get_all_docs = AsyncMock(side_effect=RuntimeError("kv down"))
    client = _build_client(rag)

    response = client.get("/ontology/okf", headers=_HEADERS)

    assert response.status_code == 500, response.text
