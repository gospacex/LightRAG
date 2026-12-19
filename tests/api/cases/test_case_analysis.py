"""Tests for analysis-page conversation support (law-case-workbench Task 13).

Covers the pure helpers that back the analysis page:
- preset prompt templates (quick buttons) map to scoped /query prompts
- case entity side panel derives entities from a case's graph data
- evidence progress derives from registry mirror fields + graph coverage
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.offline


def test_prompt_templates_cover_quick_actions():
    from lightrag.api.case_routes import CASE_PROMPT_TEMPLATES

    assert "质证提纲" in CASE_PROMPT_TEMPLATES
    assert "资金流向" in CASE_PROMPT_TEMPLATES
    assert "类似判例" in CASE_PROMPT_TEMPLATES
    for prompt in CASE_PROMPT_TEMPLATES.values():
        assert isinstance(prompt, str) and prompt.strip()


def test_prompt_template_is_nonempty_and_distinct():
    from lightrag.api.case_routes import CASE_PROMPT_TEMPLATES

    values = list(CASE_PROMPT_TEMPLATES.values())
    assert len(values) == len(set(values))  # no duplicate prompts


def test_case_entities_from_graph_data():
    from lightrag.api.case_routes import extract_case_entities

    graph = {
        "entities": {
            "被告人A": {"entity_type": "PERSON", "description": "法定代表人"},
            "涉案公司甲": {"entity_type": "ORGANIZATION", "description": ""},
        },
        "relations": [],
    }
    entities = extract_case_entities(graph)
    assert any(e["name"] == "被告人A" for e in entities)
    assert all("name" in e and "entity_type" in e for e in entities)


def test_case_entities_empty_graph():
    from lightrag.api.case_routes import extract_case_entities

    assert extract_case_entities({"entities": {}, "relations": []}) == []


def test_evidence_progress_derives_from_mirror_and_graph():
    from lightrag.api.case_routes import build_evidence_progress

    progress = build_evidence_progress(
        uploaded_count=12,
        ai_analysis_ratio=0.58,
        graph_entity_count=328,
    )
    assert progress["uploaded_count"] == 12
    assert progress["ai_analysis_ratio"] == 0.58
    assert progress["graph_entity_count"] == 328


def test_evidence_progress_ratio_clamped():
    from lightrag.api.case_routes import build_evidence_progress

    progress = build_evidence_progress(uploaded_count=0, ai_analysis_ratio=1.7, graph_entity_count=0)
    assert 0.0 <= progress["ai_analysis_ratio"] <= 1.0
