"""
Ontology domain routes for the LightRAG API.

Manages the ontology of a workspace: a concept class tree derived from entity
``class`` labels, cross-domain concept alignments maintained manually, atomic
concepts, and an AI extraction task that induces a new class tree from the
current graph entities.

Single-worker constraint: alignments, atomic concepts and extraction results
live in a process-level store keyed by workspace (mirroring the case registry
and member store of the law-case-workbench change). Multi-worker deployments
see divergent ontology data per worker — documented in the change proposal,
deployment docs must pin a single worker.
"""

import asyncio
import json
import re
import time
import traceback
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi import params  # noqa: F401 — isinstance target for direct-call fallback
from pydantic import BaseModel, Field, field_validator

from lightrag.utils import logger
from lightrag.api.utils_api import get_combined_auth_dependency, internal_server_error
from lightrag.api.workspace_registry import (
    InvalidWorkspaceError,
    WORKSPACE_HEADER,
    resolve_workspace,
    workspace_rejection,
)

_MAX_ENTITY_PROMPT_CHARS = 12000


def _require_nonempty(value: str, what: str) -> str:
    """Strip and reject blank names with a caller-usable message."""
    stripped = value.strip() if isinstance(value, str) else ""
    if not stripped:
        raise ValueError(f"{what} cannot be empty")
    return stripped


@dataclass
class OntologyStore:
    """Process-level ontology state for one workspace."""

    alignments: list[dict] = field(default_factory=list)
    concepts: list[str] = field(default_factory=list)
    extracted_tree: list[dict] | None = None
    tasks: dict[str, dict] = field(default_factory=dict)


_STORES: dict[str, OntologyStore] = {}


def _store_for(rag) -> OntologyStore:
    """Return (creating) the ontology store for the rag's workspace."""
    workspace = getattr(rag, "workspace", "") or ""
    store = _STORES.get(workspace)
    if store is None:
        store = OntologyStore()
        _STORES[workspace] = store
    return store


def _reset_stores_for_tests() -> None:
    """Drop every workspace's store (tests only)."""
    _STORES.clear()


class OntologyAlignments(BaseModel):
    """Request body for POST /ontology/alignments (manual mapping)."""

    concept_a: str = Field(..., min_length=1, examples=["商业银行"])
    concept_b: str = Field(..., min_length=1, examples=["商业银行体系"])

    @field_validator("concept_a", "concept_b", mode="after")
    @classmethod
    def validate_names(cls, value: str) -> str:
        return _require_nonempty(value, "Concept name")


class ConceptCreateRequest(BaseModel):
    """Request body for POST /ontology/concepts."""

    name: str = Field(..., min_length=1, examples=["存款利率"])

    @field_validator("name", mode="after")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return _require_nonempty(value, "Concept name")


def _class_of(node_data: dict) -> str | None:
    """Entity class label from a graph node, or None when unlabeled.

    Only nodes carrying a non-empty ``class`` label participate in the class
    tree; entities without one are not counted.
    """
    raw = node_data.get("class")
    if isinstance(raw, str):
        stripped = raw.strip()
        return stripped or None
    return None


def _build_tree(labels: dict[str, str]) -> list[dict]:
    """Build the class tree from {entity_name: class label} pairs.

    Labels are hierarchical (``domain/category``); every node along an
    entity's path counts that entity, so a parent's count is the entities
    beneath it. Nodes are ordered by count (desc), then label.
    """
    root_node: dict = {"label": "", "count": 0, "children": {}}

    def ensure(node: dict, label: str) -> dict:
        child = node["children"].get(label)
        if child is None:
            child = {"label": label, "count": 0, "children": {}}
            node["children"][label] = child
        return child

    for class_label in labels.values():
        parts = [p.strip() for p in class_label.split("/") if p.strip()]
        if not parts:
            continue
        node = root_node
        node["count"] += 1
        for part in parts:
            node = ensure(node, part)
            node["count"] += 1

    def serialize(node: dict) -> list[dict]:
        return [
            {
                "label": label,
                "count": child["count"],
                "children": serialize(child),
            }
            for label, child in sorted(
                node["children"].items(), key=lambda kv: (-kv[1]["count"], kv[0])
            )
        ]

    return serialize(root_node)


async def _entity_class_labels(rag) -> tuple[dict[str, str], int]:
    """Read every entity's class label from the graph.

    Returns (labels, total_entities); labels only hold entities that carry a
    class label.
    """
    graph = rag.chunk_entity_relation_graph
    labels = await graph.get_all_labels()
    if not labels:
        return {}, 0
    nodes = await graph.get_nodes_batch(labels)
    classed: dict[str, str] = {}
    for name in labels:
        cls = _class_of(nodes.get(name, {}))
        if cls is not None:
            classed[name] = cls
    return classed, len(labels)


async def _graph_distance(graph, a: str, b: str) -> int | None:
    """Shortest undirected hop distance between two entities, or None."""
    if a == b:
        return 0
    if not await graph.has_node(a) or not await graph.has_node(b):
        return None
    frontier = {a}
    visited = {a}
    hops = 0
    while frontier:
        hops += 1
        neighbors: set[str] = set()
        for node in frontier:
            edges = await graph.get_node_edges(node) or []
            for src, tgt in edges:
                for other in (tgt, src):
                    if other == node:
                        continue
                    neighbors.add(other)
        neighbors -= visited
        if b in neighbors:
            return hops
        visited |= neighbors
        frontier = neighbors
    return None


async def _alignment_similarity(rag, a: str, b: str) -> tuple[float, str]:
    """Similarity at establishment time: graph distance first (1/(1+hops)).

    Vector similarity would need the embedding func; graph distance is
    available on every backend and enough for a manual mapping. Disconnected
    or missing entities score 0.0 with method ``unconnected``.
    """
    distance = await _graph_distance(rag.chunk_entity_relation_graph, a, b)
    if distance is None:
        return 0.0, "unconnected"
    return round(1 / (1 + distance), 4), f"graph-distance-{distance}"


def _parse_llm_json(text: str) -> dict:
    """Parse the LLM output as JSON, tolerating fenced code blocks."""
    payload = text.strip()
    if payload.startswith("```"):
        payload = payload.split("\n", 1)[1] if "\n" in payload else ""
        payload = payload.rsplit("```", 1)[0]
    start, end = payload.find("{"), payload.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("LLM output contains no JSON object")
    return json.loads(payload[start : end + 1])


def _validate_extracted_tree(payload: dict) -> tuple[list[dict], list[str]]:
    """Validate the extraction output's shape; raise when incomplete.

    The tree and concept list are validated BEFORE anything is stored, so a
    failed or partial LLM output can never half-apply.
    """
    tree = payload.get("class_tree")
    if not isinstance(tree, list) or not tree:
        raise ValueError("class_tree must be a non-empty list")
    atomic = payload.get("atomic_concepts")
    if not isinstance(atomic, list) or not all(
        isinstance(c, str) and c.strip() for c in atomic
    ):
        raise ValueError("atomic_concepts must be a non-empty list of names")

    def walk(node: Any) -> int:
        if not isinstance(node, dict) or "label" not in node:
            raise ValueError("every class_tree node needs a label")
        children = node.get("children", [])
        if not isinstance(children, list):
            raise ValueError("class_tree children must be a list")
        return 1 + sum(walk(c) for c in children)

    for node in tree:
        walk(node)
    return tree, [c.strip() for c in atomic]


def _build_extraction_prompt(labels: dict[str, str], nodes: dict[str, dict]) -> str:
    """Prompt listing the graph's entities (name, class, description)."""
    lines = []
    for name in sorted(labels):
        data = nodes.get(name, {})
        lines.append(
            f"- {name}: class={_class_of(data) or 'none'}; "
            f"description={(data.get('description') or '')[:200]}"
        )
    return (
        "Induce an ontology class tree and atomic concepts from these entities. "
        "Return strict JSON: "
        '{"class_tree": [{"label": str, "children": [...]}], '
        '"atomic_concepts": [str]}.\n\nEntities:\n'
        + "\n".join(lines)[:_MAX_ENTITY_PROMPT_CHARS]
    )


async def _run_extraction(rag, task_id: str) -> None:
    """Induce the class tree from current entities; apply on complete output only."""
    store = _store_for(rag)
    store.tasks[task_id]["status"] = "running"
    try:
        labels, _ = await _entity_class_labels(rag)
        graph = rag.chunk_entity_relation_graph
        nodes = {}
        if labels:
            nodes = await graph.get_nodes_batch(list(labels))
        llm = getattr(rag, "llm_model_func", None)
        if llm is None:
            raise ValueError("workspace has no LLM configured for ontology extraction")
        output = await llm(_build_extraction_prompt(labels, nodes))
        text = (
            output
            if isinstance(output, str)
            else getattr(output, "content", str(output))
        )
        tree, concepts = _validate_extracted_tree(_parse_llm_json(text))
        # Single assignment: the old tree is replaced only once the new one
        # validates in full. A raise above leaves the store untouched.
        store.extracted_tree = tree
        store.concepts = concepts
        store.tasks[task_id] = {
            **store.tasks[task_id],
            "status": "done",
            "class_count": len(tree),
        }
    except Exception as exc:  # noqa: BLE001 - logged and surfaced via task status
        logger.error(f"Ontology extraction task {task_id} failed: {exc}")
        logger.error("".join(traceback.format_exc().splitlines(True)[-20:]))
        store.tasks[task_id] = {
            **store.tasks[task_id],
            "status": "failed",
            "error": str(exc)[:500],
        }


def _start_extraction(rag) -> str:
    """Create an extraction task id and dispatch it in the background."""
    task_id = uuid.uuid4().hex[:12]
    _store_for(rag).tasks[task_id] = {"status": "pending"}
    asyncio.create_task(_run_extraction(rag, task_id))
    return task_id


def create_ontology_routes(rag, api_key: Optional[str] = None):
    """Build the ``/ontology`` router for one LightRAG instance."""
    router = APIRouter(tags=["ontology"])
    combined_auth = get_combined_auth_dependency(api_key)

    async def resolve_ontology_workspace_rag(request: Request) -> Any:
        """Resolve this request's rag for its workspace, once.

        The workspace comes from the ``LIGHTRAG-WORKSPACE`` header, resolved
        fail-closed (an illegal name is a 400), and the registry mounted on
        ``app.state`` supplies the workspace's rag through ``get_or_create`` —
        the same resolution the query / graph / document routers perform, so
        ``/ontology/*`` sees the case graph of the workspace it is asked
        about, not always the default workspace's. Without a registry the
        factory rag serves every request: the previous behavior.
        """
        try:
            workspace = resolve_workspace(
                request.headers.get(WORKSPACE_HEADER), getattr(rag, "workspace", "")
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

    def _adopt_ontology_workspace_rag(resolved: Any) -> Any:
        """Normalize a handler's ``workspace_rag`` parameter.

        Through FastAPI the parameter is the resolved rag. A DIRECT call of
        the endpoint function (test rigs resolve no dependencies) leaves the
        ``Depends`` default in place, and that call is served the factory rag.
        """
        if isinstance(resolved, params.Depends):
            return rag
        return resolved

    @router.get("/ontology/classes", dependencies=[Depends(combined_auth)])
    async def get_class_tree(
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """Return the ontology class tree.

        When an AI extraction has completed, its induced tree is authoritative.
        Otherwise the tree aggregates the ``class`` labels of current graph
        entities; entities without a class label are not counted.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            store = _store_for(rag)
            if store.extracted_tree is not None:
                return {
                    "class_tree": store.extracted_tree,
                    "source": "extracted",
                    "entities_with_class": None,
                }
            labels, total = await _entity_class_labels(rag)
            return {
                "class_tree": _build_tree(labels),
                "source": "aggregated",
                "entities_with_class": len(labels),
                "total_entities": total,
            }
        except Exception as e:
            logger.error(f"Error getting ontology class tree: {e}")
            raise internal_server_error(e)

    @router.get("/ontology/alignments", dependencies=[Depends(combined_auth)])
    async def list_alignments(
        limit: int = Query(100, ge=1, le=1000, description="Maximum alignments"),
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """List established concept alignments (A ≈ B) with similarity scores.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            alignments = _store_for(rag).alignments
            return {
                "alignments": alignments[:limit],
                "total": len(alignments),
            }
        except Exception as e:
            logger.error(f"Error listing ontology alignments: {e}")
            raise internal_server_error(e)

    @router.post("/ontology/alignments", dependencies=[Depends(combined_auth)])
    async def create_alignment(
        request: OntologyAlignments,
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """
        Establish a manual concept alignment; similarity is computed and
        stored at creation time (graph distance: 1/(1+hops)).
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            store = _store_for(rag)
            pair = tuple(sorted((request.concept_a, request.concept_b)))
            if any(tuple(sorted((a["concept_a"], a["concept_b"]))) == pair for a in store.alignments):
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"Alignment between '{pair[0]}' and '{pair[1]}' "
                        "already exists"
                    ),
                )
            similarity, method = await _alignment_similarity(rag, *pair)
            alignment = {
                "id": uuid.uuid4().hex[:12],
                "concept_a": pair[0],
                "concept_b": pair[1],
                "similarity": similarity,
                "similarity_method": method,
                "created_at": time.time(),
            }
            store.alignments.append(alignment)
            return {
                "status": "success",
                "message": (
                    f"Alignment established between '{pair[0]}' and "
                    f"'{pair[1]}' (similarity {similarity}, {method})"
                ),
                "data": alignment,
            }
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error creating ontology alignment: {e}")
            raise internal_server_error(e)

    @router.post("/ontology/extract", dependencies=[Depends(combined_auth)])
    async def trigger_extraction(
        force: bool = Query(False, description="Re-run even when a previous task is running"),
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """
        Trigger the AI ontology extraction task (async).

        The task induces the class tree and atomic concepts from current
        entities and applies them only on complete, valid output. A failed
        task leaves the existing tree and alignments untouched and can be
        triggered again.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            store = _store_for(rag)
            running = [
                tid
                for tid, task in store.tasks.items()
                if task.get("status") in ("pending", "running")
            ]
            if running and not force:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"Ontology extraction already in progress "
                        f"({', '.join(running)}); retry with force=true"
                    ),
                )
            task_id = _start_extraction(rag)
            return {
                "status": "accepted",
                "message": "Ontology extraction triggered",
                "data": {"task_id": task_id, "status": "pending"},
            }
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error triggering ontology extraction: {e}")
            raise internal_server_error(e)

    @router.get("/ontology/export", dependencies=[Depends(combined_auth)])
    async def export_ontology(
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """
        Download the ontology as a JSON artifact: class tree + alignments +
        atomic concepts.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            store = _store_for(rag)
            labels, total = await _entity_class_labels(rag)
            document = {
                "workspace": getattr(rag, "workspace", "") or "",
                "class_tree": store.extracted_tree
                or _build_tree(labels),
                "tree_source": "extracted" if store.extracted_tree is not None else "aggregated",
                "entities_with_class": len(labels),
                "total_entities": total,
                "alignments": store.alignments,
                "atomic_concepts": store.concepts,
                "exported_at": time.time(),
            }
            filename = (
                "ontology-"
                + re.sub(r"[^A-Za-z0-9_.-]+", "_", document["workspace"] or "default")
                + ".json"
            )
            return Response(
                content=json.dumps(document, ensure_ascii=False, indent=2),
                media_type="application/json",
                headers={"Content-Disposition": f'attachment; filename="{filename}"'},
            )
        except Exception as e:
            logger.error(f"Error exporting ontology: {e}")
            raise internal_server_error(e)

    @router.get("/ontology/concepts", dependencies=[Depends(combined_auth)])
    async def list_concepts(
        limit: int = Query(100, ge=1, le=1000, description="Maximum concepts"),
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """
        List atomic concept labels.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            concepts = _store_for(rag).concepts
            return {"concepts": concepts[:limit], "total": len(concepts)}
        except Exception as e:
            logger.error(f"Error listing ontology concepts: {e}")
            raise internal_server_error(e)

    @router.post("/ontology/concepts", dependencies=[Depends(combined_auth)])
    async def add_concept(
        request: ConceptCreateRequest,
        workspace_rag: Any = Depends(resolve_ontology_workspace_rag),
    ):
        """
        Add an atomic concept; a duplicate name returns 409.
        """
        rag = _adopt_ontology_workspace_rag(workspace_rag)
        try:
            store = _store_for(rag)
            if request.name in store.concepts:
                raise HTTPException(
                    status_code=409,
                    detail=f"Concept '{request.name}' already exists",
                )
            store.concepts.append(request.name)
            return {
                "status": "success",
                "message": f"Concept '{request.name}' added",
                "data": {"name": request.name},
            }
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error adding ontology concept: {e}")
            raise internal_server_error(e)

    return router
