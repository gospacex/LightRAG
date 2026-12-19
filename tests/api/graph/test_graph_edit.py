"""Tests for graph manual-edit orchestration (law-case-workbench Task 11).

The workspace graph page's edit tools (create/edit/merge/delete/connect) map
onto LightRAG's existing graph endpoints. The one piece of orchestration worth
pinning independently is *merge rewiring*: when source entities are merged into
a target, every edge touching a source must be re-attached to the target, and
no dangling edge may survive. ``rewire_merge`` captures that contract over a
minimal graph interface so it can be tested without a full vector store.
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.offline


class GraphFake:
    """Minimal in-memory graph exposing the edge/entity primitives rewire_merge uses."""

    def __init__(self, edges):
        # key = (src, dst) directed as stored; value = edge payload
        self.edges = {tuple(e): dict(data) for e, data in edges.items()}

    def get_edges(self):
        return {k: dict(v) for k, v in self.edges.items()}

    def upsert_edge(self, src, dst, data):
        self.edges[(src, dst)] = dict(data)

    def delete_edge(self, src, dst):
        self.edges.pop((src, dst), None)

    def delete_entity(self, name):
        for key in [k for k in self.edges if name in k]:
            del self.edges[key]


def test_merge_rewires_all_incident_edges():
    from lightrag.api.graph_edit_routes import rewire_merge

    graph = GraphFake(
        {
            ("银行体系", "风控"): {"weight": 1},
            ("客户", "银行体系"): {"weight": 2},
            ("保险", "券商"): {"weight": 3},
        }
    )
    result = rewire_merge(graph, source_entities=["银行体系"], target="商业银行")

    assert result["kept"] == "商业银行"
    assert result["merged"] == ["银行体系"]
    assert result["rewired_edges"] == 2
    # No dangling edge references the removed entity.
    assert all("银行体系" not in e for e in graph.edges)
    # Rewired edges now attach to the target.
    assert ("商业银行", "风控") in graph.edges
    assert ("客户", "商业银行") in graph.edges
    # Unrelated edge untouched.
    assert ("保险", "券商") in graph.edges


def test_merge_handles_source_to_target_edge_without_self_loop():
    from lightrag.api.graph_edit_routes import rewire_merge

    graph = GraphFake(
        {
            ("银行体系", "商业银行"): {"weight": 5},
            ("银行体系", "其他"): {"weight": 6},
        }
    )
    result = rewire_merge(graph, source_entities=["银行体系"], target="商业银行")

    # The source->target edge collapses into the target; no self-loop is created.
    assert all(src != dst for src, dst in graph.edges)
    assert ("商业银行", "其他") in graph.edges
    assert result["rewired_edges"] == 1  # only the non-self edge counted


def test_merge_empty_sources_is_noop():
    from lightrag.api.graph_edit_routes import rewire_merge

    graph = GraphFake({("A", "B"): {"weight": 1}})
    result = rewire_merge(graph, source_entities=[], target="C")

    assert result["rewired_edges"] == 0
    assert result["merged"] == []
    assert ("A", "B") in graph.edges


def test_merge_requires_explicit_target():
    from lightrag.api.graph_edit_routes import rewire_merge

    graph = GraphFake({("A", "B"): {"weight": 1}})
    with pytest.raises(ValueError, match="target"):
        rewire_merge(graph, source_entities=["A"], target="")
