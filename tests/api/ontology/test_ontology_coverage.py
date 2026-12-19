"""Tests for ontology coverage stats derivation (amend Task 16).

Spec: Ontology Coverage Stats — GET /ontology/classes SHALL carry the data
needed by the ontology page stat cards; coverage is a derived value with no
independent storage, and is 0 when there are no entities.
"""

import pytest

from lightrag.api.ontology_routes import derive_coverage_stats


@pytest.mark.offline
class TestDeriveCoverageStats:
    def test_stats_keys_and_counts(self):
        stats = derive_coverage_stats(
            concepts=["存款利率", "票据贴现", "存款利率"],
            alignments=[{"concept_a": "A", "concept_b": "B"}],
            classified_entities=8,
            total_entities=10,
        )
        assert {"atomic_concepts", "alignments", "coverage"} <= stats.keys()
        # Concepts are counted uniquely.
        assert stats["atomic_concepts"] == 2
        assert stats["alignments"] == 1
        assert stats["coverage"] == pytest.approx(0.8)

    def test_coverage_is_zero_with_no_entities(self):
        stats = derive_coverage_stats(
            concepts=[], alignments=[], classified_entities=0, total_entities=0
        )
        assert stats["coverage"] == 0
        assert stats["atomic_concepts"] == 0
        assert stats["alignments"] == 0

    def test_coverage_never_exceeds_one(self):
        """A stale classified count must not push coverage above 1."""
        stats = derive_coverage_stats(
            concepts=["A"], alignments=[], classified_entities=15, total_entities=10
        )
        assert stats["coverage"] == 1.0

    def test_coverage_is_derived_not_stored(self):
        """Same inputs always produce the same value (pure derivation)."""
        a = derive_coverage_stats(["A", "B"], [], 3, 4)
        b = derive_coverage_stats(["A", "B"], [], 3, 4)
        assert a == b
        assert a["classified_entities"] == 3
        assert a["total_entities"] == 4
