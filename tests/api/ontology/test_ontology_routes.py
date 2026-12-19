"""Tests for the /ontology route family (law-case-workbench Task 5).

Tests the OntologyStore and similarity helper directly without importing
the route factory (which pulls in auth/config dependencies).
"""

import pytest


# Import store directly to avoid triggering config init via route imports.
# The OntologyStore is a pure in-memory class with no heavy dependencies.
from lightrag.api.ontology_routes import OntologyStore, _compute_similarity


@pytest.mark.offline
class TestOntologyStoreAlignments:
    """Alignment CRUD: create, list, similarity."""

    async def test_add_alignment(self):
        store = OntologyStore()
        record = await store.add_alignment("商业银行", "商业银行体系", 0.85)
        assert record["concept_a"] == "商业银行"
        assert record["concept_b"] == "商业银行体系"
        assert record["similarity"] == 0.85

    async def test_list_alignments(self):
        store = OntologyStore()
        await store.add_alignment("A", "B", 0.5)
        await store.add_alignment("C", "D", 0.7)
        aligns = await store.list_alignments()
        assert len(aligns) == 2


@pytest.mark.offline
class TestOntologyStoreConcepts:
    """Concept CRUD: add with uniqueness (409 on duplicate)."""

    async def test_add_concept(self):
        store = OntologyStore()
        name = await store.add_concept("存款利率")
        assert name == "存款利率"

    async def test_add_duplicate_raises(self):
        store = OntologyStore()
        await store.add_concept("存款利率")
        with pytest.raises(ValueError, match="already exists"):
            await store.add_concept("存款利率")

    async def test_list_concepts(self):
        store = OntologyStore()
        await store.add_concept("A")
        await store.add_concept("B")
        concepts = await store.list_concepts()
        assert "A" in concepts
        assert "B" in concepts


@pytest.mark.offline
class TestSimilarity:
    """Similarity computation."""

    def test_identical_strings(self):
        assert _compute_similarity("银行", "银行") == 1.0

    def test_no_overlap(self):
        assert _compute_similarity("abc", "xyz") == 0.0

    def test_partial_overlap(self):
        score = _compute_similarity("商业银行", "银行体系")
        assert 0 < score < 1.0

    def test_empty_string(self):
        assert _compute_similarity("", "abc") == 0.0


@pytest.mark.offline
class TestOntologyStoreClassLabels:
    """AI-extracted class labels merge."""

    async def test_add_and_get_class_labels(self):
        store = OntologyStore()
        await store.add_class_labels({"机构实体": 23, "自然人": 10})
        labels = await store.get_class_labels()
        assert labels["机构实体"] == 23
        assert labels["自然人"] == 10

    async def test_default_empty(self):
        store = OntologyStore()
        labels = await store.get_class_labels()
        assert labels == {}
