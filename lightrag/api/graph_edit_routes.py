# lightrag/api/graph_edit_routes.py
"""Graph manual-edit orchestration for the law-case-workbench graph page.

LightRAG already exposes the primitive graph mutations through
``lightrag/api/routers/graph_routes.py`` (entity/edit, relation/edit,
entity/create, relation/create, entities/merge, delete). This module does
NOT re-implement those writes — that would violate the single-writer graph
contract. It adds two things the workspace graph page needs:

1. ``rewire_merge`` — a pure, independently testable description of the
   *merge rewiring* invariant: every edge touching a source entity is
   re-attached to the target, no dangling edge survives, and a source→target
   edge collapses rather than becoming a self-loop.

2. ``POST /graph/edit/merge`` — a thin HTTP entry that delegates the real
   graph+vector mutation to ``rag.amerge_entities`` (the same primitive the
   admin ``/graph/entities/merge`` route uses), so there is a single writer.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.utils import logger


def rewire_merge(graph: Any, source_entities: list[str], target: str) -> dict[str, Any]:
    """Re-attach every edge incident to ``source_entities`` onto ``target``.

    ``graph`` is any object exposing ``get_edges() -> dict[(src,dst), data]``,
    ``upsert_edge(src, dst, data)``, ``delete_edge(src, dst)`` and
    ``delete_entity(name)``. The function is intentionally written against
    that minimal interface so the rewiring invariant is testable without a
    vector store; the HTTP route delegates the durable write to the canonical
    ``rag.amerge_entities`` path instead.

    Returns a structured result with the kept target, merged sources, the
    number of rewired edges and any collapsed source→target edges.
    """
    if not target or not target.strip():
        raise ValueError("target entity name must not be empty")

    sources = [name for name in (source_entities or []) if name and name.strip()]
    if not sources:
        return {"kept": target, "merged": [], "rewired_edges": 0, "collapsed_edges": 0}

    source_set = set(sources)
    rewired = 0
    collapsed = 0

    for (src, dst), data in list(graph.get_edges().items()):
        if src not in source_set and dst not in source_set:
            continue

        new_src = target if src in source_set else src
        new_dst = target if dst in source_set else dst

        # Remove the original edge unconditionally.
        graph.delete_edge(src, dst)

        if new_src == new_dst:
            # A source→target (or source→source) edge collapses into the
            # target; emitting it would create a self-loop.
            collapsed += 1
            continue

        # If the rewired edge already exists, keep the existing payload rather
        # than overwriting it — merge is additive, not destructive.
        existing = graph.get_edges().get((new_src, new_dst))
        if existing is None:
            graph.upsert_edge(new_src, new_dst, data)
        rewired += 1

    for name in sources:
        graph.delete_entity(name)

    return {
        "kept": target,
        "merged": sources,
        "rewired_edges": rewired,
        "collapsed_edges": collapsed,
    }


# ── HTTP route factory ─────────────────────────────────────────────────


class GraphMergeRequest(BaseModel):
    entities_to_change: list[str] = Field(description="Source entity names (stored spelling)")
    entity_to_change_into: str = Field(description="Target entity to keep")
    workspace: Optional[str] = Field(default=None, description="Optional workspace hint")


def create_graph_edit_routes(rag: Any, api_key: Optional[str] = None) -> APIRouter:
    """Build a fresh router. Delegates durable writes to ``rag.amerge_entities``."""
    from lightrag.api.utils_api import get_combined_auth_dependency
    from lightrag.api.workspace_registry import (
        InvalidWorkspaceError,
        WORKSPACE_HEADER,
        resolve_workspace,
        workspace_rejection,
    )

    router = APIRouter(tags=["graph-edit"])
    combined_auth = get_combined_auth_dependency(api_key)

    async def resolve_edit_rag(fastapi_request: Request) -> Any:
        try:
            workspace = resolve_workspace(
                fastapi_request.headers.get(WORKSPACE_HEADER),
                getattr(rag, "workspace", "") or "",
            )
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc
        registry = getattr(fastapi_request.app.state, "registry", None)
        if registry is None:
            return rag
        try:
            return (await registry.get_or_create(workspace)).rag
        except ValueError as exc:
            raise workspace_rejection(exc) from exc

    @router.post("/graph/edit/merge", dependencies=[Depends(combined_auth)])
    async def graph_edit_merge(
        request: GraphMergeRequest,
        fastapi_request: Request,
        workspace_rag: Any = Depends(resolve_edit_rag),
    ):
        target_rag = workspace_rag if workspace_rag is not None else rag
        if not request.entities_to_change:
            raise HTTPException(status_code=400, detail="entities_to_change must not be empty")
        if not request.entity_to_change_into.strip():
            raise HTTPException(status_code=400, detail="entity_to_change_into must not be empty")
        try:
            result = await target_rag.amerge_entities(
                source_entities=request.entities_to_change,
                target_entity=request.entity_to_change_into,
            )
            return {
                "status": "success",
                "kept": result.get("entity_name", request.entity_to_change_into),
                "merged": request.entities_to_change,
                "data": result,
            }
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.error(f"graph edit merge failed: {exc}")
            raise HTTPException(status_code=500, detail="graph merge failed")

    return router
