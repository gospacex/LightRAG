# lightrag/api/member_routes.py
"""/users and /permissions route family for the law-case-workbench settings page.

Endpoints:
  GET    /users           — member list (name, email, role, case count, online)
  POST   /users           — create member
  PUT    /users/{id}      — update member (role, case assignment)
  GET    /permissions     — role × feature matrix (read)
  PUT    /permissions     — save matrix (write)

Roles: fixed enumeration (管理员, 主办律师, 协办律师).
Features: fixed six (源料管理, 图谱, 分析, 智能检索, 看板管理, 设置).
Process-level in-memory store; single-worker constraint.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.utils import logger


# ── Constants ──────────────────────────────────────────────────────────

USER_ROLES = ("管理员", "主办律师", "协办律师")
FEATURES = ("源料管理", "图谱", "分析", "智能检索", "看板管理", "设置")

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


# ── Store ──────────────────────────────────────────────────────────────


class MemberStore:
    """Process-level store for members and permissions."""

    def __init__(self) -> None:
        self._members: dict[str, dict[str, Any]] = {}
        self._permissions: dict[str, dict[str, bool]] = {
            r: dict(f) for r, f in DEFAULT_PERMISSIONS.items()
        }
        self._lock = asyncio.Lock()

    async def list_members(self) -> list[dict[str, Any]]:
        async with self._lock:
            return list(self._members.values())

    async def create_member(self, name: str, email: str, role: str,
                            assigned_cases: list[str] | None = None) -> dict[str, Any]:
        if role not in USER_ROLES:
            raise ValueError(f"role must be one of {USER_ROLES}, got {role!r}")
        async with self._lock:
            member_id = uuid.uuid4().hex[:12]
            record = {
                "id": member_id,
                "name": name,
                "email": email,
                "role": role,
                "assigned_cases": assigned_cases or [],
                "online": False,
            }
            self._members[member_id] = record
            return record

    async def update_member(self, member_id: str, *, name: str | None = None,
                            email: str | None = None, role: str | None = None,
                            assigned_cases: list[str] | None = None) -> dict[str, Any]:
        async with self._lock:
            record = self._members.get(member_id)
            if record is None:
                raise KeyError(f"Member {member_id!r} not found")
            if name is not None:
                record["name"] = name
            if email is not None:
                record["email"] = email
            if role is not None:
                if role not in USER_ROLES:
                    raise ValueError(f"role must be one of {USER_ROLES}, got {role!r}")
                record["role"] = role
            if assigned_cases is not None:
                record["assigned_cases"] = assigned_cases
            return record

    async def get_permissions(self) -> dict[str, dict[str, bool]]:
        async with self._lock:
            return {r: dict(f) for r, f in self._permissions.items()}

    async def update_permissions(self, permissions: dict[str, dict[str, bool]]) -> dict[str, dict[str, bool]]:
        # Validate roles and features.
        for role, features in permissions.items():
            if role not in USER_ROLES:
                raise ValueError(f"role must be one of {USER_ROLES}, got {role!r}")
            for feat in features:
                if feat not in FEATURES:
                    raise ValueError(f"feature must be one of {FEATURES}, got {feat!r}")
        async with self._lock:
            self._permissions = {r: dict(f) for r, f in permissions.items()}
            return {r: dict(f) for r, f in self._permissions.items()}


# ── Request / Response models ──────────────────────────────────────────


class MemberCreateRequest(BaseModel):
    name: str = Field(description="Member name")
    email: str = Field(description="Member email")
    role: str = Field(description="Role (管理员/主办律师/协办律师)")
    assigned_cases: list[str] = Field(
        default_factory=list, description="Assigned case workspace names"
    )


class MemberUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None)
    email: Optional[str] = Field(default=None)
    role: Optional[str] = Field(default=None)
    assigned_cases: Optional[list[str]] = Field(default=None)


class MemberResponse(BaseModel):
    id: str
    name: str
    email: str
    role: str
    assigned_cases: list[str] = Field(default_factory=list)
    online: bool = False


class PermissionsResponse(BaseModel):
    permissions: dict[str, dict[str, bool]]
    roles: list[str]
    features: list[str]


class PermissionsUpdateRequest(BaseModel):
    permissions: dict[str, dict[str, bool]] = Field(
        description="Role × feature boolean matrix"
    )


# ── Route factory ──────────────────────────────────────────────────────


def create_member_routes(api_key: Optional[str] = None):
    """Create the /users and /permissions router."""
    router = APIRouter(tags=["users"])
    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    def _store(request: Request) -> MemberStore:
        store = getattr(request.app.state, "member_store", None)
        if store is None:
            raise HTTPException(status_code=503, detail="Member store not initialized")
        return store

    # ── GET /users ─────────────────────────────────────────────────────

    @router.get("/users", response_model=list[MemberResponse])
    async def list_users(request: Request = None, _auth=Depends(combined_auth)):
        """Return member list with role badges and case counts."""
        store = _store(request)
        members = await store.list_members()
        return [MemberResponse(**m) for m in members]

    # ── POST /users ────────────────────────────────────────────────────

    @router.post("/users", response_model=MemberResponse, status_code=201)
    async def create_user(body: MemberCreateRequest,
                          request: Request = None, _auth=Depends(combined_auth)):
        """Create a new member."""
        store = _store(request)
        try:
            record = await store.create_member(
                body.name, body.email, body.role, body.assigned_cases
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return MemberResponse(**record)

    # ── PUT /users/{id} ────────────────────────────────────────────────

    @router.put("/users/{user_id}", response_model=MemberResponse)
    async def update_user(user_id: str, body: MemberUpdateRequest,
                          request: Request = None, _auth=Depends(combined_auth)):
        """Update member (role, case assignment, etc.)."""
        store = _store(request)
        try:
            record = await store.update_member(
                user_id,
                name=body.name,
                email=body.email,
                role=body.role,
                assigned_cases=body.assigned_cases,
            )
        except KeyError:
            raise HTTPException(status_code=404, detail=f"Member {user_id!r} not found")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return MemberResponse(**record)

    # ── GET /permissions ──────────────────────────────────────────────

    @router.get("/permissions", response_model=PermissionsResponse)
    async def get_permissions(request: Request = None, _auth=Depends(combined_auth)):
        """Return role × feature permission matrix."""
        store = _store(request)
        perms = await store.get_permissions()
        return PermissionsResponse(
            permissions=perms,
            roles=list(USER_ROLES),
            features=list(FEATURES),
        )

    # ── PUT /permissions ──────────────────────────────────────────────

    @router.put("/permissions", response_model=PermissionsResponse)
    async def update_permissions(body: PermissionsUpdateRequest,
                                 request: Request = None, _auth=Depends(combined_auth)):
        """Save permission matrix modifications."""
        store = _store(request)
        try:
            perms = await store.update_permissions(body.permissions)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return PermissionsResponse(
            permissions=perms,
            roles=list(USER_ROLES),
            features=list(FEATURES),
        )

    return router
