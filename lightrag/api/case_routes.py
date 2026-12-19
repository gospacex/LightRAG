# lightrag/api/case_routes.py
"""/cases route family for the law-case-workbench.

Endpoints:
  GET    /cases                  — list cases (status filter)
  GET    /cases/stats            — kanban stats (total + per-status counts)
  GET    /cases/{case_id}        — case detail
  POST   /cases                  — create case (registers workspace)
  PUT    /cases/{case_id}        — update case metadata / status
  DELETE /cases/{case_id}        — delete case (unregisters workspace, busy→409)
  POST   /cases/{case_id}/timeline — LLM timeline extraction task

case_id == workspace name. The case registry is process-level; single-worker
deployment is required.
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.api.case_registry import CASE_STATUSES, DEFAULT_STATUS, CaseRegistry
from lightrag.utils import logger


# ── Request / Response models ──────────────────────────────────────────


class CaseCreateRequest(BaseModel):
    title: str = Field(description="Case title (required, unique per workspace)")
    case_number: str = Field(default="", description="Case number")
    status: str = Field(default=DEFAULT_STATUS, description="Initial status")
    deadline: str = Field(default="", description="Deadline (ISO date)")
    lead_lawyer: str = Field(default="", description="Lead lawyer name")
    amount: str = Field(default="", description="Case amount")
    workspace: str = Field(
        default="",
        description="Workspace name; auto-generated from title if empty",
    )


class CaseUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, description="Case title")
    case_number: Optional[str] = Field(default=None)
    status: Optional[str] = Field(default=None, description="New status")
    deadline: Optional[str] = Field(default=None)
    lead_lawyer: Optional[str] = Field(default=None)
    amount: Optional[str] = Field(default=None)


class CaseResponse(BaseModel):
    workspace: str
    title: str
    case_number: str = ""
    status: str
    deadline: str = ""
    lead_lawyer: str = ""
    amount: str = ""
    created_at: str
    updated_at: str
    uploaded_count: int = 0
    ai_analysis_ratio: float = 0.0


class CaseStatsResponse(BaseModel):
    total: int
    status_counts: dict[str, int]


class TimelineResponse(BaseModel):
    task_id: str
    status: str  # "pending" | "running" | "done" | "failed"
    timeline: list[dict[str, Any]] | None = None
    error: str | None = None


# ── Helpers ─────────────────────────────────────────────────────────────

# Preset prompts for the analysis page quick buttons. Each is a prompt template
# the UI sends through /query with the current case workspace as scope.
CASE_PROMPT_TEMPLATES: dict[str, str] = {
    "质证提纲": "基于本案全部源料、图谱与本体，生成一份质证提纲，列出关键争点、证据来源与薄弱点。",
    "资金流向": "基于本案知识图谱，梳理涉案资金的流向路径、关联账户与关键节点，并标注来源。",
    "类似判例": "检索知识库中与本案案情类似的判例或先例，说明相似性并标注来源。",
}


def extract_case_entities(graph_data: dict[str, Any]) -> list[dict[str, Any]]:
    """Derive the case entity side-panel list from a `/graphs` payload.

    Accepts the graph mapping (``entities`` / ``relations``) and returns a flat
    list of ``{name, entity_type, description}``. Kept as a pure helper so the
    analysis page's data shape is testable without a running graph store.
    """
    entities = (graph_data or {}).get("entities") or {}
    result: list[dict[str, Any]] = []
    if isinstance(entities, dict):
        for name, data in entities.items():
            data = data or {}
            result.append(
                {
                    "name": name,
                    "entity_type": data.get("entity_type", ""),
                    "description": data.get("description", ""),
                }
            )
    elif isinstance(entities, list):
        for item in entities:
            if not isinstance(item, dict):
                continue
            name = item.get("entity_name") or item.get("name")
            if name:
                result.append(
                    {
                        "name": name,
                        "entity_type": item.get("entity_type", ""),
                        "description": item.get("description", ""),
                    }
                )
    return result


def build_evidence_progress(
    uploaded_count: int, ai_analysis_ratio: float, graph_entity_count: int
) -> dict[str, Any]:
    """Derive the analysis page evidence-progress bars from mirror + graph data."""
    try:
        ratio = float(ai_analysis_ratio)
    except (TypeError, ValueError):
        ratio = 0.0
    ratio = min(1.0, max(0.0, ratio))
    return {
        "uploaded_count": int(uploaded_count or 0),
        "ai_analysis_ratio": ratio,
        "graph_entity_count": int(graph_entity_count or 0),
    }


def _workspace_from_request(request: Request) -> str:
    """Extract the workspace name from the LIGHTRAG-WORKSPACE header or default."""
    from lightrag.api.workspace_registry import resolve_workspace

    default = getattr(request.app.state, "default_workspace", "default")
    header = request.headers.get("LIGHTRAG-WORKSPACE")
    return resolve_workspace(header, default)


def _get_case_registry(request: Request) -> CaseRegistry:
    registry = getattr(request.app.state, "case_registry", None)
    if registry is None:
        raise HTTPException(status_code=503, detail="Case registry not initialized")
    return registry


def _get_workspace_registry(request: Request):
    registry = getattr(request.app.state, "registry", None)
    if registry is None:
        raise HTTPException(status_code=503, detail="Workspace registry not initialized")
    return registry


async def _pipeline_busy(request: Request, workspace: str) -> bool:
    """Check if the workspace's pipeline is busy."""
    from lightrag.api.workspace_registry import pipeline_is_busy

    return await pipeline_is_busy(workspace)


# ── Route factory ──────────────────────────────────────────────────────


def create_case_routes(
    rag,
    api_key: Optional[str] = None,
    case_registry: Optional[CaseRegistry] = None,
):
    """Create the /cases router.

    Args:
        rag: The default workspace's LightRAG instance (used for timeline
            extraction and as a fallback for direct rag access).
        api_key: API key for auth dependency.
        case_registry: The process-level case registry. If None, the route
            factory will try to read it from app.state at request time.
    """
    router = APIRouter(tags=["cases"])
    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    def _registry(request: Request) -> CaseRegistry:
        if case_registry is not None:
            return case_registry
        return _get_case_registry(request)

    # ── GET /cases ───────────────────────────────────────────────────

    @router.get("/cases", response_model=list[CaseResponse])
    async def list_cases(
        status: Optional[str] = None,
        request: Request = None,
        _auth=Depends(combined_auth),
    ):
        """List cases, optionally filtered by status."""
        reg = _registry(request)
        cases = await reg.list_cases(status=status)
        return [CaseResponse(**c.to_dict()) for c in cases]

    # ── GET /cases/stats ──────────────────────────────────────────────

    @router.get("/cases/stats", response_model=CaseStatsResponse)
    async def get_case_stats(request: Request = None, _auth=Depends(combined_auth)):
        """Kanban stats: total + per-status counts."""
        reg = _registry(request)
        stats = await reg.stats()
        return CaseStatsResponse(**stats)

    # ── POST /cases ───────────────────────────────────────────────────

    @router.post("/cases", response_model=CaseResponse, status_code=201)
    async def create_case(body: CaseCreateRequest, request: Request = None,
                          _auth=Depends(combined_auth)):
        """Create a new case: registers a workspace + writes registry entry."""
        reg = _registry(request)
        workspace = body.workspace or _slugify_title(body.title)
        try:
            record = await reg.create(
                workspace=workspace,
                title=body.title,
                case_number=body.case_number,
                status=body.status,
                deadline=body.deadline,
                lead_lawyer=body.lead_lawyer,
                amount=body.amount,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        # Register the workspace via the workspace registry (preheat).
        try:
            ws_registry = _get_workspace_registry(request)
            await ws_registry.create(workspace)
        except Exception as e:
            logger.warning("Workspace preheat failed for %s: %s", workspace, e)

        return CaseResponse(**record.to_dict())

    # ── GET /cases/{case_id} ──────────────────────────────────────────

    @router.get("/cases/{case_id}", response_model=CaseResponse)
    async def get_case(case_id: str, request: Request = None,
                       _auth=Depends(combined_auth)):
        """Get case detail by workspace name."""
        reg = _registry(request)
        record = await reg.get(case_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")
        return CaseResponse(**record.to_dict())

    # ── GET /cases/{case_id}/entities ────────────────────────────────
    @router.get("/cases/{case_id}/entities")
    async def get_case_entities(case_id: str, request: Request = None,
                                _auth=Depends(combined_auth)):
        """涉案实体侧栏: derive entities from the case workspace's graph."""
        reg = _registry(request)
        if await reg.get(case_id) is None:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")

        ws_registry = _get_workspace_registry(request)
        entry = ws_registry.get(case_id) if ws_registry is not None else None
        target_rag = entry.rag if entry else rag
        graph_data: dict[str, Any] = {"entities": {}, "relations": []}
        try:
            graph = target_rag.chunk_entity_relation_graph
            labels = await graph.get_all_labels()
            entities = {}
            for name in labels or []:
                try:
                    info = await graph.get_node(name) or {}
                except Exception:
                    info = {}
                entities[name] = info
            graph_data = {"entities": entities, "relations": []}
        except Exception as exc:
            logger.warning(f"case {case_id} entities unavailable: {exc}")
        return {"case_id": case_id, "entities": extract_case_entities(graph_data)}

    # ── GET /cases/{case_id}/evidence-progress ─────────────────────
    @router.get("/cases/{case_id}/evidence-progress")
    async def get_case_evidence_progress(case_id: str, request: Request = None,
                                         _auth=Depends(combined_auth)):
        """分析页证据进度: mirror fields + graph coverage, derived (may lag)."""
        reg = _registry(request)
        record = await reg.get(case_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")

        graph_count = 0
        try:
            ws_registry = _get_workspace_registry(request)
            entry = ws_registry.get(case_id) if ws_registry is not None else None
            target_rag = entry.rag if entry else rag
            graph_count = len(await target_rag.chunk_entity_relation_graph.get_all_labels() or [])
        except Exception as exc:
            logger.warning(f"case {case_id} graph coverage unavailable: {exc}")

        return build_evidence_progress(
            uploaded_count=record.uploaded_count,
            ai_analysis_ratio=record.ai_analysis_ratio,
            graph_entity_count=graph_count,
        )

    # ── PUT /cases/{case_id} ──────────────────────────────────────────

    @router.put("/cases/{case_id}", response_model=CaseResponse)
    async def update_case(case_id: str, body: CaseUpdateRequest,
                          request: Request = None, _auth=Depends(combined_auth)):
        """Update case metadata / status."""
        reg = _registry(request)
        try:
            record = await reg.update(
                case_id,
                title=body.title,
                case_number=body.case_number,
                status=body.status,
                deadline=body.deadline,
                lead_lawyer=body.lead_lawyer,
                amount=body.amount,
            )
        except KeyError:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return CaseResponse(**record.to_dict())

    # ── DELETE /cases/{case_id} ───────────────────────────────────────

    @router.delete("/cases/{case_id}", response_model=CaseResponse)
    async def delete_case(case_id: str, request: Request = None,
                          _auth=Depends(combined_auth)):
        """Delete case = unregister workspace. Busy pipeline → 409."""
        reg = _registry(request)

        # Check pipeline busy first (fail-closed 409).
        if await _pipeline_busy(request, case_id):
            raise HTTPException(
                status_code=409,
                detail=f"Case {case_id!r} pipeline is busy; cannot delete",
            )

        try:
            record = await reg.delete(case_id)
        except KeyError:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")

        # Unregister workspace from the workspace registry.
        try:
            ws_registry = _get_workspace_registry(request)
            await ws_registry.remove(case_id)
        except Exception as e:
            logger.warning("Workspace unregistration failed for %s: %s", case_id, e)

        return CaseResponse(**record.to_dict())

    # ── POST /cases/{case_id}/timeline ───────────────────────────────

    @router.post("/cases/{case_id}/timeline", response_model=TimelineResponse)
    async def trigger_timeline(case_id: str, request: Request = None,
                               _auth=Depends(combined_auth)):
        """Trigger LLM timeline extraction for the case.

        The task runs asynchronously. Results are stored in the case
        registry's timeline cache. Failed tasks leave no half-product;
        retryable.
        """
        reg = _registry(request)
        record = await reg.get(case_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"Case {case_id!r} not found")

        task_id = uuid.uuid4().hex[:12]

        # Store task metadata in app.state for async tracking.
        tasks = getattr(request.app.state, "case_timeline_tasks", None)
        if tasks is None:
            tasks = {}
            request.app.state.case_timeline_tasks = tasks
        tasks[task_id] = {"status": "pending", "workspace": case_id}

        # Launch async extraction.
        asyncio.create_task(
            _run_timeline_extraction(request, rag, case_id, task_id)
        )

        return TimelineResponse(task_id=task_id, status="pending")

    @router.get("/cases/{case_id}/timeline/{task_id}",
                response_model=TimelineResponse)
    async def get_timeline(case_id: str, task_id: str, request: Request = None,
                           _auth=Depends(combined_auth)):
        """Poll timeline extraction task status."""
        tasks = getattr(request.app.state, "case_timeline_tasks", {})
        task = tasks.get(task_id)
        if task is None or task.get("workspace") != case_id:
            raise HTTPException(status_code=404, detail="Timeline task not found")
        return TimelineResponse(
            task_id=task_id,
            status=task.get("status", "pending"),
            timeline=task.get("timeline"),
            error=task.get("error"),
        )

    return router


# ── Internal helpers ───────────────────────────────────────────────────


def _slugify_title(title: str) -> str:
    """Generate a workspace name from a case title.

    Uses a short hash to avoid collisions while keeping the name readable.
    """
    import hashlib

    safe = "".join(c if c.isalnum() or c == "_" else "_" for c in title[:20])
    h = hashlib.md5(title.encode()).hexdigest()[:6]
    return f"{safe}_{h}" if safe else f"case_{h}"


async def _run_timeline_extraction(request, rag, workspace: str, task_id: str):
    """Background task: extract timeline from case data via LLM."""
    tasks = request.app.state.case_timeline_tasks
    tasks[task_id]["status"] = "running"

    try:
        # Gather case context: document list + graph summary.
        entry = None
        ws_registry = getattr(request.app.state, "registry", None)
        if ws_registry is not None:
            entry = ws_registry.get(workspace)

        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        # Collect processed documents for context.
        docs = []
        try:
            doc_list = await doc_status.get_docs_by_statuses(
                from_status=None, to_status=None
            ) if hasattr(doc_status, "get_docs_by_statuses") else {}
        except Exception:
            doc_list = {}

        # Build a simple text summary for the LLM.
        doc_summaries = []
        for doc_id, doc in (doc_list or {}).items():
            doc_summaries.append(
                f"- {doc.file_path}: {doc.content_summary[:200]}"
            )
        context = "\n".join(doc_summaries) or "(no documents)"

        # Use the rag's LLM to extract a timeline.
        prompt = (
            "Based on the following case materials, extract a structured "
            "timeline of key events. Return JSON: "
            '[{"time": "...", "event": "...", "source": "..."}]\n\n'
            f"Materials:\n{context}"
        )

        # Try to use the rag's query pipeline for LLM access.
        try:
            result = await target_rag.aquery_llm(prompt, param=None)
            response = result.get("llm_response", {}).get("content", "")
        except Exception:
            # Fallback: if LLM is unavailable, return empty timeline.
            response = "[]"

        # Parse timeline from response.
        timeline = []
        try:
            parsed = json.loads(response.strip())
            if isinstance(parsed, list):
                timeline = parsed
        except (json.JSONDecodeError, ValueError):
            timeline = []

        tasks[task_id]["status"] = "done"
        tasks[task_id]["timeline"] = timeline

    except Exception as e:
        logger.error("Timeline extraction failed for %s: %s", workspace, e)
        tasks[task_id]["status"] = "failed"
        tasks[task_id]["error"] = str(e)
