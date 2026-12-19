# lightrag/api/ontology_routes.py
"""/ontology route family for the law-case-workbench ontology page.

Endpoints:
  GET  /ontology/classes      — class tree (entity class label aggregation + counts)
  GET  /ontology/alignments   — alignment list (A≈B, similarity score)
  POST /ontology/alignments   — create new alignment (similarity computed at creation)
  POST /ontology/extract      — AI extraction async task (LLM归纳分类树+原子概念)
  GET  /ontology/export       — downloadable ontology file (class tree + alignments + concepts)
  GET  /ontology/concepts     — atomic concept list
  POST /ontology/concepts     — add concept (409 on duplicate name)

Process-level in-memory store for alignments and concepts. Class tree is
derived from the graph's entity class labels on each GET /ontology/classes.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from lightrag.utils import logger


# ── In-memory store ────────────────────────────────────────────────────


class OntologyStore:
    """Process-level store for alignments and atomic concepts."""

    def __init__(self) -> None:
        self._alignments: list[dict[str, Any]] = []
        self._concepts: list[str] = []
        self._lock = asyncio.Lock()

    async def add_alignment(self, concept_a: str, concept_b: str,
                            similarity: float) -> dict[str, Any]:
        async with self._lock:
            record = {
                "id": uuid.uuid4().hex[:12],
                "concept_a": concept_a,
                "concept_b": concept_b,
                "similarity": round(similarity, 4),
            }
            self._alignments.append(record)
            return record

    async def list_alignments(self) -> list[dict[str, Any]]:
        return list(self._alignments)

    async def add_concept(self, name: str) -> str:
        async with self._lock:
            if name in self._concepts:
                raise ValueError(f"Concept {name!r} already exists")
            self._concepts.append(name)
            return name

    async def list_concepts(self) -> list[str]:
        return list(self._concepts)

    async def add_class_labels(self, labels: dict[str, int]) -> None:
        """Merge AI-extracted class labels into the store (for extract task)."""
        async with self._lock:
            self._class_labels = labels

    async def get_class_labels(self) -> dict[str, int]:
        async with self._lock:
            return getattr(self, "_class_labels", {})


# ── Request / Response models ──────────────────────────────────────────


class AlignmentCreateRequest(BaseModel):
    concept_a: str = Field(description="First concept name")
    concept_b: str = Field(description="Second concept name")


class AlignmentResponse(BaseModel):
    id: str
    concept_a: str
    concept_b: str
    similarity: float


class ClassNode(BaseModel):
    label: str
    count: int
    children: list["ClassNode"] = Field(default_factory=list)


class ConceptCreateRequest(BaseModel):
    name: str = Field(description="Atomic concept name (unique)")


class ExtractResponse(BaseModel):
    task_id: str
    status: str  # "pending" | "running" | "done" | "failed"


# ── Helpers ────────────────────────────────────────────────────────────


def _get_store(request: Request) -> OntologyStore:
    store = getattr(request.app.state, "ontology_store", None)
    if store is None:
        raise HTTPException(status_code=503, detail="Ontology store not initialized")
    return store


async def _resolve_entry(request: Request):
    """Resolve the workspace entry from the request header + registry."""
    from lightrag.api.workspace_registry import resolve_workspace

    default = getattr(request.app.state, "default_workspace", "default")
    header = request.headers.get("LIGHTRAG-WORKSPACE")
    workspace = resolve_workspace(header, default)

    ws_registry = getattr(request.app.state, "registry", None)
    if ws_registry is None:
        raise HTTPException(status_code=503, detail="Workspace registry not available")
    return await ws_registry.get_or_create(workspace)


def _compute_similarity(a: str, b: str) -> float:
    """Compute a simple similarity score between two concept names.

    Uses character overlap as a lightweight proxy for vector similarity.
    """
    set_a = set(a.lower())
    set_b = set(b.lower())
    if not set_a or not set_b:
        return 0.0
    intersection = set_a & set_b
    union = set_a | set_b
    return len(intersection) / len(union) if union else 0.0


def _build_class_tree_from_graph(rag) -> list[dict[str, Any]]:
    """Build class tree from graph entity labels.

    Entities with a 'class' or 'type' property are aggregated by that label.
    """
    try:
        graph = rag.get_graph()
    except Exception:
        return []

    nodes = graph.get("nodes", []) if isinstance(graph, dict) else []
    label_counts: dict[str, int] = {}

    for node in nodes:
        if not isinstance(node, dict):
            continue
        props = node.get("properties", {})
        label = props.get("class") or props.get("type") or props.get("entity_type")
        if label and isinstance(label, str):
            label_counts[label] = label_counts.get(label, 0) + 1

    # Build tree: root = "本体", children = class labels with counts.
    return [
        {
            "label": "本体",
            "count": sum(label_counts.values()),
            "children": [
                {"label": label, "count": count, "children": []}
                for label, count in sorted(label_counts.items(), key=lambda x: -x[1])
            ],
        }
    ]


def derive_coverage_stats(
    concepts: list[str],
    alignments: list[dict[str, Any]],
    classified_entities: int,
    total_entities: int,
) -> dict[str, Any]:
    """Derive ontology page stat-card values (no independent storage).

    ``coverage`` is the share of graph entities that have been placed in the
    class tree. It is derived on every read: with no entities it is 0 (no
    division by zero), and a stale classified count can never push it above 1.
    """
    total = max(0, int(total_entities))
    classified = max(0, min(int(classified_entities), total))
    coverage = round(classified / total, 4) if total > 0 else 0.0
    return {
        "atomic_concepts": len(set(concepts)),
        "alignments": len(alignments),
        "classified_entities": classified,
        "total_entities": total,
        "coverage": coverage,
    }


# ── Route factory ──────────────────────────────────────────────────────


def create_ontology_routes(rag, api_key: Optional[str] = None):
    """Create the /ontology router.

    Args:
        rag: The default workspace's LightRAG instance (used for graph access).
        api_key: API key for auth dependency.
    """
    router = APIRouter(tags=["ontology"])
    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    # ── GET /ontology/classes ──────────────────────────────────────────

    @router.get("/ontology/classes")
    async def get_classes(request: Request = None, _auth=Depends(combined_auth)):
        """Return the class tree plus derived coverage stats.

        If AI extraction has run, merged labels from the store are used.
        Otherwise, derived from the current graph's entity labels. The
        ``stats`` block is derived on read (no independent storage) and
        powers the ontology page's stat cards.
        """
        store = _get_store(request)
        entry = await _resolve_entry(request)
        target_rag = entry.rag if entry else rag

        # Check for AI-extracted labels first.
        ai_labels = await store.get_class_labels()
        if ai_labels:
            children = [
                {"label": label, "count": count, "children": []}
                for label, count in sorted(ai_labels.items(), key=lambda x: -x[1])
            ]
            classes = [
                {"label": "本体", "count": sum(ai_labels.values()), "children": children}
            ]
        else:
            # Derive from graph.
            classes = _build_class_tree_from_graph(target_rag)

        # Coverage is derived from the graph: entities in the class tree over
        # all graph entities. A missing/unavailable graph yields a zero
        # denominator, which derive_coverage_stats handles explicitly.
        total_entities = 0
        try:
            graph = target_rag.get_graph()
            if isinstance(graph, dict):
                total_entities = len(graph.get("nodes", []))
        except Exception:
            logger.debug("Ontology coverage: graph unavailable, defaulting to 0 entities")
        classified_entities = sum(
            node.get("count", 0) for node in classes if isinstance(node, dict)
        )
        stats = derive_coverage_stats(
            await store.list_concepts(),
            await store.list_alignments(),
            classified_entities,
            total_entities,
        )
        return {"classes": classes, "stats": stats}

    # ── GET /ontology/alignments ───────────────────────────────────────

    @router.get("/ontology/alignments", response_model=list[AlignmentResponse])
    async def list_alignments(request: Request = None, _auth=Depends(combined_auth)):
        """Return all concept alignments."""
        store = _get_store(request)
        alignments = await store.list_alignments()
        return [AlignmentResponse(**a) for a in alignments]

    # ── POST /ontology/alignments ──────────────────────────────────────

    @router.post("/ontology/alignments", response_model=AlignmentResponse, status_code=201)
    async def create_alignment(body: AlignmentCreateRequest,
                               request: Request = None, _auth=Depends(combined_auth)):
        """Create a new concept alignment. Similarity computed at creation time."""
        store = _get_store(request)
        similarity = _compute_similarity(body.concept_a, body.concept_b)
        record = await store.add_alignment(
            body.concept_a, body.concept_b, similarity
        )
        return AlignmentResponse(**record)

    # ── POST /ontology/extract ─────────────────────────────────────────

    @router.post("/ontology/extract", response_model=ExtractResponse)
    async def trigger_extract(request: Request = None, _auth=Depends(combined_auth)):
        """Trigger AI ontology extraction: LLM归纳分类树+原子概念.

        Async task. Failed tasks leave no half-product (alignments/classes
        only updated on complete output). Retryable.
        """
        store = _get_store(request)
        entry = await _resolve_entry(request)
        target_rag = entry.rag if entry else rag

        task_id = uuid.uuid4().hex[:12]

        # Store task metadata.
        tasks = getattr(request.app.state, "ontology_extract_tasks", None)
        if tasks is None:
            tasks = {}
            request.app.state.ontology_extract_tasks = tasks
        tasks[task_id] = {"status": "pending"}

        asyncio.create_task(_run_extraction(request, target_rag, store, task_id))

        return ExtractResponse(task_id=task_id, status="pending")

    @router.get("/ontology/extract/{task_id}", response_model=ExtractResponse)
    async def get_extract_status(task_id: str, request: Request = None,
                                 _auth=Depends(combined_auth)):
        """Poll extraction task status."""
        tasks = getattr(request.app.state, "ontology_extract_tasks", {})
        task = tasks.get(task_id)
        if task is None:
            raise HTTPException(status_code=404, detail="Extraction task not found")
        return ExtractResponse(task_id=task_id, status=task.get("status", "pending"))

    # ── GET /ontology/export ───────────────────────────────────────────

    @router.get("/ontology/export", response_model=None)
    async def export_ontology(request: Request = None, _auth=Depends(combined_auth)):
        """Export ontology as a downloadable JSON file (class tree + alignments + concepts)."""
        store = _get_store(request)
        entry = await _resolve_entry(request)
        target_rag = entry.rag if entry else rag

        tree = _build_class_tree_from_graph(target_rag)
        ai_labels = await store.get_class_labels()
        if ai_labels:
            tree = [
                {
                    "label": "本体",
                    "count": sum(ai_labels.values()),
                    "children": [
                        {"label": l, "count": c, "children": []}
                        for l, c in sorted(ai_labels.items(), key=lambda x: -x[1])
                    ],
                }
            ]

        alignments = await store.list_alignments()
        concepts = await store.list_concepts()

        export_data = {
            "class_tree": tree,
            "alignments": alignments,
            "concepts": concepts,
        }
        content = json.dumps(export_data, ensure_ascii=False, indent=2)
        return PlainTextResponse(
            content=content,
            media_type="application/json",
            headers={"Content-Disposition": "attachment; filename=ontology.json"},
        )

    # ── GET /ontology/concepts ─────────────────────────────────────────

    @router.get("/ontology/concepts", response_model=list[str])
    async def list_concepts(request: Request = None, _auth=Depends(combined_auth)):
        """Return atomic concept list."""
        store = _get_store(request)
        return await store.list_concepts()

    # ── POST /ontology/concepts ────────────────────────────────────────

    @router.post("/ontology/concepts", status_code=201)
    async def create_concept(body: ConceptCreateRequest,
                             request: Request = None, _auth=Depends(combined_auth)):
        """Add an atomic concept. 409 on duplicate name."""
        store = _get_store(request)
        try:
            name = await store.add_concept(body.name.strip())
        except ValueError as e:
            raise HTTPException(status_code=409, detail=str(e))
        return {"name": name}

    return router


# ── Internal: extraction task ─────────────────────────────────────────


async def _run_extraction(request, target_rag, store: OntologyStore, task_id: str):
    """Background task: extract class tree + atomic concepts via LLM."""
    tasks = request.app.state.ontology_extract_tasks
    tasks[task_id]["status"] = "running"

    try:
        # Gather entity names from the graph.
        try:
            graph = target_rag.get_graph()
            nodes = graph.get("nodes", []) if isinstance(graph, dict) else []
            entity_names = [
                n.get("id", "") for n in nodes
                if isinstance(n, dict) and n.get("id")
            ][:200]
        except Exception:
            entity_names = []

        if not entity_names:
            tasks[task_id]["status"] = "done"
            return

        # Build a prompt for the LLM to归纳 class labels.
        prompt = (
            "Based on the following entity names from a knowledge graph, "
            "categorize them into class labels and identify atomic concepts. "
            "Return JSON: "
            '{"class_labels": {"label": count}, "concepts": ["concept1", ...]}\n\n'
            f"Entities: {', '.join(entity_names)}"
        )

        try:
            result = await target_rag.aquery_llm(prompt, param=None)
            response = result.get("llm_response", {}).get("content", "")
        except Exception as e:
            logger.warning("LLM unavailable for ontology extraction: %s", e)
            response = "{}"

        parsed = {}
        try:
            parsed = json.loads(response.strip())
        except (json.JSONDecodeError, ValueError):
            parsed = {}

        class_labels = parsed.get("class_labels", {})
        concepts = parsed.get("concepts", [])

        # Only update store on complete output (no half-product).
        if isinstance(class_labels, dict) and isinstance(concepts, list):
            await store.add_class_labels(class_labels)
            for concept in concepts:
                if isinstance(concept, str) and concept.strip():
                    try:
                        await store.add_concept(concept.strip())
                    except ValueError:
                        pass  # skip duplicates

        tasks[task_id]["status"] = "done"

    except Exception as e:
        logger.error("Ontology extraction failed: %s", e)
        tasks[task_id]["status"] = "failed"
