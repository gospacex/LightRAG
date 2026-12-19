# lightrag/api/document_ai_ops.py
"""Pure helpers for the source-page AI operations (law-case-workbench Task 15).

- ``build_clean_summary`` describes the result of an AI Markdown-clean task.
- ``derive_okf_ready`` decides whether a document has enough graph attribution
  to flip its OKF derived view to ready.
- ``ai_clean_version`` builds the version record a clean task appends.

These are deliberately free of HTTP and storage dependencies so the write-back
and flip semantics are testable offline. The HTTP endpoints in
``document_ext_routes.py`` delegate the durable writes; a failed task writes
nothing, so no half-product is left and the task can be retried.
"""

from __future__ import annotations

from typing import Any


def build_clean_summary(
    original: str, cleaned: str, fixes: int, data_points: int
) -> dict[str, Any]:
    """Summarize an AI-clean result. Requires non-empty original content."""
    if not original or not original.strip():
        raise ValueError("content must not be empty")
    return {
        "fixes": int(fixes or 0),
        "data_points": int(data_points or 0),
        "changed": original != cleaned,
    }


def derive_okf_ready(entity_count: int, relation_count: int, chunk_count: int) -> bool:
    """A document is OKF-ready when it contributes at least one graph element."""
    return (entity_count or 0) + (relation_count or 0) + (chunk_count or 0) > 0


def ai_clean_version(summary: str, fixes: int, data_points: int) -> dict[str, Any]:
    """Build the version-record payload appended after a successful clean."""
    return {
        "kind": "ai-clean",
        "content_summary": summary,
        "fixes": int(fixes or 0),
        "data_points": int(data_points or 0),
    }
