"""Tests for the process-level case registry (law-case-workbench Task 1)."""

import pytest

from lightrag.api.case_registry import CaseRegistry, CASE_STATUSES, DEFAULT_STATUS


@pytest.mark.offline
class TestCaseRegistryCreate:
    """Case creation: registers workspace, writes registry entry."""

    async def test_create_case(self):
        reg = CaseRegistry()
        record = await reg.create(
            workspace="case_alpha",
            title="Alpha Case",
            case_number="2026-001",
            status="调查中",
            lead_lawyer="张律师",
        )
        assert record.workspace == "case_alpha"
        assert record.title == "Alpha Case"
        assert record.status == "调查中"
        assert record.uploaded_count == 0
        assert record.ai_analysis_ratio == 0.0

    async def test_create_rejects_empty_title(self):
        reg = CaseRegistry()
        with pytest.raises(ValueError, match="title must not be empty"):
            await reg.create(workspace="case_x", title="  ")

    async def test_create_rejects_duplicate_workspace(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_dup", title="First")
        with pytest.raises(ValueError, match="already a case"):
            await reg.create(workspace="case_dup", title="Second")


@pytest.mark.offline
class TestCaseRegistryRead:
    """Case reads: get, list, stats."""

    async def test_get_case(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_get", title="Get Case")
        record = await reg.get("case_get")
        assert record is not None
        assert record.title == "Get Case"

    async def test_get_missing_returns_none(self):
        reg = CaseRegistry()
        assert await reg.get("nonexistent") is None

    async def test_list_all(self):
        reg = CaseRegistry()
        await reg.create(workspace="c1", title="C1")
        await reg.create(workspace="c2", title="C2", status="审理中")
        cases = await reg.list_cases()
        assert len(cases) == 2

    async def test_list_filter_by_status(self):
        reg = CaseRegistry()
        await reg.create(workspace="c1", title="C1", status="待立案")
        await reg.create(workspace="c2", title="C2", status="审理中")
        cases = await reg.list_cases(status="审理中")
        assert len(cases) == 1
        assert cases[0].workspace == "c2"

    async def test_stats(self):
        reg = CaseRegistry()
        await reg.create(workspace="c1", title="C1", status="待立案")
        await reg.create(workspace="c2", title="C2", status="待立案")
        await reg.create(workspace="c3", title="C3", status="审理中")
        stats = await reg.stats()
        assert stats["total"] == 3
        assert stats["status_counts"]["待立案"] == 2
        assert stats["status_counts"]["审理中"] == 1


@pytest.mark.offline
class TestCaseRegistryUpdate:
    """Case update: status is human-editable, no automatic transition."""

    async def test_update_status(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_upd", title="Upd", status="待立案")
        record = await reg.update("case_upd", status="已结案")
        assert record.status == "已结案"

    async def test_update_rejects_invalid_status(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_inv", title="Inv")
        with pytest.raises(ValueError, match="status must be one of"):
            await reg.update("case_inv", status="外部顾问")

    async def test_update_missing_raises(self):
        reg = CaseRegistry()
        with pytest.raises(KeyError):
            await reg.update("nonexistent", status="审理中")


@pytest.mark.offline
class TestCaseRegistryDelete:
    """Case deletion: removes from registry."""

    async def test_delete_case(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_del", title="Del")
        record = await reg.delete("case_del")
        assert record.workspace == "case_del"
        assert await reg.get("case_del") is None

    async def test_delete_missing_raises(self):
        reg = CaseRegistry()
        with pytest.raises(KeyError):
            await reg.delete("nonexistent")


@pytest.mark.offline
class TestCaseRegistryMirrorRefresh:
    """Mirror field refresh: upload event refreshes uploaded_count."""

    async def test_refresh_uploaded_count(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_mirror", title="Mirror")
        await reg.refresh_mirror("case_mirror", uploaded_count=5)
        record = await reg.get("case_mirror")
        assert record.uploaded_count == 5

    async def test_refresh_ai_ratio(self):
        reg = CaseRegistry()
        await reg.create(workspace="case_ratio", title="Ratio")
        await reg.refresh_mirror("case_ratio", ai_analysis_ratio=0.75)
        record = await reg.get("case_ratio")
        assert record.ai_analysis_ratio == 0.75

    async def test_refresh_ignores_unknown_workspace(self):
        reg = CaseRegistry()
        # Should not raise for unknown workspace.
        await reg.refresh_mirror("nonexistent", uploaded_count=1)
