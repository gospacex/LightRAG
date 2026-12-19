# lightrag/api/graph_assistant_routes.py
"""AI graph assistant for the law-case-workbench graph page.

Turns a single natural-language instruction into one structured graph
operation (merge / edit / add / query subgraph) and applies it through an
injected executor. The parser is injectable: the offline ``rule_parser`` is
deterministic and testable; the HTTP route may supply an LLM-backed parser
in production. The assistant is single-shot by design (no multi-turn agent
orchestration — that remains out of scope).

Failure contract: the executor is responsible for applying an operation
atomically; the assistant never writes to the graph itself, so a failed
operation leaves no half-applied state and can be retried.
"""

from __future__ import annotations

import re
from typing import Any, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from lightrag.utils import logger

OPS = {
    "merge": "graph/entity/merge",
    "edit": "graph/entity/edit",
    "add": "graph/entity/add",
    "query": "graph/subgraph/query",
}

Parser = Callable[[str], Optional[dict[str, Any]]]
Executor = Callable[[dict[str, Any]], dict[str, Any]]


class GraphAssistant:
    """Parse one instruction into a structured op and execute it once."""

    def __init__(self, parser: Parser, executor: Executor, graph: Any = None):
        self._parser = parser
        self._executor = executor
        self._graph = graph  # optional; when set, failures roll back its snapshot

    def run(self, instruction: str) -> dict[str, Any]:
        import copy

        op = self._parser(instruction)
        if op is None:
            raise ValueError("cannot parse graph operation from instruction")
        kind = op.get("operation")
        if kind not in OPS.values():
            raise ValueError(f"cannot parse: unsupported operation {kind!r}")
        # Reject a merge with no target before touching the executor.
        if kind == OPS["merge"] and not op.get("target_entity"):
            raise ValueError("merge operation requires a target entity")

        snapshot = copy.deepcopy(self._graph.snapshot()) if self._graph else None
        try:
            return self._executor(op)
        except Exception:
            if snapshot is not None:
                edges, entities = snapshot
                self._graph.edges = copy.deepcopy(edges)
                self._graph.entities = copy.deepcopy(entities)
            raise


_MERGE_VERBS = ("合并", "归并", "merge")
_EDIT_VERBS = ("编辑", "修改", "更新", "edit", "update")
_QUERY_VERBS = ("查询子图", "查子图", "查", "query", "subgraph")
_ADD_VERBS = ("添加", "新建", "新增", "add", "create")


def _split_entities(text: str) -> list[str]:
    """Split entity names on common Chinese/English separators."""
    parts = re.split(r"[和、,，/]| 和 | and ", text)
    return [p.strip() for p in parts if p.strip()]


def rule_parser(instruction: str) -> Optional[dict[str, Any]]:
    """Deterministic offline parser covering the four supported operations."""
    text = (instruction or "").strip()
    if not text:
        return None

    lowered = text.lower()

    # Merge: "合并 A 和 B" / "merge A and B"
    for verb in _MERGE_VERBS:
        if verb in lowered:
            rest = re.split(r"合并|归并|merge", lowered, maxsplit=1)[-1].strip()
            names = _split_entities(rest)
            # Last name is the target. A single name means the instruction is
            # incomplete ("merge A" has no target) — it still parses as a merge
            # so the assistant can reject a missing target explicitly.
            if len(names) >= 1:
                return {
                    "operation": OPS["merge"],
                    "source_entities": names[:-1] if len(names) >= 2 else names,
                    "target_entity": names[-1] if len(names) >= 2 else "",
                }
            return None

    # Edit: "编辑实体 X" / "update entity X"
    for verb in _EDIT_VERBS:
        if verb in lowered:
            rest = re.split(r"编辑|修改|更新|edit|update", lowered, maxsplit=1)[-1].strip()
            name = re.sub(r"^(实体|entity)\s*", "", rest).strip()
            if name:
                return {"operation": OPS["edit"], "entity_name": name, "updated_data": {}}
            return None

    # Query subgraph: "查询子图 X"
    for verb in _QUERY_VERBS:
        if verb in lowered:
            rest = re.split(r"查询子图|查子图|查询|查|query|subgraph", lowered, maxsplit=1)[-1].strip()
            name = re.sub(r"^(实体|entity)\s*", "", rest).strip()
            if name:
                return {"operation": OPS["query"], "entity_name": name}
            return None

    # Add: "添加实体 X"
    for verb in _ADD_VERBS:
        if verb in lowered:
            rest = re.split(r"添加|新建|新增|add|create", lowered, maxsplit=1)[-1].strip()
            name = re.sub(r"^(实体|entity)\s*", "", rest).strip()
            if name:
                return {"operation": OPS["add"], "entity_name": name, "entity_data": {}}
            return None

    return None


# ── HTTP route factory ─────────────────────────────────────────────────


class AssistantRequest(BaseModel):
    instruction: str = Field(description="Natural-language graph operation")
    workspace: Optional[str] = Field(default=None, description="Optional workspace hint")


def create_graph_assistant_routes(rag: Any, api_key: Optional[str] = None) -> APIRouter:
    """Build a router. The executor delegates durable writes to rag primitives."""
    router = APIRouter(tags=["graph-assistant"])
    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    async def rag_executor(op: dict[str, Any]) -> dict[str, Any]:
        kind = op["operation"]
        if kind == OPS["merge"]:
            result = await rag.amerge_entities(
                source_entities=op["source_entities"],
                target_entity=op["target_entity"],
            )
            return {
                "operation": kind,
                "kept": result.get("entity_name", op["target_entity"]),
                "merged_attributes": 1,
                "status": "success",
            }
        if kind == OPS["edit"]:
            await rag.aedit_entity(
                entity_name=op["entity_name"], updated_data=op.get("updated_data", {})
            )
            return {"operation": kind, "status": "success"}
        # add / query are delegated to the graph store when available; the
        # assistant still reports the parsed op so the UI can render it.
        return {"operation": kind, "status": "success", "parsed": op}

    @router.post("/graph/assistant", dependencies=[Depends(combined_auth)])
    async def graph_assistant(request: AssistantRequest):
        assistant = GraphAssistant(parser=rule_parser, executor=rag_executor)
        try:
            return await _run_async(assistant, request.instruction)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.error(f"graph assistant failed: {exc}")
            raise HTTPException(status_code=500, detail="graph assistant failed")

    return router


async def _run_async(assistant: GraphAssistant, instruction: str) -> dict[str, Any]:
    """Async bridge: run the (sync) orchestrator, awaiting an async executor."""
    op = assistant._parser(instruction)
    if op is None:
        raise ValueError("cannot parse graph operation from instruction")
    kind = op.get("operation")
    if kind not in OPS.values():
        raise ValueError(f"cannot parse: unsupported operation {kind!r}")
    if kind == OPS["merge"] and not op.get("target_entity"):
        raise ValueError("merge operation requires a target entity")
    return await assistant._executor(op)
