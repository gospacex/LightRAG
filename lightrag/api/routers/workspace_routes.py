"""Workspace management routes (POST/GET/DELETE ``/workspaces``).

The frozen multi-workspace contract's administrative surface: an operator
names a workspace to preheat (idempotent), lists the live ones, or removes
one. The registry is read per request from ``app.state`` — the server's
lifespan constructs it, per worker, so a rig that builds the routers without
a lifespan serves no workspace to manage (503, never a half-registry).

Contract mapping (see ``lightrag.api.workspace_registry``):

- POST is idempotent: a name the registry already holds answers successfully
  without building a second instance;
- an illegal name is refused 400 fail-closed before any registry call;
- DELETE of an unknown workspace is 404, of a busy one 409 (the pipeline
  must not be dropped underneath an ingestion);
- every response that varies by workspace carries ``Vary:
  LIGHTRAG-WORKSPACE``.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from lightrag.api.utils_api import get_combined_auth_dependency
from lightrag.api.workspace_registry import (
    WORKSPACE_HEADER,
    InvalidWorkspaceError,
    WorkspaceBusyError,
    WorkspaceNotFoundError,
    validate_workspace_name,
    workspace_rejection,
)


class WorkspaceCreateRequest(BaseModel):
    """Body of POST /workspaces: the workspace name to preheat."""

    workspace: str = Field(
        description="Workspace name (Unicode word characters; percent-encoded "
        "on the wire when in another script)",
        max_length=256,
    )


def _registry(request: Request) -> Any:
    """The server's workspace registry, or None when no lifespan wired one."""
    return getattr(request.app.state, "registry", None)


def _vary(response: Response) -> None:
    """Mark a workspace-varying response so caches never cross workspaces."""
    response.headers["Vary"] = WORKSPACE_HEADER


def create_workspace_routes(api_key: Optional[str] = None) -> APIRouter:
    """Build the ``/workspaces`` management router.

    Fresh router per call — see the module-level note in the other routers:
    a module-level instance would accumulate duplicate routes across tests.
    """
    router = APIRouter(tags=["workspaces"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.post(
        "/workspaces",
        dependencies=[Depends(combined_auth)],
    )
    async def create_workspace(
        payload: WorkspaceCreateRequest,
        request: Request,
        response: Response,
    ):
        """Preheat a workspace: build its instance if absent, idempotent.

        A name the registry already holds answers successfully without
        building a second instance — the same lazy auto-create the data
        endpoints perform, exposed explicitly for operators who want a
        workspace resident before the first request names it.

        Raises:
            HTTPException: 400 for an illegal name; 503 when no registry is
                wired (a single-workspace server manages no workspaces).
        """
        try:
            validate_workspace_name(payload.workspace)
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc

        registry = _registry(request)
        if registry is None:
            raise HTTPException(
                status_code=503,
                detail="workspace registry is not initialized",
            )
        already_held = registry.get(payload.workspace) is not None
        await registry.create(payload.workspace)
        _vary(response)
        return {"workspace": payload.workspace, "created": not already_held}

    @router.get(
        "/workspaces",
        dependencies=[Depends(combined_auth)],
    )
    async def list_workspaces(request: Request, response: Response):
        """Every workspace with a live instance, least-recently-used first."""
        registry = _registry(request)
        if registry is None:
            raise HTTPException(
                status_code=503,
                detail="workspace registry is not initialized",
            )
        _vary(response)
        return {"workspaces": registry.list_workspaces()}

    @router.delete(
        "/workspaces/{workspace}",
        dependencies=[Depends(combined_auth)],
    )
    async def delete_workspace(
        workspace: str,
        request: Request,
        response: Response,
    ):
        """Remove a workspace: finalize its storages and forget the entry.

        An unknown workspace is 404; one whose pipeline is busy answers 409
        and keeps serving — dropping storages underneath an ingestion would
        fail it mid-flight.

        Raises:
            HTTPException: 400 for an illegal name; 404 unknown; 409 busy;
                503 when no registry is wired.
        """
        try:
            validate_workspace_name(workspace)
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc

        registry = _registry(request)
        if registry is None:
            raise HTTPException(
                status_code=503,
                detail="workspace registry is not initialized",
            )
        try:
            await registry.remove(workspace)
        except WorkspaceNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except WorkspaceBusyError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        _vary(response)
        return {"workspace": workspace, "removed": True}

    return router
