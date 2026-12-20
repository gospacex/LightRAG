"""Tests for the AI graph assistant orchestration (law-case-workbench Task 12).

The assistant turns a single natural-language instruction into one structured
graph operation (merge / edit / add / query) and applies it through a supplied
executor. The parser is injectable so the orchestration is testable offline;
the HTTP route supplies an LLM-backed parser in production.
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.offline


class GraphFake:
    def __init__(self, edges=None, entities=None):
        self.edges = {tuple(e): dict(d) for e, d in (edges or {}).items()}
        self.entities = set(entities or [])
        self.op_log = []

    def snapshot(self):
        return (dict(self.edges), set(self.entities))


def make_executor(graph):
    """Executor records operations and applies a merge without half-applied state."""
    import copy

    def execute(op):
        before = copy.deepcopy(graph.snapshot())
        try:
            kind = op["operation"]
            if kind == "graph/entity/merge":
                sources = op["source_entities"]
                target = op["target_entity"]
                for (src, dst), data in list(graph.edges.items()):
                    if src in sources or dst in sources:
                        new_src = target if src in sources else src
                        new_dst = target if dst in sources else dst
                        del graph.edges[(src, dst)]
                        if new_src != new_dst:
                            graph.edges[(new_src, new_dst)] = data
                for s in sources:
                    graph.entities.discard(s)
                graph.entities.add(target)
                graph.op_log.append(op)
                return {
                    "operation": kind,
                    "kept": target,
                    "merged_attributes": 1,
                    "status": "success",
                }
            if kind == "graph/entity/edit":
                graph.op_log.append(op)
                return {"operation": kind, "status": "success"}
            if kind in ("graph/entity/add", "graph/subgraph/query"):
                graph.op_log.append(op)
                return {"operation": kind, "status": "success"}
            raise ValueError(f"unknown operation: {kind}")
        except Exception:
            graph.edges, graph.entities = before
            raise

    return execute


def test_nl_merge_parsed_and_executed():
    from lightrag.api.graph_assistant_routes import GraphAssistant, rule_parser

    graph = GraphFake(
        edges={("银行体系", "风控"): {"w": 1}},
        entities={"银行体系", "商业银行", "风控"},
    )
    assistant = GraphAssistant(parser=rule_parser, executor=make_executor(graph))
    res = assistant.run("合并银行体系和商业银行")

    assert res["operation"] == "graph/entity/merge"
    assert res["kept"] == "商业银行"
    assert res["merged_attributes"] >= 1
    assert ("商业银行", "风控") in graph.edges


def test_nl_edit_and_query_are_parsed():
    from lightrag.api.graph_assistant_routes import GraphAssistant, rule_parser

    graph = GraphFake(entities={"金融行业"})
    assistant = GraphAssistant(parser=rule_parser, executor=make_executor(graph))

    assert assistant.run("编辑实体 金融行业")["operation"] == "graph/entity/edit"
    assert assistant.run("查询子图 金融行业")["operation"] == "graph/subgraph/query"


def test_instruction_punctuation_is_stripped_from_entity_names():
    from lightrag.api.graph_assistant_routes import rule_parser

    assert rule_parser("查询子图：沈")["entity_name"] == "沈"
    assert rule_parser("添加实体「王五」")["entity_name"] == "王五"
    assert rule_parser("删除实体: 张三")["entity_name"] == "张三"
    assert rule_parser('编辑实体 "银行体系"')["entity_name"] == "银行体系"
    merge = rule_parser("合并「A」和「B」")
    assert merge["source_entities"] == ["A"]
    assert merge["target_entity"] == "B"


def test_ambiguous_instruction_errors():
    from lightrag.api.graph_assistant_routes import GraphAssistant, rule_parser

    graph = GraphFake()
    assistant = GraphAssistant(parser=rule_parser, executor=make_executor(graph))
    with pytest.raises(ValueError, match="cannot parse"):
        assistant.run("随便弄弄")


def test_failure_leaves_no_half_change():
    from lightrag.api.graph_assistant_routes import GraphAssistant, rule_parser

    graph = GraphFake(edges={("A", "B"): {"w": 1}}, entities={"A", "B", "C"})

    def failing_executor(op):
        graph.edges[("A", "C")] = {"w": 9}  # half-applied write
        raise RuntimeError("boom")

    assistant = GraphAssistant(parser=rule_parser, executor=failing_executor, graph=graph)
    before = graph.snapshot()
    with pytest.raises(RuntimeError):
        assistant.run("合并 A 和 B")
    assert graph.snapshot() == before


def test_missing_target_is_rejected_before_execution():
    from lightrag.api.graph_assistant_routes import GraphAssistant, rule_parser

    graph = GraphFake(entities={"A"})
    assistant = GraphAssistant(parser=rule_parser, executor=make_executor(graph))
    with pytest.raises(ValueError, match="target"):
        assistant.run("合并 A")
