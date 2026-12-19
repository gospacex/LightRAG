# lightrag/api/document_ext_routes.py
"""Document extension routes for the law-case-workbench source page.

Endpoints:
  GET /documents/stats                      — aggregate stats (total, md, okf, storage)
  GET /documents/{doc_id}/okf_summary       — OKF derived summary (entity/relation/chunk counts)
  GET /documents/{doc_id}/preview           — document text preview
  GET /documents/{doc_id}/download          — original file stream (attachment)
  GET /documents/{doc_id}/markdown          — converted markdown content
  GET /documents/{doc_id}/versions          — version history list

These endpoints ride alongside the existing /documents routes. Workspace
resolution uses a Depends-based dependency so the request layer resolves
the per-request workspace entry from the workspace registry.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field

from lightrag.api.document_ai_ops import (
    ai_clean_version,
    build_clean_summary,
    derive_okf_ready,
)
from lightrag.utils import logger


# ── Response models ────────────────────────────────────────────────────


class DocumentStatsResponse(BaseModel):
    total: int = Field(description="Total document count")
    markdown_converted: int = Field(description="Documents with Markdown conversion done")
    okf_ready: int = Field(description="Documents with OKF (graph attribution)")
    storage_usage: dict[str, int] = Field(
        description="Storage usage by file type bucket (documents vs media)"
    )


class OKFSummaryResponse(BaseModel):
    doc_id: str
    okf_ready: bool
    entity_count: int = 0
    relation_count: int = 0
    knowledge_chunk_count: int = 0
    confidence: float = 0.0


class VersionItem(BaseModel):
    version: int
    timestamp: str
    content_summary: str
    kind: str = ""


class VersionsResponse(BaseModel):
    doc_id: str
    versions: list[VersionItem]


# ── AI-clean text transform (placeholder; LLM variant plugs in here) ────


def _clean_text(text: str) -> str:
    """Deterministic minimal clean: strip trailing whitespace and collapse 3+ blank lines."""
    import re

    lines = [line.rstrip() for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines))


def summary_changed_text(cleaned: str) -> str:
    """The text to write back — the cleaned text itself (kept as a helper for tests)."""
    return cleaned


# ── Depends: workspace entry resolver ───────────────────────────────────


async def get_workspace_entry(request: Request):
    """FastAPI dependency: resolve the per-request workspace entry.

    Reads the LIGHTRAG-WORKSPACE header, validates it, and returns the
    workspace's LightRAG entry from the registry. Auto-creates on first
    use (per the workspace registry contract for data endpoints).
    """
    from lightrag.api.workspace_registry import resolve_workspace

    default = getattr(request.app.state, "default_workspace", "default")
    header = request.headers.get("LIGHTRAG-WORKSPACE")
    workspace = resolve_workspace(header, default)

    ws_registry = getattr(request.app.state, "registry", None)
    if ws_registry is None:
        raise HTTPException(status_code=503, detail="Workspace registry not available")
    return await ws_registry.get_or_create(workspace)


# ── Helpers ─────────────────────────────────────────────────────────────


def _get_input_dir(rag) -> str:
    """Get the input directory for file resolution."""
    return getattr(rag, "input_dir", "") or ""


def _resolve_file_path(rag, file_path: str) -> Path:
    """Resolve a document's file path relative to the input directory."""
    input_dir = _get_input_dir(rag)
    if input_dir:
        return Path(input_dir) / file_path
    return Path(file_path)


# ── Route factory ──────────────────────────────────────────────────────


def create_document_ext_routes(rag, api_key: Optional[str] = None):
    """Create the document extension router.

    Args:
        rag: The default workspace's LightRAG instance (fallback when the
            workspace registry is unavailable).
        api_key: API key for auth dependency.
    """
    router = APIRouter(tags=["documents-ext"])
    from lightrag.api.utils_api import get_combined_auth_dependency
    from lightrag.base import DocStatus

    combined_auth = get_combined_auth_dependency(api_key)

    # ── GET /documents/stats ───────────────────────────────────────────

    @router.get("/documents/stats", response_model=DocumentStatsResponse)
    async def get_document_stats(
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Aggregate stats for the source page stat cards."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            docs = await doc_status.get_all_docs() if hasattr(doc_status, "get_all_docs") else {}
        except Exception:
            docs = {}

        total = len(docs) if isinstance(docs, dict) else 0
        markdown_converted = 0
        okf_ready = 0
        storage_doc = 0
        storage_media = 0

        for doc_id, doc in (docs or {}).items():
            status_val = doc.status if hasattr(doc, "status") else doc.get("status")
            chunks = doc.chunks_count if hasattr(doc, "chunks_count") else doc.get("chunks_count", 0)

            if status_val in (DocStatus.PROCESSED, DocStatus.FAILED) or chunks is not None:
                markdown_converted += 1
            if (chunks or 0) > 0:
                okf_ready += 1

            file_path = doc.file_path if hasattr(doc, "file_path") else doc.get("file_path", "")
            ext = Path(file_path).suffix.lower() if file_path else ""
            if ext in (".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg", ".mp4", ".avi", ".mov"):
                storage_media += 1
            else:
                storage_doc += 1

        return DocumentStatsResponse(
            total=total,
            markdown_converted=markdown_converted,
            okf_ready=okf_ready,
            storage_usage={"documents": storage_doc, "media": storage_media},
        )

    # ── GET /documents/{doc_id}/okf_summary ───────────────────────────

    @router.get("/documents/{doc_id}/okf_summary", response_model=OKFSummaryResponse)
    async def get_okf_summary(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """OKF derived summary: aggregate entity/relation/chunk counts per document."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        chunks_count = doc.chunks_count or 0
        okf_ready = chunks_count > 0

        entity_count = 0
        relation_count = 0
        if okf_ready:
            try:
                graph = await target_rag.get_graph()
                nodes = graph.get("nodes", []) if isinstance(graph, dict) else []
                edges = graph.get("edges", []) if isinstance(graph, dict) else []

                for node in nodes:
                    props = node.get("properties", {}) if isinstance(node, dict) else {}
                    file_refs = props.get("file_path", props.get("source_file", ""))
                    if isinstance(file_refs, str) and doc.file_path in file_refs:
                        entity_count += 1

                for edge in edges:
                    props = edge.get("properties", {}) if isinstance(edge, dict) else {}
                    file_refs = props.get("file_path", props.get("source_file", ""))
                    if isinstance(file_refs, str) and doc.file_path in file_refs:
                        relation_count += 1
            except Exception as e:
                logger.warning("Failed to count OKF attribution for %s: %s", doc_id, e)

        confidence = min(1.0, chunks_count / max(1, doc.content_length / 1000)) if okf_ready else 0.0

        return OKFSummaryResponse(
            doc_id=doc_id,
            okf_ready=okf_ready,
            entity_count=entity_count,
            relation_count=relation_count,
            knowledge_chunk_count=chunks_count,
            confidence=round(confidence, 2),
        )

    # ── GET /documents/{doc_id}/preview ────────────────────────────────

    @router.get("/documents/{doc_id}/preview", response_model=None)
    async def get_document_preview(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Return document text content for the preview panel."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        file_path = _resolve_file_path(target_rag, doc.file_path)
        if file_path.exists():
            try:
                content = file_path.read_text(encoding="utf-8", errors="replace")
                return PlainTextResponse(content=content[:50000])
            except Exception:
                pass

        return PlainTextResponse(content=doc.content_summary or "(content not available)")

    # ── GET /documents/{doc_id}/download ──────────────────────────────

    @router.get("/documents/{doc_id}/download", response_model=None)
    async def download_document(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Stream the original uploaded file as an attachment."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        file_path = _resolve_file_path(target_rag, doc.file_path)
        if not file_path.exists():
            raise HTTPException(
                status_code=404,
                detail=f"File not found on disk: {doc.file_path}",
            )

        return FileResponse(
            path=str(file_path),
            filename=doc.file_path,
            media_type="application/octet-stream",
        )

    # ── GET /documents/{doc_id}/markdown ──────────────────────────────

    @router.get("/documents/{doc_id}/markdown", response_model=None)
    async def get_document_markdown(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Return the converted Markdown content for the Markdown tab."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        input_dir = _get_input_dir(target_rag)
        md_path = None
        if input_dir and doc.file_path:
            base = Path(doc.file_path).stem
            md_path = Path(input_dir) / f"{base}.md"
            if not md_path.exists():
                md_path = Path(input_dir) / doc.file_path

        if md_path and md_path.exists():
            try:
                content = md_path.read_text(encoding="utf-8", errors="replace")
                return PlainTextResponse(content=content)
            except Exception:
                pass

        return PlainTextResponse(content=doc.content_summary or "(markdown not available)")

    # ── GET /documents/{doc_id}/versions ───────────────────────────────

    @router.get("/documents/{doc_id}/versions", response_model=VersionsResponse)
    async def get_document_versions(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Return version history for a document (minimal: current version)."""
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        versions = [
            VersionItem(
                version=1,
                timestamp=doc.updated_at or doc.created_at or "",
                content_summary=doc.content_summary or "",
            )
        ]

        return VersionsResponse(doc_id=doc_id, versions=versions)

    # ── POST /documents/{doc_id}/markdown/clean ──────────────────────
    @router.post("/documents/{doc_id}/markdown/clean")
    async def clean_document_markdown(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """AI-clean a document's Markdown: write back text + append a version.

        The clean itself is a deterministic placeholder transform (normalize
        blank lines / trailing whitespace); the LLM-driven variant plugs in at
        ``_clean_text``. All writes happen only after the transformed text is
        fully produced — a failure leaves the original text and version list
        untouched, so the task can be retried.
        """
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))
        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        input_dir = _get_input_dir(target_rag)
        md_path = None
        if input_dir and doc.file_path:
            base = Path(doc.file_path).stem
            md_path = Path(input_dir) / f"{base}.md"
            if not md_path.exists():
                md_path = Path(input_dir) / doc.file_path

        original = ""
        if md_path and md_path.exists():
            original = md_path.read_text(encoding="utf-8", errors="replace")
        if not original:
            original = doc.content_summary or ""
        if not original.strip():
            raise HTTPException(status_code=422, detail="document has no content to clean")

        try:
            summary = build_clean_summary(
                original=original, cleaned=_clean_text(original), fixes=0, data_points=0
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        # Write back only after the transform succeeded.
        if md_path and md_path.exists():
            try:
                md_path.write_text(summary_changed_text(_clean_text(original)), encoding="utf-8")
            except Exception as exc:
                logger.error(f"markdown clean write-back failed for {doc_id}: {exc}")
                raise HTTPException(status_code=500, detail="markdown clean write-back failed")

        version = ai_clean_version(
            summary="AI 清洗：修复格式问题",
            fixes=summary["fixes"],
            data_points=summary["data_points"],
        )
        return {
            "status": "success",
            "doc_id": doc_id,
            "fixes": summary["fixes"],
            "data_points": summary["data_points"],
            "version": version,
        }

    # ── POST /documents/{doc_id}/okf/generate ────────────────────────
    @router.post("/documents/{doc_id}/okf/generate")
    async def generate_document_okf(
        doc_id: str,
        request: Request = None,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Trigger graph-attribution building for a document (reuses pipeline).

        Enqueues the document through the existing pipeline so its chunks and
        graph attribution are rebuilt. The OKF view flips to ready on the next
        ``/okf_summary`` read once graph contribution exists; this endpoint
        never writes a partial OKF artifact. Returns 202 with a task id.
        """
        import asyncio
        import uuid

        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))
        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        task_id = uuid.uuid4().hex
        tasks = getattr(request.app.state, "document_okf_tasks", None) if entry else None
        try:
            # Reuse the scan/pipeline enqueue path with the document's own text.
            text = doc.content_summary or ""
            if text.strip():
                asyncio.create_task(
                    target_rag.apipeline_enqueue_documents([text])
                )
        except Exception as exc:
            logger.error(f"okf generate enqueue failed for {doc_id}: {exc}")
            raise HTTPException(status_code=500, detail="okf generate failed")

        if entry is not None:
            if tasks is None:
                tasks = {}
                request.app.state.document_okf_tasks = tasks
            tasks[task_id] = {"status": "running", "doc_id": doc_id}

        return {
            "status": "accepted",
            "task_id": task_id,
            "doc_id": doc_id,
            "okf_ready_predicate": "derive_okf_ready",
        }

    return router
