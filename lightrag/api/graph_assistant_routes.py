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

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.utils import logger

OPS = {
    "merge": "graph/entity/merge",
    "edit": "graph/entity/edit",
    "add": "graph/entity/add",
    "delete": "graph/entity/delete",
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
_DELETE_VERBS = ("删除", "移除", "delete", "remove")
_QUERY_VERBS = ("查询子图", "查子图", "查", "query", "subgraph")
_ADD_VERBS = ("添加", "新建", "新增", "add", "create")


def _clean_name(value: str) -> str:
    """Strip instruction-only punctuation so the name matches a real node.

    Chat instructions commonly wrap names in Chinese quotes or prefix them
    with a connective colon (e.g. ``查询子图：沈`` or ``添加实体「王五」``).
    Passing those through verbatim creates/edits/queries a node whose name
    includes the punctuation instead of the intended entity.
    """
    name = re.sub(r"^[：:、,，\s]+", "", (value or "").strip())
    name = re.sub(r"^[「『\"'“‘(\[【]+", "", name)
    name = re.sub(r"[」』\"'”’)\]】]+$", "", name)
    return name.strip()


def _split_entities(text: str) -> list[str]:
    """Split entity names on common Chinese/English separators."""
    parts = re.split(r"[和、,，/]| 和 | and ", text)
    names = [_clean_name(p) for p in parts]
    return [name for name in names if name]


def rule_parser(instruction: str) -> Optional[dict[str, Any]]:
    """Deterministic offline parser covering the four supported operations."""
    text = (instruction or "").strip()
    if not text:
        return None

    lowered = text.lower()

    # Split the ORIGINAL text (case-insensitive verb match) so entity names
    # keep their spelling — lowercasing the whole instruction used to corrupt
    # mixed-case / hex-bearing names such as "<0xA9>亚雄" into "<0xa9>亚雄".
    def _rest_after(pattern: str) -> str:
        return re.split(pattern, text, maxsplit=1, flags=re.IGNORECASE)[-1].strip()

    def _name_after(pattern: str) -> str:
        return _clean_name(
            re.sub(r"^(实体|entity)\s*", "", _rest_after(pattern), flags=re.IGNORECASE)
        )

    # Merge: "合并 A 和 B" / "merge A and B"
    for verb in _MERGE_VERBS:
        if verb in lowered:
            rest = _rest_after(r"合并|归并|merge")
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

    # Delete: "删除实体 X" / "delete entity X"
    for verb in _DELETE_VERBS:
        if verb in lowered:
            name = _name_after(r"删除|移除|delete|remove")
            if name:
                return {"operation": OPS["delete"], "entity_name": name}
            return None

    # Edit: "编辑实体 X" / "update entity X"
    for verb in _EDIT_VERBS:
        if verb in lowered:
            name = _name_after(r"编辑|修改|更新|edit|update")
            if name:
                return {"operation": OPS["edit"], "entity_name": name, "updated_data": {}}
            return None

    # Query subgraph: "查询子图 X"
    for verb in _QUERY_VERBS:
        if verb in lowered:
            name = _name_after(r"查询子图|查子图|查询|查|query|subgraph")
            if name:
                return {"operation": OPS["query"], "entity_name": name}
            return None

    # Add: "添加实体 X"
    for verb in _ADD_VERBS:
        if verb in lowered:
            name = _name_after(r"添加|新建|新增|add|create")
            if name:
                # The native acreate_entity primitive refuses an empty
                # description; seed a minimal one so a chat "新增实体 X"
                # succeeds instead of 400-ing. The caller can refine it later
                # via an edit instruction.
                return {
                    "operation": OPS["add"],
                    "entity_name": name,
                    "entity_data": {"description": f"由对话新增的实体：{name}"},
                }
            return None

    return None


# ── HTTP route factory ─────────────────────────────────────────────────


class AssistantRequest(BaseModel):
    instruction: str = Field(description="Natural-language graph operation")
    workspace: Optional[str] = Field(default=None, description="Optional workspace hint")


def create_graph_assistant_routes(rag: Any, api_key: Optional[str] = None) -> APIRouter:
    """Build a router. The executor delegates durable writes to rag primitives.

    Every request resolves the CURRENT CASE's rag through the workspace
    registry (the same resolution the original ``/graph/*`` routes use), so a
    chat instruction edits the graph the user is looking at rather than the
    server's default workspace. No second graph writer is introduced.
    """
    from lightrag.api.utils_api import get_combined_auth_dependency
    from lightrag.api.workspace_registry import (
        InvalidWorkspaceError,
        WORKSPACE_HEADER,
        resolve_workspace,
        workspace_rejection,
    )

    router = APIRouter(tags=["graph-assistant"])
    combined_auth = get_combined_auth_dependency(api_key)

    async def resolve_assistant_rag(request: Request) -> Any:
        try:
            workspace = resolve_workspace(
                request.headers.get(WORKSPACE_HEADER), getattr(rag, "workspace", "") or ""
            )
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc
        registry = getattr(request.app.state, "registry", None)
        if registry is None:
            return rag
        try:
            return (await registry.get_or_create(workspace)).rag
        except ValueError as exc:
            raise workspace_rejection(exc) from exc

    def rag_executor(target_rag: Any):
        async def execute(op: dict[str, Any]) -> dict[str, Any]:
            kind = op["operation"]
            if kind == OPS["merge"]:
                result = await target_rag.amerge_entities(
                    source_entities=op["source_entities"],
                    target_entity=op["target_entity"],
                )
                return {
                    "operation": kind,
                    "endpoint": "/graph/entities/merge",
                    "kept": result.get("entity_name", op["target_entity"]),
                    "merged_attributes": 1,
                    "status": "success",
                }
            if kind == OPS["edit"]:
                await target_rag.aedit_entity(
                    entity_name=op["entity_name"],
                    updated_data=op.get("updated_data", {}),
                )
                return {"operation": kind, "endpoint": "/graph/entity/edit", "status": "success"}
            if kind == OPS["add"]:
                entity_data = dict(op.get("entity_data", {}) or {})
                if not entity_data.get("description"):
                    entity_data["description"] = f"由对话新增的实体：{op['entity_name']}"
                result = await target_rag.acreate_entity(
                    entity_name=op["entity_name"],
                    entity_data=entity_data,
                )
                return {
                    "operation": kind,
                    "endpoint": "/graph/entity/create",
                    "entity_name": result.get("entity_name", op["entity_name"]),
                    "status": "success",
                }
            if kind == OPS["delete"]:
                result = await target_rag.adelete_by_entity(
                    entity_name=op["entity_name"]
                )
                return {
                    "operation": kind,
                    "endpoint": "/graph/entity/delete",
                    "entity_name": op["entity_name"],
                    "status": getattr(result, "status", "success"),
                    "message": getattr(result, "message", ""),
                }
            if kind == OPS["query"]:
                graph = getattr(target_rag, "chunk_entity_relation_graph", None)
                edges = []
                if graph is not None and hasattr(graph, "get_node_edges"):
                    edges = await graph.get_node_edges(op["entity_name"]) or []
                return {
                    "operation": kind,
                    "endpoint": "/graphs",
                    "entity_name": op["entity_name"],
                    "edge_count": len(edges),
                    "status": "success",
                }
            raise ValueError(f"unsupported operation {kind!r}")

        return execute

    @router.post("/graph/assistant", dependencies=[Depends(combined_auth)])
    async def graph_assistant(
        request: AssistantRequest,
        fastapi_request: Request,
        workspace_rag: Any = Depends(resolve_assistant_rag),
    ):
        target_rag = workspace_rag if workspace_rag is not None else rag
        assistant = GraphAssistant(
            parser=rule_parser, executor=rag_executor(target_rag)
        )
        try:
            return await _run_async(assistant, request.instruction)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.error(f"graph assistant failed: {exc}")
            raise HTTPException(status_code=500, detail=f"graph assistant failed: {exc}")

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
