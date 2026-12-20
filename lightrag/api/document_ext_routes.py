# lightrag/api/document_ext_routes.py
"""Document extension routes for the law-case-workbench source page.

Endpoints:
  GET /documents/stats                      — aggregate stats (total, md, okf, storage)
  GET /documents/{doc_id}/okf_summary       — OKF derived summary (entity/relation/chunk counts)
  GET /documents/{doc_id}/preview           — document text preview
  GET /documents/{doc_id}/download          — original file stream (attachment)
  GET /documents/{doc_id}/markdown          — converted markdown content
  PUT /documents/{doc_id}/markdown          — lawyer markdown edit (file-level, versioned)
  GET /documents/{doc_id}/versions          — version history list

These endpoints ride alongside the existing /documents routes. Workspace
resolution uses a Depends-based dependency so the request layer resolves
the per-request workspace entry from the workspace registry.

PUT markdown contract (round 2): the edit writes ``Path(rag.input_dir) /
{stem}.md`` — byte-identical to the GET main path — through an atomic
temp-file + ``os.replace`` write, appends a version entry to the
file-level store ``.markdown_versions/{doc_id}.json`` (same directory
tree, workspace-isolated, survives restarts, capped at 20 rolling
entries), and refreshes ``content_summary`` in doc_status. It never
touches the raw upload, the ``__parsed__`` artifacts, ``file_path`` or
the graph: no re-scan / re-extract is triggered.

Version store rules (see also
docs/design/law-case-workbench-gap-round2-design.md):

- Entries are ``{version, timestamp, content_summary, size_bytes}``;
  ``version`` counts from 1, one entry appended per successful PUT
  describing the content just written.
- GET versions prefers the store; with no store file it falls back to the
  minimal placeholder (single version=1 from the doc_status row), so
  clients written against the placeholder keep working.
- Appends are serialized by one module-level ``asyncio.Lock`` (v1
  frequency: a single lock is enough; per-document lock tables are
  overkill). A failed append leaves the markdown file already written:
  the version list heals on the next PUT (see
  ``_append_markdown_version``).
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field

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
    size_bytes: int = 0
    """Byte length of the versioned content; 0 for the placeholder entry
    (no stored content length) and legacy rows written without it."""


class VersionsResponse(BaseModel):
    doc_id: str
    versions: list[VersionItem]


class MarkdownUpdateRequest(BaseModel):
    """PUT markdown payload: the lawyer's full replacement body."""

    markdown: str = Field(description="修订后的 Markdown 正文全文（替换语义）")


# ── Depends: workspace entry resolver ───────────────────────────────────


def _server_default_workspace(request: Request, rag) -> str:
    """The workspace a request WITHOUT a header targets.

    ``app.state.default_workspace`` (server args) wins, then the factory rag's
    own workspace, then the registry's adopted default entry. The old literal
    ``"default"`` fallback was wrong: a server launched with an empty
    ``WORKSPACE`` has its data in the empty-namespace entry, so every
    extension route silently read an unused ``"default"`` workspace — the
    stats/markdown/OKF views showed nothing while /documents/paginated (which
    resolves through the factory rag) showed the real documents.
    """
    explicit = getattr(request.app.state, "default_workspace", None)
    if explicit is not None:
        return explicit
    rag_workspace = getattr(rag, "workspace", None)
    if rag_workspace is not None:
        return rag_workspace
    registry = getattr(request.app.state, "registry", None)
    if registry is not None:
        names = registry.list_workspaces()
        if names:
            return names[0]
    return ""


def make_workspace_entry_dependency(rag):
    """Build the per-request workspace dependency bound to the factory rag.

    Returned from the router factory so the "no header" default is the
    factory rag's own workspace (the server's ``args.workspace``), not a
    literal name. Kept as a factory-level function because FastAPI resolves
    ``Depends(get_workspace_entry)`` by object identity.
    """

    async def get_workspace_entry(request: Request):
        from lightrag.api.workspace_registry import (
            InvalidWorkspaceError,
            WORKSPACE_HEADER,
            resolve_workspace,
            workspace_rejection,
        )

        default = _server_default_workspace(request, rag)
        try:
            workspace = resolve_workspace(request.headers.get(WORKSPACE_HEADER), default)
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc

        ws_registry = getattr(request.app.state, "registry", None)
        if ws_registry is None:
            raise HTTPException(status_code=503, detail="Workspace registry not available")
        try:
            return await ws_registry.get_or_create(workspace)
        except ValueError as exc:
            raise workspace_rejection(exc) from exc

    return get_workspace_entry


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


def _markdown_main_path(rag, doc) -> Path | None:
    """The markdown file path GET serves as its main path (and PUT's write
    target): ``Path(input_dir)/{stem}.md`` where stem is the recorded
    file_path's stem. ``None`` without an input dir or a file anchor — GET
    then falls back to its recorded-path / summary fallbacks, PUT refuses
    (400, no anchor means no locatable write target)."""
    input_dir = _get_input_dir(rag)
    doc_file_path = _doc_field(doc, "file_path", "")
    if not input_dir or not doc_file_path:
        return None
    stem = Path(doc_file_path).stem
    if not stem:
        return None
    return Path(input_dir) / f"{stem}.md"


# ── Markdown version store (file-level, survives restarts) ──────────────

_MAX_MARKDOWN_VERSIONS = 20
"""Rolling cap of version entries kept per document (oldest dropped)."""

_versions_lock = asyncio.Lock()
"""Serializes version appends across documents (v1 frequency: one lock is
enough; the store is a tiny JSON file per document, written on manual
edits only)."""

_MARKDOWN_VERSIONS_DIR_NAME = ".markdown_versions"


def _markdown_versions_dir(rag) -> Path:
    """The version-store directory: ``.markdown_versions`` under the
    workspace input dir (absent an input dir: beside the CWD, the same
    degraded stance as ``_resolve_file_path``)."""
    input_dir = _get_input_dir(rag)
    if not input_dir:
        return Path(_MARKDOWN_VERSIONS_DIR_NAME)
    return Path(input_dir) / _MARKDOWN_VERSIONS_DIR_NAME


def _markdown_versions_path(rag, doc_id: str) -> Path:
    """The version store file for one document (keyed by doc_id, so two
    workspaces' same-named documents never share history)."""
    return _markdown_versions_dir(rag) / f"{doc_id}.json"


def _read_markdown_versions(rag, doc_id: str) -> list[dict]:
    """The stored version entries, ``[]`` when absent or unreadable.

    A missing file is the normal no-history state (the GET endpoint then
    falls back to its placeholder). A corrupt file is treated the same way
    and logged: the next PUT rewrites the store from its in-memory truth,
    so the residue heals itself.
    """
    path = _markdown_versions_path(rag, doc_id)
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Markdown version store for %s unreadable: %s", doc_id, exc)
        return []
    versions = payload.get("versions") if isinstance(payload, dict) else None
    if not isinstance(versions, list):
        return []
    return [entry for entry in versions if isinstance(entry, dict)]


def _write_markdown_versions(rag, doc_id: str, versions: list[dict]) -> None:
    """Atomically persist the version list (temp file + ``os.replace``).

    Raises:
        OSError: The directory cannot be created or the file cannot be
            written; the caller fails loud (500) with the markdown file
            already on disk — see the module docstring's residue note.
    """
    path = _markdown_versions_path(rag, doc_id)
    content = json.dumps(
        {"doc_id": doc_id, "versions": versions},
        ensure_ascii=False,
        indent=2,
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(
        dir=str(path.parent), prefix=f".{doc_id}.versions_", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


async def _append_markdown_version(rag, doc_id: str, content: str) -> dict:
    """Append a version entry for the content just written and return it.

    The entry describes the content ON DISK after the write (its first-100-
    chars summary and byte size), numbered one past the current highest
    version. The list is capped at ``_MAX_MARKDOWN_VERSIONS`` (oldest
    dropped). Serialized by ``_versions_lock``.

    Known residue: the markdown file is already written when this runs, so
    a failure INSIDE the append (disk full, store dir unwritable) leaves
    the edit applied but its history missing — the next PUT re-appends and
    heals the list. The response still fails loud (500); a durable write
    is never reported as one that did not happen.

    Returns:
        The appended entry (``version`` / ``timestamp`` /
        ``content_summary`` / ``size_bytes``).
    """
    entry = {
        "version": 0,
        "timestamp": _now_iso(),
        "content_summary": content[:100],
        "size_bytes": len(content.encode("utf-8")),
    }
    async with _versions_lock:
        versions = _read_markdown_versions(rag, doc_id)
        entry["version"] = (versions[-1]["version"] if versions else 0) + 1
        versions.append(entry)
        if len(versions) > _MAX_MARKDOWN_VERSIONS:
            del versions[: len(versions) - _MAX_MARKDOWN_VERSIONS]
        _write_markdown_versions(rag, doc_id, versions)
    return entry


def _now_iso() -> str:
    """UTC ISO timestamp for version entries (same shape as doc_status)."""
    return datetime.now(timezone.utc).isoformat()


def _doc_field(doc, name: str, default=None):
    """Read one field from a doc-status row.

    Backends hand back either a DocProcessingStatus-like object or the raw
    dict (JsonDocStatusStorage.get_by_id returns a dict), so every handler
    reads fields through this instead of attribute access.
    """
    if isinstance(doc, dict):
        return doc.get(name, default)
    return getattr(doc, name, default)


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
    get_workspace_entry = make_workspace_entry_dependency(rag)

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
            docs = {}
            if hasattr(doc_status, "get_all_docs"):
                docs = await doc_status.get_all_docs()
            elif hasattr(doc_status, "get_docs_paginated"):
                # Enumerate every doc through the paginated read so stats cover
                # both single-workspace and registry-resolved workspaces.
                page = 1
                seen = 0
                while True:
                    page_rows, total = await doc_status.get_docs_paginated(
                        page=page, page_size=200
                    )
                    docs.update(dict(page_rows))
                    seen += len(page_rows)
                    if seen >= total or not page_rows:
                        break
                    page += 1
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

        chunks_count = _doc_field(doc, "chunks_count") or 0
        okf_ready = chunks_count > 0

        entity_count = 0
        relation_count = 0
        if okf_ready:
            try:
                # The graph store's portable contract — LightRAG itself has no
                # get_graph() method, so attribute OKF entities/relations via
                # the same get_all_nodes/get_all_edges calls the native OKF
                # derivation uses. Properties are flat on these rows (some
                # backends nest them under "properties").
                graph_store = target_rag.chunk_entity_relation_graph
                nodes = await graph_store.get_all_nodes()
                edges = await graph_store.get_all_edges()

                doc_file_path = _doc_field(doc, "file_path", "")

                def _attributed_to_this_doc(row: object) -> bool:
                    if not isinstance(row, dict) or not doc_file_path:
                        return False
                    props = row.get("properties")
                    props = props if isinstance(props, dict) else row
                    ref = props.get("file_path") or props.get("source_file") or ""
                    return isinstance(ref, str) and doc_file_path in ref

                entity_count = sum(1 for node in nodes or [] if _attributed_to_this_doc(node))
                relation_count = sum(1 for edge in edges or [] if _attributed_to_this_doc(edge))
            except Exception as e:
                logger.warning("Failed to count OKF attribution for %s: %s", doc_id, e)

        content_length = _doc_field(doc, "content_length") or 0
        confidence = min(1.0, chunks_count / max(1, content_length / 1000)) if okf_ready else 0.0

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

        file_path = _resolve_file_path(target_rag, _doc_field(doc, "file_path", ""))
        if file_path.exists():
            try:
                content = file_path.read_text(encoding="utf-8", errors="replace")
                return PlainTextResponse(content=content[:50000])
            except Exception:
                pass

        return PlainTextResponse(content=_doc_field(doc, "content_summary", "") or "(content not available)")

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

        file_path = _resolve_file_path(target_rag, _doc_field(doc, "file_path", ""))
        if not file_path.exists():
            raise HTTPException(
                status_code=404,
                detail=f"File not found on disk: {_doc_field(doc, 'file_path', '')}",
            )

        return FileResponse(
            path=str(file_path),
            filename=_doc_field(doc, 'file_path', ""),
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

        md_path = _markdown_main_path(target_rag, doc)
        if md_path is not None and md_path.exists():
            try:
                content = md_path.read_text(encoding="utf-8", errors="replace")
                return PlainTextResponse(content=content)
            except Exception:
                pass

        # Fallbacks: the recorded path itself (a document stored as .md),
        # then the doc_status summary.
        input_dir = _get_input_dir(target_rag)
        doc_file_path = _doc_field(doc, "file_path", "")
        if input_dir and doc_file_path:
            fallback = Path(input_dir) / doc_file_path
            if fallback.exists():
                try:
                    content = fallback.read_text(encoding="utf-8", errors="replace")
                    return PlainTextResponse(content=content)
                except Exception:
                    pass

        return PlainTextResponse(content=_doc_field(doc, "content_summary", "") or "(markdown not available)")

    # ── PUT /documents/{doc_id}/markdown ──────────────────────────────

    @router.put("/documents/{doc_id}/markdown", response_model=None)
    async def put_document_markdown(
        doc_id: str,
        payload: MarkdownUpdateRequest,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Edit a document's converted Markdown body (lawyer correction).

        Writes ``markdown`` to the same file the GET main path reads
        (``Path(input_dir)/{stem}.md``, atomic temp-file + replace), appends
        a version entry to the file-level store and refreshes
        ``content_summary`` in doc_status. The raw upload, the ``__parsed__``
        artifacts, ``file_path`` and the graph are untouched: no re-scan /
        re-extract is triggered (re-derivation rides the existing
        scan/reprocess channels when the lawyer wants it).
        """
        from lightrag.api.routers.document_routes import UNKNOWN_FILE_SOURCE

        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        if not payload.markdown.strip():
            raise HTTPException(status_code=400, detail="markdown must not be empty")
        md_path = _markdown_main_path(target_rag, doc)
        doc_file_path = _doc_field(doc, "file_path", "")
        if (
            not doc_file_path
            or doc_file_path == UNKNOWN_FILE_SOURCE
            or md_path is None
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Document {doc_id!r} has no file anchor, so its markdown "
                    "write target cannot be located"
                ),
            )

        # Atomic write: temp file in the same directory + os.replace, so a
        # crash never leaves a half-written markdown body.
        try:
            md_path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(
                dir=str(md_path.parent), prefix=f".{md_path.name}.", suffix=".tmp"
            )
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(payload.markdown)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp_path, md_path)
            except Exception:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
                raise
        except Exception as e:
            logger.error("Markdown write failed for %s: %s", doc_id, e)
            raise HTTPException(
                status_code=500,
                detail=f"Failed to write markdown for document {doc_id!r}: {e}",
            ) from e

        try:
            entry_version = await _append_markdown_version(
                target_rag, doc_id, payload.markdown
            )
        except Exception as e:
            logger.error("Version append failed for %s: %s", doc_id, e)
            raise HTTPException(
                status_code=500,
                detail=f"Failed to record the version for document {doc_id!r}: {e}",
            ) from e

        # Refresh the doc_status mirror (first-100-chars summary + a fresh
        # updated_at); created_at and every processing field stay untouched.
        try:
            await doc_status.update_doc_status_fields(
                doc_id,
                {
                    "content_summary": payload.markdown[:100],
                    "updated_at": entry_version["timestamp"],
                },
            )
        except Exception as e:
            logger.error("doc_status refresh failed for %s: %s", doc_id, e)
            raise HTTPException(
                status_code=500,
                detail=f"Failed to refresh doc_status for document {doc_id!r}: {e}",
            ) from e

        return {
            "doc_id": doc_id,
            "version": entry_version["version"],
            "timestamp": entry_version["timestamp"],
            "content_summary": entry_version["content_summary"],
            "size_bytes": entry_version["size_bytes"],
        }

    # ── GET /documents/{doc_id}/versions ───────────────────────────────

    @router.get("/documents/{doc_id}/versions", response_model=VersionsResponse)
    async def get_document_versions(
        doc_id: str,
        entry=Depends(get_workspace_entry),
        _auth=Depends(combined_auth),
    ):
        """Return version history for a document.

        The file-level store (written by PUT markdown) is preferred; with no
        store file the minimal placeholder (single version=1 built from the
        doc_status row) keeps older clients working.
        """
        target_rag = entry.rag if entry else rag
        doc_status = target_rag.doc_status

        try:
            doc = await doc_status.get_by_id(doc_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

        if doc is None:
            raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")

        stored = _read_markdown_versions(target_rag, doc_id)
        if stored:
            versions = [
                VersionItem(
                    version=int(entry.get("version", 0)),
                    timestamp=str(entry.get("timestamp", "")),
                    content_summary=str(entry.get("content_summary", "")),
                    size_bytes=int(entry.get("size_bytes", 0)),
                )
                for entry in stored
            ]
            return VersionsResponse(doc_id=doc_id, versions=versions)

        versions = [
            VersionItem(
                version=1,
                timestamp=_doc_field(doc, "updated_at") or _doc_field(doc, "created_at") or "",
                content_summary=_doc_field(doc, "content_summary", "") or "",
            )
        ]

        return VersionsResponse(doc_id=doc_id, versions=versions)

    return router
