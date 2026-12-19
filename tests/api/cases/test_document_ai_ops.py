"""Tests for source AI operations (law-case-workbench Task 15).

Pure helpers behind POST /documents/{id}/markdown/clean and
POST /documents/{id}/okf/generate. Kept independent of the route factory so
the write-back / flip semantics are testable offline with no HTTP app.
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.offline


def test_clean_summary_counts_fixes_and_data_points():
    from lightrag.api.document_ai_ops import build_clean_summary

    summary = build_clean_summary(
        original="第一章 行业概述\n2024年...",
        cleaned="## 第一章 行业概述\n- 2024年...",
        fixes=3,
        data_points=12,
    )
    assert summary["fixes"] == 3
    assert summary["data_points"] == 12
    assert summary["changed"] is True


def test_clean_summary_no_change():
    from lightrag.api.document_ai_ops import build_clean_summary

    summary = build_clean_summary(original="same", cleaned="same", fixes=0, data_points=0)
    assert summary["changed"] is False


def test_clean_requires_content():
    from lightrag.api.document_ai_ops import build_clean_summary

    with pytest.raises(ValueError, match="content"):
        build_clean_summary(original="", cleaned="", fixes=0, data_points=0)


def test_okf_flip_when_graph_contribution_present():
    from lightrag.api.document_ai_ops import derive_okf_ready

    assert derive_okf_ready(entity_count=128, relation_count=342, chunk_count=56) is True
    assert derive_okf_ready(entity_count=0, relation_count=0, chunk_count=0) is False


def test_okf_flip_partial_contribution():
    from lightrag.api.document_ai_ops import derive_okf_ready

    assert derive_okf_ready(entity_count=1, relation_count=0, chunk_count=0) is True


def test_version_kind_for_ai_clean():
    from lightrag.api.document_ai_ops import ai_clean_version

    version = ai_clean_version(summary="cleaned", fixes=3, data_points=12)
    assert version["kind"] == "ai-clean"
    assert version["content_summary"] == "cleaned"
