"""``/cases`` routes for the law-case-workbench (Task 2 of the change).

Eight endpoints over the process-level case registry (``case_registry.py``,
Task 1): list with status filter, stats aggregation, detail, human status
edits, create (title required -> workspace preheat -> registry record) and
delete (= workspace unregistration, pipeline-busy refusal keeps the data).
The archive pair (``POST .../archive`` / ``POST .../archive/restore``) moves
a case in and out of the ``已归档`` lane: idempotent on archive, never
busy-refused, restore returns to the archived-from lane. A ninth operation,
the LLM timeline extraction task, rides the same family.

The case id IS the workspace name, so every ``/cases/{case_id}`` route passes
the path segment straight to the registry; the workspace instance behind a
case comes from the Wave 1 workspace registry the server mounts on
``app.state.registry`` (lazily resolved per request, like the graph routes).

Error mapping (the registry contract): ``InvalidCaseError`` -> 400,
``CaseNotFoundError`` -> 404, ``CaseConflictError`` -> 409,
``WorkspaceBusyError`` -> 409 (deletion refused while the workspace's
pipeline is busy; data retained, retryable once idle). Timeline task
failures map to 500 and leave NOTHING stored: no half-baked timeline is
ever produced, and the next call re-runs the whole extraction.

Known v1 limitation: timeline results are kept in this router's process-level
store (one successful result per case, replaced by the next success), so
like the registry itself they require the single-worker deployment the
change's deployment doc states; there is yet no GET endpoint to read them
back through the API.
"""

from __future__ import annotations

import json
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from lightrag.api.case_registry import (
    CASE_STATUSES,
    CaseConflictError,
    CaseNotFoundError,
    CaseRegistry,
    InvalidCaseError,
)
from lightrag.api.utils_api import get_combined_auth_dependency, internal_server_error
from lightrag.api.workspace_registry import WorkspaceBusyError
from lightrag.utils import logger

# Timeline source material is capped so one oversized graph never turns the
# LLM prompt into a context-length failure; the extraction is a summary task.
_MATERIAL_NODE_LIMIT = 200
_MATERIAL_EDGE_LIMIT = 200

_TIMELINE_PROMPT = """你是案件时间线抽取助手。请从下面的案件材料中抽取关键时间节点，输出严格 JSON。
要求：
- 只输出 JSON，格式为 {{"timeline": [{{"time": "时间", "event": "事件描述", "source": "来源引用"}}]}}
- 时间尽量精确到日；无法确定时留空字符串
- 事件按时间先后排序；来源引用写明出自哪份材料或图谱事实
- 材料中没有任何时间信息时输出 {{"timeline": []}}

案件标题：{title}
案件材料：
{material}
"""
# The example JSON above is escaped ({{ }}) because .format() would otherwise
# read its braces as replacement fields and KeyError on '"timeline"'.


class CaseCreateRequest(BaseModel):
    """Create payload: the case id (the workspace name) and the required title."""

    case_id: str = Field(..., description="案件 id，即 workspace 名")
    title: str = Field(..., description="案件标题（必填非空）")
    case_number: str = ""
    status: str = CASE_STATUSES[0]
    deadline: str = ""
    lead_lawyer: str = ""
    amount: str = ""

    @field_validator("case_id", "title", mode="after")
    @classmethod
    def _require_nonempty(cls, value: str) -> str:
        stripped = value.strip() if value else ""
        if not stripped:
            raise ValueError("must not be empty")
        return stripped


class CaseUpdateRequest(BaseModel):
    """Edit payload: only the fields present are changed (status is human-set)."""

    title: str | None = None
    case_number: str | None = None
    status: str | None = None
    deadline: str | None = None
    lead_lawyer: str | None = None
    amount: str | None = None

    @field_validator("title", mode="after")
    @classmethod
    def _title_not_blank(cls, value: str | None) -> str | None:
        if value is None:
            return value
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be empty")
        return stripped


def _case_exception_to_http(exc: Exception) -> HTTPException:
    """Map a registry exception to the HTTP status the contract fixes.

    ``InvalidCaseError`` (a ValueError) covers bad names, blank titles and
    unknown statuses -> 400; ``CaseNotFoundError`` -> 404; ``CaseConflictError``
    (duplicate case) and ``WorkspaceBusyError`` (busy pipeline on deletion)
    -> 409 with the registry's own wording, which is self-authored and names
    no internal state. Anything else is a real server fault: 500 with a
    correlation id, the detail never exposing raw exception text.
    """
    if isinstance(exc, InvalidCaseError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, CaseNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, (CaseConflictError, WorkspaceBusyError)):
        return HTTPException(status_code=409, detail=str(exc))
    logger.error("Case route failed: %s: %s", type(exc).__name__, exc)
    return internal_server_error(exc)


def create_case_routes(
    api_key: str | None = None,
    *,
    case_registry: CaseRegistry | None = None,
) -> APIRouter:
    """Build the ``/cases`` router.

    Args:
        api_key: Optional shared-secret auth for the whole family (the server
            mounts it with the same key the other routers use).
        case_registry: The case registry; passed explicitly it wins, else
            ``request.app.state.case_registry`` is read per request, where the
            server's lifespan constructs it (Task 1's mount point).

    Returns:
        A fresh router (one per call: a module-level instance would
        accumulate duplicate routes when the factory runs more than once in
        a process, e.g. across tests).
    """
    router = APIRouter(tags=["cases"])
    combined_auth = get_combined_auth_dependency(api_key)

    # Successful timeline results per workspace (the route's own store; see
    # the module docstring for the single-worker limitation). Failures never
    # reach this dict: a failed extraction leaves no half-baked timeline.
    timeline_store: dict[str, list[dict[str, Any]]] = {}

    def _registry(request: Request) -> CaseRegistry:
        registry = case_registry or getattr(request.app.state, "case_registry", None)
        if registry is None:
            raise HTTPException(
                status_code=503,
                detail="case registry unavailable: the server did not mount it",
            )
        return registry

    async def _resolve_workspace_rag(request: Request, workspace: str) -> Any:
        """The case workspace's rag, through the Wave 1 channel.

        The workspace entry is resolved lazily like the data endpoints do,
        so a legal-but-unused workspace is built transparently; a registry
        failure here is a 400 (the name was already validated by the case
        registry) or a 503 when no workspace registry is mounted.
        """
        workspace_registry = getattr(request.app.state, "registry", None)
        if workspace_registry is None:
            raise HTTPException(
                status_code=503,
                detail="workspace registry unavailable: no rag for the case",
            )
        try:
            entry = await workspace_registry.get_or_create(workspace)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return entry.rag

    @router.get("/cases")
    async def list_cases(
        request: Request,
        status: str | None = Query(default=None, description=f"one of {CASE_STATUSES}"),
        _auth: Any = Depends(combined_auth),
    ):
        """The kanban card list, optionally filtered to one status lane."""
        registry = _registry(request)
        try:
            cases = await registry.list_cases(status=status)
        except (InvalidCaseError, CaseNotFoundError) as exc:
            raise _case_exception_to_http(exc) from exc
        return {"cases": [case.to_dict() for case in cases]}

    @router.get("/cases/stats")
    async def case_stats(request: Request, _auth: Any = Depends(combined_auth)):
        """Kanban aggregate: total plus a zero-filled count per status lane."""
        registry = _registry(request)
        return await registry.stats()

    @router.post("/cases", status_code=201)
    async def create_case(
        request: Request,
        payload: CaseCreateRequest,
        _auth: Any = Depends(combined_auth),
    ):
        """Create a case: register the workspace, then record the metadata."""
        registry = _registry(request)
        try:
            record = await registry.create(
                payload.case_id,
                payload.title,
                case_number=payload.case_number,
                status=payload.status,
                deadline=payload.deadline,
                lead_lawyer=payload.lead_lawyer,
                amount=payload.amount,
            )
        except (InvalidCaseError, CaseConflictError, WorkspaceBusyError) as exc:
            raise _case_exception_to_http(exc) from exc
        return record.to_dict()

    @router.get("/cases/{case_id}")
    async def get_case(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """One case's metadata plus mirror statistics (404 when not a case)."""
        registry = _registry(request)
        try:
            record = await registry.get(case_id)
        except InvalidCaseError as exc:
            raise _case_exception_to_http(exc) from exc
        if record is None:
            raise HTTPException(status_code=404, detail=f"case {case_id!r} not found")
        return record.to_dict()

    @router.put("/cases/{case_id}")
    async def update_case(
        case_id: str,
        request: Request,
        payload: CaseUpdateRequest,
        _auth: Any = Depends(combined_auth),
    ):
        """Human metadata edit; ``status`` never transitions automatically."""
        registry = _registry(request)
        changes = payload.model_dump(exclude_unset=True)
        try:
            record = await registry.update(case_id, **changes)
        except (InvalidCaseError, CaseNotFoundError) as exc:
            raise _case_exception_to_http(exc) from exc
        return record.to_dict()

    @router.get("/cases/{case_id}/entities")
    async def case_entities(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """The case's involved entities, from its workspace graph.

        The analysis page's involved-entities sidebar reads this: one entry
        per graph entity, each annotated with its ``class`` label when the
        entity carries one (role/type annotation). A graph read failure is a
        500 (fail loud, never a silently empty sidebar); a case that is not
        registered is a 404.
        """
        registry = _registry(request)
        try:
            record = await registry.get(case_id)
        except InvalidCaseError as exc:
            raise _case_exception_to_http(exc) from exc
        if record is None:
            raise HTTPException(status_code=404, detail=f"case {case_id!r} not found")

        rag = await _resolve_workspace_rag(request, record.workspace)
        graph = getattr(rag, "chunk_entity_relation_graph", None)
        try:
            labels = await graph.get_all_labels()
            nodes = (
                await graph.get_nodes_batch(labels) if labels else {}
            )
        except Exception as exc:
            logger.error("Case entities graph read failed: %s", exc)
            raise internal_server_error(exc) from exc

        entities: list[dict[str, Any]] = []
        for name in labels:
            props = nodes.get(name, {}) if isinstance(nodes, dict) else {}
            class_label = props.get("class")
            entities.append(
                {
                    "name": name,
                    "class": class_label.strip() if isinstance(class_label, str) else None,
                }
            )
        return {
            "case_id": record.workspace,
            "entities": entities,
            "total": len(entities),
        }

    @router.post("/cases/{case_id}/archive")
    async def archive_case(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """Archive a case: move it to the ``已归档`` lane, idempotent.

        A pure registry metadata action — the workspace stays registered,
        the pipeline is never consulted (no busy 409, unlike DELETE), and
        documents/graph are untouched. Archiving an already-archived case
        returns the current record (200, no timestamp stamped).
        """
        registry = _registry(request)
        try:
            record = await registry.archive(case_id)
        except (InvalidCaseError, CaseNotFoundError) as exc:
            raise _case_exception_to_http(exc) from exc
        return record.to_dict()

    @router.post("/cases/{case_id}/archive/restore")
    async def restore_case(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """Restore an archived case to the lane it was archived from.

        404 with distinguishing detail both when the case does not exist and
        when it is not archived (nothing to restore): restoring is only
        meaningful for a case in the ``已归档`` lane.
        """
        registry = _registry(request)
        try:
            record = await registry.unarchive(case_id)
        except (InvalidCaseError, CaseNotFoundError) as exc:
            raise _case_exception_to_http(exc) from exc
        return record.to_dict()

    @router.delete("/cases/{case_id}")
    async def delete_case(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """Delete a case: workspace unregistration, busy pipeline -> 409.

        A refused deletion (pipeline busy) keeps both the case record and
        the workspace entry; the caller retries once the pipeline idles.
        The removed record is returned so the client sees what was deleted.
        """
        registry = _registry(request)
        try:
            record = await registry.delete(case_id)
        except (InvalidCaseError, CaseNotFoundError, WorkspaceBusyError) as exc:
            raise _case_exception_to_http(exc) from exc
        return record.to_dict()

    @router.post("/cases/{case_id}/timeline")
    async def extract_timeline(
        case_id: str, request: Request, _auth: Any = Depends(combined_auth)
    ):
        """Run the LLM timeline extraction task for a case, whole or not at all.

        The task gathers the case's source material (document statuses plus
        a graph summary), asks the workspace rag's LLM for a structured
        timeline and stores the result only when the WHOLE extraction
        succeeded. A failure (LLM error, unparseable output) stores nothing
        and answers 500, so the caller simply retries: the next call
        re-runs the extraction from scratch and never sees a half-baked
        timeline.
        """
        registry = _registry(request)
        try:
            record = await registry.get(case_id)
        except InvalidCaseError as exc:
            raise _case_exception_to_http(exc) from exc
        if record is None:
            raise HTTPException(status_code=404, detail=f"case {case_id!r} not found")

        rag = await _resolve_workspace_rag(request, record.workspace)
        material = await _gather_case_material(rag)
        prompt = _TIMELINE_PROMPT.format(title=record.title, material=material)

        llm_func = getattr(rag, "llm_model_func", None)
        if llm_func is None:
            raise HTTPException(
                status_code=503,
                detail="no LLM model function on the case workspace",
            )
        try:
            raw = await llm_func(prompt)
        except Exception as exc:
            logger.error("Timeline extraction LLM call failed: %s", exc)
            raise internal_server_error(exc) from exc
        try:
            timeline = _parse_timeline(raw)
        except ValueError as exc:
            logger.error("Timeline extraction output unparseable: %s", exc)
            raise internal_server_error(exc) from exc

        timeline_store[record.workspace] = timeline
        logger.info("Timeline extracted: workspace=%s nodes=%d", record.workspace, len(timeline))
        return {"case_id": record.workspace, "timeline": timeline}

    return router


async def _gather_case_material(rag: Any) -> str:
    """The case's source material for the timeline: documents + graph.

    Best-effort by design: every section is skipped when its storage is
    missing or fails to read, so a partial read never blocks the extraction —
    the LLM works on whatever the case exposes, and a thin result is still a
    complete (possibly empty) timeline, never a half-written one.
    """
    sections: list[str] = []

    doc_status = getattr(rag, "doc_status", None)
    if doc_status is not None and hasattr(doc_status, "get_all_status_counts"):
        try:
            counts = await doc_status.get_all_status_counts()
            sections.append(
                "文档处理状态: " + json.dumps(counts, ensure_ascii=False, sort_keys=True)
            )
        except Exception as exc:
            logger.warning("Timeline material: doc_status read failed: %s", exc)

    graph = getattr(rag, "chunk_entity_relation_graph", None)
    if graph is not None and hasattr(graph, "get_all_nodes"):
        try:
            nodes = await graph.get_all_nodes()
            if isinstance(nodes, list):
                nodes = nodes[:_MATERIAL_NODE_LIMIT]
                sections.append(
                    "图谱实体（前 "
                    + str(len(nodes))
                    + " 个）: "
                    + json.dumps(nodes, ensure_ascii=False, default=str)
                )
        except Exception as exc:
            logger.warning("Timeline material: graph node read failed: %s", exc)
    if graph is not None and hasattr(graph, "get_all_edges"):
        try:
            edges = await graph.get_all_edges()
            if isinstance(edges, list):
                edges = edges[:_MATERIAL_EDGE_LIMIT]
                sections.append(
                    "图谱关系（前 "
                    + str(len(edges))
                    + " 条）: "
                    + json.dumps(edges, ensure_ascii=False, default=str)
                )
        except Exception as exc:
            logger.warning("Timeline material: graph edge read failed: %s", exc)

    return "\n".join(sections) if sections else "（案件暂无源料与图谱数据）"


def _parse_timeline(raw: Any) -> list[dict[str, Any]]:
    """Normalize the LLM's JSON answer into timeline nodes.

    Accepts a bare list or ``{"timeline": [...]}``, with or without a
    ```json fence. Every entry keeps its ``time`` / ``event`` / ``source``
    keys (missing ones become empty strings); entries that are not objects
    are dropped. Raises ValueError on anything unparseable so the caller
    stores nothing and the task stays retryable.
    """
    text = raw.strip() if isinstance(raw, str) else ""
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.S).strip()
    try:
        payload = json.loads(text)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"LLM output is not valid JSON: {exc}") from exc
    timeline = payload.get("timeline") if isinstance(payload, dict) else payload
    if not isinstance(timeline, list):
        raise ValueError("LLM output has no timeline list")

    nodes: list[dict[str, Any]] = []
    for item in timeline:
        if not isinstance(item, dict):
            continue
        nodes.append(
            {
                "time": str(item.get("time", "")),
                "event": str(item.get("event", "")),
                "source": str(item.get("source", "")),
            }
        )
    return nodes
