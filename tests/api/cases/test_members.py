"""Tests for the /users and /permissions routes (law-case-workbench Task 6)."""

import pytest

from lightrag.api.member_routes import MemberStore, USER_ROLES, FEATURES


@pytest.mark.offline
class TestMemberStoreCreate:
    """Member CRUD: create, list, update."""

    async def test_create_member(self):
        store = MemberStore()
        record = await store.create_member("李律师", "li@law.com", "主办律师")
        assert record["name"] == "李律师"
        assert record["email"] == "li@law.com"
        assert record["role"] == "主办律师"
        assert record["assigned_cases"] == []
        assert record["online"] is False

    async def test_create_rejects_invalid_role(self):
        store = MemberStore()
        with pytest.raises(ValueError, match="role must be one of"):
            await store.create_member("X", "x@x.com", "外部顾问")

    async def test_list_members(self):
        store = MemberStore()
        await store.create_member("A", "a@a.com", "管理员")
        await store.create_member("B", "b@b.com", "协办律师")
        members = await store.list_members()
        assert len(members) == 2


@pytest.mark.offline
class TestMemberStoreUpdate:
    """Member update: role change, case assignment."""

    async def test_update_role(self):
        store = MemberStore()
        record = await store.create_member("李律师", "li@law.com", "主办律师")
        updated = await store.update_member(record["id"], role="协办律师")
        assert updated["role"] == "协办律师"

    async def test_update_assigned_cases(self):
        store = MemberStore()
        record = await store.create_member("李律师", "li@law.com", "主办律师")
        updated = await store.update_member(record["id"], assigned_cases=["case1", "case2"])
        assert updated["assigned_cases"] == ["case1", "case2"]

    async def test_update_missing_raises(self):
        store = MemberStore()
        with pytest.raises(KeyError):
            await store.update_member("nonexistent", role="管理员")


@pytest.mark.offline
class TestPermissionsStore:
    """Permission matrix: read, update, validation."""

    async def test_default_permissions(self):
        store = MemberStore()
        perms = await store.get_permissions()
        assert "管理员" in perms
        assert "主办律师" in perms
        assert "协办律师" in perms
        # Admin has all features.
        assert all(perms["管理员"].values())

    async def test_update_permissions(self):
        store = MemberStore()
        new_perms = {
            "管理员": {f: True for f in FEATURES},
            "主办律师": {f: False for f in FEATURES},
            "协办律师": {f: False for f in FEATURES},
        }
        perms = await store.update_permissions(new_perms)
        assert not perms["主办律师"]["源料管理"]

    async def test_update_rejects_invalid_role(self):
        store = MemberStore()
        with pytest.raises(ValueError, match="role must be one of"):
            await store.update_permissions({"外部顾问": {f: True for f in FEATURES}})

    async def test_update_rejects_invalid_feature(self):
        store = MemberStore()
        with pytest.raises(ValueError, match="feature must be one of"):
            await store.update_permissions({
                "管理员": {"无效功能": True, **{f: True for f in FEATURES}}
            })
