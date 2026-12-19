# lightrag/api/member_routes.py
"""/users and /permissions routes for the law-case-workbench settings page.

Members and the role x feature permission matrix live in one process-level
store (an in-memory dict guarded by one ``asyncio.Lock``), like the case
registry: the board and the settings page MUST read one registry, so the
store is per-process and the deployment is single-worker (documented
constraint, not a runtime check). A fresh store seeds one 管理员 member so
an empty deployment still has an account.

Endpoints:

- ``GET /users`` — member list (name, email, role, assigned cases, case
  count, online flag);
- ``POST /users`` — create a member (fixed role enumeration, else 400);
- ``PUT /users/{id}`` — update a member (role, case assignment; 404 unknown);
- ``GET /permissions`` — the role x six-feature matrix;
- ``PUT /permissions`` — save matrix edits (unknown role or feature, else 400).
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

USER_ROLES = ("管理员", "主办律师", "协办律师")
"""The fixed role enumeration; the enumeration is closed, an unknown role is 400."""

FEATURES = ("源料管理", "图谱", "分析", "智能检索", "看板管理", "设置")
"""The fixed six feature switches every role maps onto."""

DEFAULT_PERMISSIONS: dict[str, dict[str, bool]] = {
    "管理员": {f: True for f in FEATURES},
    "主办律师": {
        "源料管理": True,
        "图谱": True,
        "分析": True,
        "智能检索": True,
        "看板管理": True,
        "设置": False,
    },
    "协办律师": {
        "源料管理": False,
        "图谱": True,
        "分析": False,
        "智能检索": True,
        "看板管理": False,
        "设置": False,
    },
}
"""Seed matrix: an administrator keeps every feature; lawyers lose 设置."""


class InvalidRoleError(ValueError):
    """A member or matrix role is outside ``USER_ROLES``. The API layer maps it to 400."""


class InvalidFeatureError(ValueError):
    """A matrix cell names a feature outside ``FEATURES``. The API layer maps it to 400."""


class MemberNotFoundError(KeyError):
    """No member carries the id. The API layer maps it to 404."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class MemberRecord:
    """One member: identity plus the case assignment and the online flag."""

    name: str
    email: str
    role: str
    assigned_cases: list[str] = field(default_factory=list)
    online: bool = False
    created_at: str = field(default_factory=_now_iso)
    member_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])

    def to_dict(self) -> dict[str, Any]:
        """The API-facing member shape (the settings page's badge + case count)."""
        return {
            "id": self.member_id,
            "name": self.name,
            "email": self.email,
            "role": self.role,
            "assigned_cases": list(self.assigned_cases),
            "case_count": len(self.assigned_cases),
            "online": self.online,
            "created_at": self.created_at,
        }


class MemberStore:
    """Process-level store for members and the permission matrix.

    Every operation is serialized by one ``asyncio.Lock``. The store does NOT
    persist across processes; single-worker deployment is required (see the
    module docstring). Constructing a store seeds one 管理员 member, so an
    empty deployment still answers ``GET /users`` with an administrator.

    Args:
        seed_admin: Seed the default administrator member on an empty store.
    """

    def __init__(self, seed_admin: bool = True) -> None:
        self._members: dict[str, MemberRecord] = {}
        self._permissions: dict[str, dict[str, bool]] = {
            role: dict(features) for role, features in DEFAULT_PERMISSIONS.items()
        }
        self._lock = asyncio.Lock()
        if seed_admin:
            self._members["admin"] = MemberRecord(
                name="管理员", email="admin@law.local", role="管理员"
            )

    async def list_members(self) -> list[dict[str, Any]]:
        """Every member, as API-facing dicts (the settings page reads one list)."""
        async with self._lock:
            return [record.to_dict() for record in self._members.values()]

    async def create_member(
        self,
        name: str,
        email: str,
        role: str,
        assigned_cases: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create a member under a fixed enumeration role (else ``InvalidRoleError``)."""
        if not name.strip():
            raise ValueError("member name must not be empty")
        if not email.strip():
            raise ValueError("member email must not be empty")
        if role not in USER_ROLES:
            raise InvalidRoleError(f"role must be one of {USER_ROLES}, got {role!r}")
        async with self._lock:
            record = MemberRecord(
                name=name.strip(),
                email=email.strip(),
                role=role,
                assigned_cases=list(assigned_cases or []),
            )
            self._members[record.member_id] = record
            return record.to_dict()

    async def update_member(
        self,
        member_id: str,
        *,
        name: str | None = None,
        email: str | None = None,
        role: str | None = None,
        assigned_cases: list[str] | None = None,
    ) -> dict[str, Any]:
        """Update one member; only the fields the caller sends change.

        An unknown ``role`` is refused (``InvalidRoleError``) BEFORE the record
        is touched, so a rejected edit never half-applies.
        """
        if role is not None and role not in USER_ROLES:
            raise InvalidRoleError(f"role must be one of {USER_ROLES}, got {role!r}")
        async with self._lock:
            record = self._members.get(member_id)
            if record is None:
                raise MemberNotFoundError(f"Member {member_id!r} not found")
            if name is not None:
                record.name = name.strip()
            if email is not None:
                record.email = email.strip()
            if role is not None:
                record.role = role
            if assigned_cases is not None:
                record.assigned_cases = list(assigned_cases)
            return record.to_dict()

    async def get_permissions(self) -> dict[str, dict[str, bool]]:
        """The role x feature matrix, copied out so callers cannot mutate storage."""
        async with self._lock:
            return {role: dict(features) for role, features in self._permissions.items()}

    async def update_permissions(
        self, permissions: dict[str, dict[str, bool]]
    ) -> dict[str, dict[str, bool]]:
        """Save matrix edits.

        Each named role and feature is validated first (unknown names are
        ``InvalidRoleError`` / ``InvalidFeatureError``), then the per-role
        maps are replaced under the lock; a role absent from the request
        keeps its previous matrix. One bad cell refuses the whole save, so
        the matrix is never half-edited.
        """
        replacements: dict[str, dict[str, bool]] = {}
        for role, cells in permissions.items():
            if role not in USER_ROLES:
                raise InvalidRoleError(f"role must be one of {USER_ROLES}, got {role!r}")
            for feature in cells:
                if feature not in FEATURES:
                    raise InvalidFeatureError(
                        f"feature must be one of {FEATURES}, got {feature!r}"
                    )
            replacements[role] = dict(cells)
        async with self._lock:
            for role, cells in replacements.items():
                self._permissions[role] = cells
            # Copied out inside the same critical section: get_permissions()
            # takes the lock again, and asyncio.Lock is NOT reentrant.
            return {
                role: dict(features)
                for role, features in self._permissions.items()
            }


# ── Request / Response models ──────────────────────────────────────────


class MemberCreateRequest(BaseModel):
    """POST /users body."""

    name: str = Field(description="Member display name")
    email: str = Field(description="Member email address")
    role: str = Field(description="Role from the fixed enumeration")
    assigned_cases: list[str] = Field(
        default_factory=list, description="Case workspace names the member works on"
    )


class MemberUpdateRequest(BaseModel):
    """PUT /users/{id} body; every field optional, only sent fields change."""

    name: Optional[str] = Field(default=None, description="New display name")
    email: Optional[str] = Field(default=None, description="New email address")
    role: Optional[str] = Field(default=None, description="New enumeration role")
    assigned_cases: Optional[list[str]] = Field(
        default=None, description="New case assignment"
    )


class MemberResponse(BaseModel):
    """One member as the settings page renders it."""

    id: str
    name: str
    email: str
    role: str
    assigned_cases: list[str] = Field(default_factory=list)
    case_count: int = 0
    online: bool = False
    created_at: str = ""


class PermissionsResponse(BaseModel):
    """The matrix plus the two fixed vocabularies that bound it."""

    permissions: dict[str, dict[str, bool]]
    roles: list[str]
    features: list[str]


class PermissionsUpdateRequest(BaseModel):
    """PUT /permissions body: per-role feature maps, unknown keys refused."""

    permissions: dict[str, dict[str, bool]] = Field(
        description="Role x feature boolean matrix"
    )


# ── Route factory ─────────────────────────────────────────────────────


def create_member_routes(api_key: Optional[str] = None) -> APIRouter:
    """Create the ``/users`` and ``/permissions`` router.

    The store is the process-level one the lifespan constructs onto
    ``app.state.member_store``; a deployment without it answers 503 rather
    than silently building a second, empty store.
    """
    router = APIRouter(tags=["users"])

    def _store(request: Request) -> MemberStore:
        resolved = getattr(request.app.state, "member_store", None)
        if resolved is None:
            raise HTTPException(
                status_code=503,
                detail="Member store not initialized (single-worker deployment required)",
            )
        return resolved

    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("/users", response_model=list[MemberResponse], summary="Member list")
    async def list_users(request: Request, _auth=Depends(combined_auth)):
        """Members with role badge material and the per-member case count."""
        members = await _store(request).list_members()
        return [MemberResponse(**record) for record in members]

    @router.post("/users", response_model=MemberResponse, status_code=201, summary="Create member")
    async def create_user(
        body: MemberCreateRequest, request: Request, _auth=Depends(combined_auth)
    ):
        """Create a member; an enumeration-external role is 400."""
        try:
            record = await _store(request).create_member(
                body.name, body.email, body.role, body.assigned_cases
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return MemberResponse(**record)

    @router.put("/users/{user_id}", response_model=MemberResponse, summary="Update member")
    async def update_user(
        user_id: str,
        body: MemberUpdateRequest,
        request: Request,
        _auth=Depends(combined_auth),
    ):
        """Update a member's role and case assignment (404 on an unknown id)."""
        try:
            record = await _store(request).update_member(
                user_id,
                name=body.name,
                email=body.email,
                role=body.role,
                assigned_cases=body.assigned_cases,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"Member {user_id!r} not found") from exc
        except ValueError as exc:
            # InvalidRoleError (a ValueError): the closed enumeration.
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return MemberResponse(**record)

    @router.get("/permissions", response_model=PermissionsResponse, summary="Permission matrix")
    async def get_permissions(request: Request, _auth=Depends(combined_auth)):
        """The role x six-feature matrix plus the fixed vocabularies."""
        matrix = await _store(request).get_permissions()
        return PermissionsResponse(
            permissions=matrix,
            roles=list(USER_ROLES),
            features=list(FEATURES),
        )

    @router.put("/permissions", response_model=PermissionsResponse, summary="Save permission matrix")
    async def put_permissions(
        body: PermissionsUpdateRequest, request: Request, _auth=Depends(combined_auth)
    ):
        """Save matrix edits; an unknown role or feature is 400."""
        try:
            matrix = await _store(request).update_permissions(body.permissions)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return PermissionsResponse(
            permissions=matrix,
            roles=list(USER_ROLES),
            features=list(FEATURES),
        )

    return router
