"""
This module contains the workspace-isolated UI settings routes.

``GET /ui/settings`` reads a workspace's settings document; ``PUT`` writes a
batch of settings (the save button: one request carrying the changed cards)
and ``PUT /ui/settings/{group}/{key}`` writes a single setting. The store is
``lightrag.api.settings_store`` — one ``settings.json`` per workspace directory,
independent of the LightRAG instance lifecycle.

Response and error conventions follow ``ui_customization_routes`` (the legacy
``GET /ui/customization`` contract): flat document shape, ``HTTPException``
with ``detail = str(exc)`` for 400s, ``Cache-Control: no-store`` because the
document holds credentials and varies per workspace (``Vary:
LIGHTRAG-WORKSPACE``, per the workspace_registry contract).
"""

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi import params  # noqa: F401 — isinstance target for direct-call fallback
from fastapi.responses import JSONResponse

from lightrag.api.settings_store import load_settings, write_settings
from lightrag.api.workspace_registry import (
    WORKSPACE_HEADER,
    InvalidWorkspaceError,
    WorkspaceRegistry,
    resolve_workspace,
    workspace_rejection,
)
from lightrag.utils import logger
from ..utils_api import get_combined_auth_dependency


def create_settings_routes(
    rag: Any,
    api_key: Optional[str] = None,
    workspace_registry: Optional[WorkspaceRegistry] = None,
) -> APIRouter:
    """Create the workspace-isolated settings router.

    Args:
        rag: The default LightRAG instance; supplies ``working_dir`` (every
            workspace's settings live under the same ``WORKING_DIR``, split by
            their own directory).
        api_key: Optional API key for the combined auth dependency.
        workspace_registry: Registry for multi-workspace resolution; when None,
            every request resolves to the injected rag's workspace (single
            workplace behavior, kept for existing callers).
    """
    router = APIRouter(tags=["settings"])
    combined_auth = get_combined_auth_dependency(api_key)

    async def resolve_settings_workspace(request: Request) -> str:
        """The workspace a settings request targets, fail-closed.

        A missing or blank ``LIGHTRAG-WORKSPACE`` header falls back to the
        injected rag's workspace; a present one must be a legal name (400
        otherwise, never silently rewritten). Lazily auto-creating the
        workspace's rag instance is NOT needed here: settings do not depend on
        the rag lifecycle, so unlike the graph routes this dependency
        resolves the name only.
        """
        try:
            return resolve_workspace(
                request.headers.get(WORKSPACE_HEADER), getattr(rag, "workspace", "")
            )
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc

    def _adopt_settings_workspace(resolved: Any) -> str:
        """Adopt the injected rag's workspace when a direct call leaves the
        ``Depends`` default in place (the factory rag's workspace)."""
        if isinstance(resolved, params.Depends):
            return getattr(rag, "workspace", "")
        return resolved

    def _workspace_vary(response: JSONResponse) -> JSONResponse:
        response.headers["Vary"] = WORKSPACE_HEADER
        response.headers["Cache-Control"] = "no-store"
        return response

    @router.get("/ui/settings", dependencies=[Depends(combined_auth)])
    async def get_settings(
        workspace: str = Depends(resolve_settings_workspace),
    ) -> JSONResponse:
        """Read the workspace's full settings document (defaults filled in)."""
        workspace = _adopt_settings_workspace(workspace)
        try:
            document = load_settings(getattr(rag, "working_dir", ""), workspace)
        except ValueError as exc:
            raise workspace_rejection(exc) from exc
        except RuntimeError as exc:
            logger.error(f"Failed to read settings for workspace {workspace!r}: {exc}")
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        return _workspace_vary(JSONResponse(document))

    def _write(workspace: str, updates: Dict[str, Dict[str, Any]]) -> JSONResponse:
        """Merge ``updates`` (fail-closed validation lives in the store) and
        return the stored document."""
        try:
            merged = write_settings(getattr(rag, "working_dir", ""), workspace, updates)
        except ValueError as exc:
            raise workspace_rejection(exc) from exc
        except RuntimeError as exc:
            logger.error(
                f"Failed to write settings for workspace {workspace!r}: {exc}"
            )
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        return _workspace_vary(JSONResponse(merged))

    @router.put("/ui/settings", dependencies=[Depends(combined_auth)])
    async def put_settings(
        body: Dict[str, Any],
        workspace: str = Depends(resolve_settings_workspace),
    ) -> JSONResponse:
        """Write a batch of settings: the save-button request carrying the
        changed cards (``{"embedding": {...}, "llm": {...}}``)."""
        workspace = _adopt_settings_workspace(workspace)
        return _write(workspace, body)

    @router.put("/ui/settings/{group}/{key}", dependencies=[Depends(combined_auth)])
    async def put_setting(
        group: str,
        key: str,
        body: Dict[str, Any],
        workspace: str = Depends(resolve_settings_workspace),
    ) -> JSONResponse:
        """Write a single setting: ``{"value": ...}`` under ``group.key``.

        The group and key are validated against the schema at write time, so
        an unknown path is a 400 with the same wording as the batch endpoint.
        """
        workspace = _adopt_settings_workspace(workspace)
        return _write(workspace, {group: {key: body["value"]}})

    return router
