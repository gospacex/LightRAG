# lightrag/api/case_registry.py
"""Process-level case registry for the law-case-workbench.

One process serves several cases: every case is a LightRAG workspace, and
the registry stores case metadata plus mirror statistics (uploaded_count,
ai_analysis_ratio). The registry is process-level (in-memory): case
management requires single-worker deployment; multi-worker inconsistency is
a known limitation documented in the deployment docs.

Key = workspace name. Mirror fields are refreshed on document events
(upload success, delete completion, pipeline status flip) and may
temporarily stale — the next event heals them.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from lightrag.utils import logger, normalize_server_workspace, validate_workspace

# Case status enumeration — fixed, no automatic transitions.
CASE_STATUSES = ("待立案", "调查中", "审理中", "已结案")
DEFAULT_STATUS = "待立案"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class CaseRecord:
    """One case's metadata + mirror statistics."""

    workspace: str
    title: str
    case_number: str = ""
    status: str = DEFAULT_STATUS
    deadline: str = ""
    lead_lawyer: str = ""
    amount: str = ""
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    # Mirror statistics — refreshed on document events, may be briefly stale.
    uploaded_count: int = 0
    ai_analysis_ratio: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "workspace": self.workspace,
            "title": self.title,
            "case_number": self.case_number,
            "status": self.status,
            "deadline": self.deadline,
            "lead_lawyer": self.lead_lawyer,
            "amount": self.amount,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "uploaded_count": self.uploaded_count,
            "ai_analysis_ratio": self.ai_analysis_ratio,
        }


class CaseRegistry:
    """Process-level case registry: key=workspace name.

    All operations are serialized by an asyncio.Lock. The registry does
    NOT persist across processes; single-worker deployment is required.
    """

    def __init__(self) -> None:
        self._cases: dict[str, CaseRecord] = {}
        self._lock = asyncio.Lock()

    async def create(
        self,
        workspace: str,
        title: str,
        case_number: str = "",
        status: str = DEFAULT_STATUS,
        deadline: str = "",
        lead_lawyer: str = "",
        amount: str = "",
    ) -> CaseRecord:
        """Register a new case.

        Raises:
            ValueError: title is empty, workspace name invalid, or workspace
                already registered.
        """
        if not title or not title.strip():
            raise ValueError("title must not be empty")
        workspace = normalize_server_workspace(workspace)
        validate_workspace(workspace)
        async with self._lock:
            if workspace in self._cases:
                raise ValueError(f"workspace {workspace!r} is already a case")
            record = CaseRecord(
                workspace=workspace,
                title=title.strip(),
                case_number=case_number,
                status=status,
                deadline=deadline,
                lead_lawyer=lead_lawyer,
                amount=amount,
            )
            self._cases[workspace] = record
            logger.info("Case registered: workspace=%s title=%s", workspace, record.title)
            return record

    async def get(self, workspace: str) -> CaseRecord | None:
        """Return the case record for a workspace, or None."""
        workspace = normalize_server_workspace(workspace)
        async with self._lock:
            return self._cases.get(workspace)

    async def list_cases(self, status: str | None = None) -> list[CaseRecord]:
        """List cases, optionally filtered by status."""
        async with self._lock:
            cases = list(self._cases.values())
        if status is not None:
            cases = [c for c in cases if c.status == status]
        return cases

    async def update(
        self,
        workspace: str,
        *,
        title: str | None = None,
        case_number: str | None = None,
        status: str | None = None,
        deadline: str | None = None,
        lead_lawyer: str | None = None,
        amount: str | None = None,
    ) -> CaseRecord:
        """Update editable fields on an existing case."""
        workspace = normalize_server_workspace(workspace)
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                raise KeyError(f"workspace {workspace!r} is not a registered case")
            if title is not None:
                if not title.strip():
                    raise ValueError("title must not be empty")
                record.title = title.strip()
            if case_number is not None:
                record.case_number = case_number
            if status is not None:
                if status not in CASE_STATUSES:
                    raise ValueError(
                        f"status must be one of {CASE_STATUSES}, got {status!r}"
                    )
                record.status = status
            if deadline is not None:
                record.deadline = deadline
            if lead_lawyer is not None:
                record.lead_lawyer = lead_lawyer
            if amount is not None:
                record.amount = amount
            record.updated_at = _now_iso()
            return record

    async def delete(self, workspace: str) -> CaseRecord:
        """Remove a case from the registry (workspace unregistration).

        Raises:
            KeyError: workspace is not a registered case.
        """
        workspace = normalize_server_workspace(workspace)
        async with self._lock:
            record = self._cases.pop(workspace, None)
            if record is None:
                raise KeyError(f"workspace {workspace!r} is not a registered case")
            logger.info("Case unregistered: workspace=%s title=%s", workspace, record.title)
            return record

    async def refresh_mirror(
        self,
        workspace: str,
        *,
        uploaded_count: int | None = None,
        ai_analysis_ratio: float | None = None,
    ) -> None:
        """Refresh mirror statistics fields after a document event.

        Called by the document routes on upload success, delete completion,
        and pipeline status flip. Fields are best-effort: stale values heal
        on the next event.
        """
        workspace = normalize_server_workspace(workspace)
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                return
            if uploaded_count is not None:
                record.uploaded_count = uploaded_count
            if ai_analysis_ratio is not None:
                record.ai_analysis_ratio = ai_analysis_ratio
            record.updated_at = _now_iso()

    async def stats(self) -> dict[str, Any]:
        """Aggregate stats for the kanban: total + per-status counts."""
        async with self._lock:
            cases = list(self._cases.values())
        status_counts: dict[str, int] = {}
        for c in cases:
            status_counts[c.status] = status_counts.get(c.status, 0) + 1
        return {
            "total": len(cases),
            "status_counts": status_counts,
        }
