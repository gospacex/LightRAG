"""Tests for the /users and /permissions routes (law-case-workbench Task 6).

The member store (members + role x feature matrix) is process-level with one
``asyncio.Lock``. These tests pin:

- the seeded administrator on an empty store (GET /users is never empty);
- member CRUD: create, list, update role + case assignment, 404 unknown id;
- the closed role enumeration: an enum-external role is 400 on create AND on
  update (never half-applied), for members and for the matrix alike;
- the fixed six-feature matrix: read, save, persistence across calls, and
  failure closed on an unknown feature cell.

Route-level assertions drive the real router over ASGI; store-level cases pin
the exceptions the routes map to 400/404, so a mapping regression fails here
rather than silently returning 200.
"""

from __future__ import annotations

import sys

import httpx
import pytest
from fastapi import FastAPI

from lightrag.api.member_routes import (
    DEFAULT_PERMISSIONS,
    FEATURES,
    MemberNotFoundError,
    MemberStore,
    USER_ROLES,
)

pytestmark = pytest.mark.offline


# ── Store-level: the exceptions the routes map to 400 / 404 ────────────


async def test_create_member_stores_fields_and_case_count():
    """A created member is readable with its role, email and case count."""
    store = MemberStore(seed_admin=False)
    record = await store.create_member(
        "李律师", "li@law.com", "主办律师", ["case-1", "case-2"]
    )
    assert record["name"] == "李律师"
    assert record["email"] == "li@law.com"
    assert record["role"] == "主办律师"
    assert record["assigned_cases"] == ["case-1", "case-2"]
    assert record["case_count"] == 2
    assert record["online"] is False


async def test_create_rejects_enum_external_role():
    """Membership is closed: an unknown role is refused before storage."""
    store = MemberStore(seed_admin=False)
    with pytest.raises(ValueError, match="role must be one of"):
        await store.create_member("外部顾问", "x@x.com", "外部顾问")


async def test_update_role_and_case_assignment():
    """PUT /users/{id} material: role change and case reassignment."""
    store = MemberStore(seed_admin=False)
    record = await store.create_member("李律师", "li@law.com", "主办律师")
    updated = await store.update_member(
        record["id"], role="协办律师", assigned_cases=["case-9"]
    )
    assert updated["role"] == "协办律师"
    assert updated["assigned_cases"] == ["case-9"]
    assert updated["case_count"] == 1


async def test_update_rejects_enum_external_role_without_touching_record():
    """A rejected role edit leaves the stored member unchanged (fail closed)."""
    store = MemberStore(seed_admin=False)
    record = await store.create_member("李律师", "li@law.com", "主办律师")
    with pytest.raises(ValueError, match="role must be one of"):
        await store.update_member(record["id"], role="外部顾问")
    unchanged = await store.update_member(record["id"])
    assert unchanged["role"] == "主办律师"


async def test_update_missing_member_raises():
    """An unknown member id is the 404 the route maps."""
    store = MemberStore(seed_admin=False)
    with pytest.raises(MemberNotFoundError):
        await store.update_member("nope", role="管理员")


async def test_seeded_admin_makes_the_board_never_empty():
    """A fresh store seeds one 管理员 member; GET /users returns it."""
    store = MemberStore()
    members = await store.list_members()
    assert len(members) == 1
    assert members[0]["role"] == "管理员"
    assert members[0]["case_count"] == 0


# ── Permission matrix ───────────────────────────────────────────────────


async def test_default_matrix_covers_every_role_and_feature():
    """The seed matrix is complete: three roles x six features, all bool."""
    store = MemberStore(seed_admin=False)
    matrix = await store.get_permissions()
    assert set(matrix) == set(USER_ROLES)
    for role, cells in matrix.items():
        assert set(cells) == set(FEATURES)
        assert all(isinstance(value, bool) for value in cells.values())
    assert matrix["管理员"] == DEFAULT_PERMISSIONS["管理员"]


async def test_matrix_read_returns_a_copy():
    """Callers cannot mutate storage through the returned matrix."""
    store = MemberStore(seed_admin=False)
    matrix = await store.get_permissions()
    matrix["管理员"]["图谱"] = False
    stored = await store.get_permissions()
    assert stored["管理员"]["图谱"] is True


async def test_matrix_save_persists_across_reads():
    """PUT /permissions material: the saved cell survives the next GET."""
    store = MemberStore(seed_admin=False)
    saved = await store.update_permissions(
        {"协办律师": {"图谱": True, "源料管理": False}}
    )
    assert saved["协办律师"]["图谱"] is True
    assert saved["协办律师"]["源料管理"] is False
    reread = await store.get_permissions()
    assert reread["协办律师"]["图谱"] is True


async def test_matrix_save_keeps_untouched_roles():
    """Saving one role leaves the other roles' cells as they were."""
    store = MemberStore(seed_admin=False)
    before = await store.get_permissions()
    await store.update_permissions({"协办律师": {"设置": True}})
    after = await store.get_permissions()
    assert after["管理员"] == before["管理员"]


async def test_matrix_save_rejects_enum_external_role():
    """The matrix role enumeration is closed, like the member roles."""
    store = MemberStore(seed_admin=False)
    with pytest.raises(ValueError, match="role must be one of"):
        await store.update_permissions({"外部顾问": {f: True for f in FEATURES}})


async def test_matrix_save_rejects_unknown_feature():
    """A cell naming a seventh feature refuses the whole save."""
    store = MemberStore(seed_admin=False)
    with pytest.raises(ValueError, match="feature must be one of"):
        await store.update_permissions({"管理员": {"访客管理": True}})


# ── Route-level: the HTTP mapping of the same behaviors ─────────────────


@pytest.fixture
def member_factory(monkeypatch):
    """Import the router factory lazily: utils_api parses server argv at
    import time, and collection must not depend on pytest's argv."""
    original_argv = sys.argv.copy()
    monkeypatch.setattr(sys, "argv", ["lightrag-server"])
    monkeypatch.setattr("lightrag.api.utils_api.auth_configured", False)
    monkeypatch.delenv("LIGHTRAG_API_KEY", raising=False)
    try:
        from lightrag.api.member_routes import create_member_routes

        yield create_member_routes
    finally:
        monkeypatch.setattr(sys, "argv", original_argv)


def _app_with_store(create_member_routes, store: MemberStore) -> FastAPI:
    """The router over a fresh app carrying one real store on app.state."""
    app = FastAPI()
    app.state.member_store = store
    app.include_router(create_member_routes(None))
    return app


async def _call(app, method, path, json_body=None):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://lightrag.test"
    ) as client:
        return await client.request(method, path, json=json_body)


async def test_route_create_then_list_shows_member_with_case_count(member_factory):
    """POST then GET /users: the created member shows with role and count."""
    app = _app_with_store(member_factory, MemberStore(seed_admin=False))
    created = await _call(
        app,
        "POST",
        "/users",
        json_body={
            "name": "李律师",
            "email": "li@law.com",
            "role": "主办律师",
            "assigned_cases": ["case-1", "case-2"],
        },
    )
    assert created.status_code == 201
    assert created.json()["case_count"] == 2

    listed = await _call(app, "GET", "/users")
    assert listed.status_code == 200
    members = listed.json()
    assert [m["name"] for m in members] == ["李律师"]
    assert members[0]["role"] == "主办律师"
    assert members[0]["assigned_cases"] == ["case-1", "case-2"]


async def test_route_create_with_enum_external_role_is_400(member_factory):
    """Membership is closed over HTTP too: unknown role -> 400."""
    app = _app_with_store(member_factory, MemberStore(seed_admin=False))
    response = await _call(
        app,
        "POST",
        "/users",
        json_body={"name": "外部顾问", "email": "x@x.com", "role": "外部顾问"},
    )
    assert response.status_code == 400
    assert "role must be one of" in response.json()["detail"]


async def test_route_update_role_and_assignment(member_factory):
    """PUT /users/{id}: role change and case assignment are both reflected."""
    store = MemberStore(seed_admin=False)
    app = _app_with_store(member_factory, store)
    record = await store.create_member("李律师", "li@law.com", "主办律师")

    updated = await _call(
        app,
        "PUT",
        f"/users/{record['id']}",
        json_body={"role": "协办律师", "assigned_cases": ["case-9"]},
    )
    assert updated.status_code == 200
    assert updated.json()["role"] == "协办律师"
    assert updated.json()["case_count"] == 1

    listed = (await _call(app, "GET", "/users")).json()
    assert listed[0]["role"] == "协办律师"
    assert listed[0]["assigned_cases"] == ["case-9"]


async def test_route_update_unknown_member_is_404(member_factory):
    """PUT on an unknown id is the 404, not a silent no-op."""
    app = _app_with_store(member_factory, MemberStore(seed_admin=False))
    response = await _call(app, "PUT", "/users/unknown", json_body={"role": "管理员"})
    assert response.status_code == 404


async def test_route_update_enum_external_role_is_400(member_factory):
    """PUT with an unknown role is refused, and the member keeps its role."""
    store = MemberStore(seed_admin=False)
    app = _app_with_store(member_factory, store)
    record = await store.create_member("李律师", "li@law.com", "主办律师")

    response = await _call(
        app, "PUT", f"/users/{record['id']}", json_body={"role": "外部顾问"}
    )
    assert response.status_code == 400

    listed = (await _call(app, "GET", "/users")).json()
    assert listed[0]["role"] == "主办律师"


async def test_route_permissions_read_then_save_then_reread(member_factory):
    """PUT /permissions then GET /permissions: the saved cell persists."""
    store = MemberStore(seed_admin=False)
    app = _app_with_store(member_factory, store)

    saved = await _call(
        app,
        "PUT",
        "/permissions",
        json_body={"permissions": {"协办律师": {"图谱": True}}},
    )
    assert saved.status_code == 200
    assert saved.json()["permissions"]["协办律师"]["图谱"] is True
    assert saved.json()["roles"] == list(USER_ROLES)
    assert saved.json()["features"] == list(FEATURES)

    reread = await _call(app, "GET", "/permissions")
    assert reread.status_code == 200
    assert reread.json()["permissions"]["协办律师"]["图谱"] is True
    assert reread.json()["permissions"]["管理员"]["设置"] is True


async def test_route_permissions_save_with_enum_external_role_is_400(member_factory):
    """The matrix role enumeration is closed over HTTP: unknown role -> 400."""
    app = _app_with_store(member_factory, MemberStore(seed_admin=False))
    response = await _call(
        app,
        "PUT",
        "/permissions",
        json_body={"permissions": {"外部顾问": {f: True for f in FEATURES}}},
    )
    assert response.status_code == 400
    assert "role must be one of" in response.json()["detail"]


async def test_route_permissions_save_with_unknown_feature_is_400(member_factory):
    """A seventh feature cell refuses the whole matrix save."""
    app = _app_with_store(member_factory, MemberStore(seed_admin=False))
    response = await _call(
        app,
        "PUT",
        "/permissions",
        json_body={"permissions": {"管理员": {"访客管理": True}}},
    )
    assert response.status_code == 400
    assert "feature must be one of" in response.json()["detail"]


async def test_route_seeded_admin_served_without_any_setup(member_factory):
    """The empty deployment answer: GET /users returns the seeded admin."""
    app = _app_with_store(member_factory, MemberStore())
    response = await _call(app, "GET", "/users")
    assert response.status_code == 200
    members = response.json()
    assert len(members) == 1
    assert members[0]["role"] == "管理员"
    assert members[0]["case_count"] == 0
