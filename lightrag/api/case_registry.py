# lightrag/api/case_registry.py
"""Process-level case registry for the law-case-workbench.

One process serves several cases: every case IS a LightRAG workspace, and
this registry stores a case's metadata plus mirror statistics under the
workspace name. The registry is process-level (an in-memory dict guarded by
one ``asyncio.Lock``): case management MUST run on a single worker — under a
multi-worker deployment each worker holds its own registry and the kanban
board would show a per-worker slice. That is a deployment constraint
(documented), not a runtime check.

Lifecycle linkage with the Wave 1 workspace registry (``workspace_registry``):

- creating a case preheats the workspace through its ``get_or_create``
  channel, so the case's rag instance exists from the moment the case does;
- deleting a case unregisters the workspace through ``WorkspaceRegistry.remove``
  — a busy pipeline (``WorkspaceBusyError``) keeps BOTH the case record and
  the workspace entry: fail-closed, data retained, retryable once idle;
- mirror statistics (``uploaded_count`` / ``ai_analysis_ratio``) are refreshed
  by ``refresh_mirror`` on document events — upload success, delete
  completion, pipeline status flip — and are allowed to be briefly stale:
  the next event heals them, so a failed refresh never blocks a caller.

The case id IS the workspace name (the registry key); ``/cases/{case_id}``
routes pass it straight through, and case switching rides the per-request
workspace resolution channel on top of it.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from lightrag.api.workspace_registry import (
    WorkspaceBusyError,
    WorkspaceNotFoundError,
    validate_workspace_name,
)
from lightrag.base import DocStatus
from lightrag.utils import logger

if TYPE_CHECKING:  # pragma: no cover - typing only; keeps the import light
    from lightrag.api.workspace_registry import WorkspaceRegistry

CASE_STATUSES = ("待立案", "调查中", "审理中", "已结案")
"""The closed case-status vocabulary (the kanban lanes); no automatic transitions."""

DEFAULT_CASE_STATUS = CASE_STATUSES[0]
"""Status of a case at creation; transitions are lawyer-decided, never automatic."""


class InvalidCaseError(ValueError):
    """A case field fails validation: empty title, unknown status, an illegal
    or reserved workspace name. The API layer maps it to 400."""


class CaseNotFoundError(KeyError):
    """No case is registered under the workspace name. The API layer maps it
    to 404 (mirrors ``WorkspaceNotFoundError``)."""


class CaseConflictError(ValueError):
    """The workspace is already registered as a case, so creating it again is
    refused. The API layer maps it to 409."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class CaseRecord:
    """One case's metadata plus mirror statistics.

    Metadata fields are lawyer-owned; mirror fields are server-owned and
    refreshed on document events (see the module docstring).
    """

    workspace: str
    title: str
    case_number: str = ""
    status: str = DEFAULT_CASE_STATUS
    deadline: str = ""
    lead_lawyer: str = ""
    amount: str = ""
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    uploaded_count: int = 0
    """Mirror: documents in the case workspace (healed on the next event)."""
    ai_analysis_ratio: float = 0.0
    """Mirror: share of documents that completed AI analysis (healed likewise)."""

    def to_dict(self) -> dict[str, Any]:
        """The API-facing shape of the record (``/cases`` responses)."""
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
    """Process-level case registry: one record per workspace name, per process.

    Every operation is serialized by one ``asyncio.Lock``. The registry does
    NOT persist across processes; single-worker deployment is required (see
    the module docstring).

    Args:
        workspace_registry: The Wave 1 workspace registry, when wired. Case
            creation preheats through its ``get_or_create`` and case deletion
            unregisters through its ``remove``. ``None`` (unwired servers,
            test rigs) keeps the pure in-memory behavior: cases are recorded
            and dropped without touching workspace instances.
        default_workspace: The server's default workspace. Case creation on
            it is refused: the default workspace serves header-less requests
            and must remain deletable as a workspace, not as a case.
    """

    def __init__(
        self,
        workspace_registry: WorkspaceRegistry | None = None,
        default_workspace: str = "",
    ) -> None:
        self._workspace_registry = workspace_registry
        self._default_workspace = default_workspace
        self._cases: dict[str, CaseRecord] = {}
        self._lock = asyncio.Lock()

    async def create(
        self,
        workspace: str,
        title: str,
        *,
        case_number: str = "",
        status: str = DEFAULT_CASE_STATUS,
        deadline: str = "",
        lead_lawyer: str = "",
        amount: str = "",
    ) -> CaseRecord:
        """Register a new case and preheat its workspace.

        Validation is fail-closed and runs before any mutation: an illegal
        name, an empty title, an unknown status or the default workspace is
        refused without touching the workspace registry. A workspace that is
        already a case is a conflict (``CaseConflictError``).

        Args:
            workspace: The case's workspace name (the registry key); must be
                a legal workspace name and not the server's default.
            title: The case title; required and non-empty (stripped).
            case_number: Optional docket number.
            status: One of ``CASE_STATUSES``; defaults to ``DEFAULT_CASE_STATUS``.
            deadline: Optional deadline string.
            lead_lawyer: Optional lead lawyer name.
            amount: Optional involved amount (free-form string).

        Returns:
            The created record.

        Raises:
            InvalidCaseError: The workspace name is illegal or reserved, the
                title is empty, or the status is unknown.
            CaseConflictError: The workspace is already a registered case.
        """
        workspace = self._validated_workspace(workspace)
        if not workspace:
            raise InvalidCaseError("workspace name must not be empty")
        if workspace == self._default_workspace:
            raise InvalidCaseError(
                f"workspace {workspace!r} is the server's default workspace "
                "and cannot be a case"
            )
        title = title.strip() if title else ""
        if not title:
            raise InvalidCaseError("title must not be empty")
        if status not in CASE_STATUSES:
            raise InvalidCaseError(
                f"status must be one of {CASE_STATUSES}, got {status!r}"
            )
        async with self._lock:
            if workspace in self._cases:
                raise CaseConflictError(
                    f"workspace {workspace!r} is already a registered case"
                )
            if self._workspace_registry is not None:
                # Preheat through the Wave 1 channel: the case's rag instance
                # exists from the moment the case does, and a failure here
                # leaves no half-registered case behind.
                await self._workspace_registry.get_or_create(workspace)
            record = CaseRecord(
                workspace=workspace,
                title=title,
                case_number=case_number,
                status=status,
                deadline=deadline,
                lead_lawyer=lead_lawyer,
                amount=amount,
            )
            self._cases[workspace] = record
            logger.info("Case registered: workspace=%s title=%s", workspace, title)
            return record

    async def get(self, workspace: str) -> CaseRecord | None:
        """The case record for a workspace, or None when it is not a case.

        Args:
            workspace: The workspace name to look up.

        Returns:
            The record, or None when the workspace is not a registered case.

        Raises:
            InvalidCaseError: The workspace name is illegal.
        """
        workspace = self._validated_workspace(workspace)
        async with self._lock:
            return self._cases.get(workspace)

    async def list_cases(self, status: str | None = None) -> list[CaseRecord]:
        """Every case, optionally filtered by status (creation order).

        Args:
            status: One of ``CASE_STATUSES``; None returns every case.

        Returns:
            The matching records.

        Raises:
            InvalidCaseError: The status filter is unknown.
        """
        if status is not None and status not in CASE_STATUSES:
            raise InvalidCaseError(
                f"status must be one of {CASE_STATUSES}, got {status!r}"
            )
        async with self._lock:
            cases = list(self._cases.values())
        if status is not None:
            cases = [case for case in cases if case.status == status]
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
        """Edit a case's metadata; only the fields given change.

        ``status`` is human-editable and NEVER transitions automatically: a
        document event never touches it. A new ``updated_at`` is stamped on
        every successful edit (mirror refreshes do not stamp it: they are
        document events, not metadata edits).

        Args:
            workspace: The case's workspace name.
            title: New title; when given it must be non-empty (stripped).
            case_number: New docket number.
            status: New status; must be one of ``CASE_STATUSES``.
            deadline: New deadline.
            lead_lawyer: New lead lawyer.
            amount: New involved amount.

        Returns:
            The updated record.

        Raises:
            InvalidCaseError: The workspace name is illegal, the title is
                empty, or the status is unknown.
            CaseNotFoundError: The workspace is not a registered case.
        """
        workspace = self._validated_workspace(workspace)
        if status is not None and status not in CASE_STATUSES:
            raise InvalidCaseError(
                f"status must be one of {CASE_STATUSES}, got {status!r}"
            )
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                raise CaseNotFoundError(workspace)
            if title is not None:
                title = title.strip()
                if not title:
                    raise InvalidCaseError("title must not be empty")
                record.title = title
            if case_number is not None:
                record.case_number = case_number
            if status is not None:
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
        """Delete a case: drop the record and unregister its workspace.

        The workspace unregistration (``WorkspaceRegistry.remove``) refuses
        while the workspace's pipeline is busy — ``WorkspaceBusyError``, both
        the case record and the workspace entry retained, retryable once the
        pipeline idles. The busy check therefore precedes the record drop: a
        refused deletion never removes data. A workspace whose entry is
        already gone (LRU-evicted) still drops its case record.

        Args:
            workspace: The case's workspace name.

        Returns:
            The removed record.

        Raises:
            InvalidCaseError: The workspace name is illegal.
            CaseNotFoundError: The workspace is not a registered case.
            WorkspaceBusyError: The workspace's pipeline is busy (the API
                layer maps it to 409; data is retained).
        """
        workspace = self._validated_workspace(workspace)
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                raise CaseNotFoundError(workspace)
            if self._workspace_registry is not None:
                try:
                    await self._workspace_registry.remove(workspace)
                except WorkspaceNotFoundError:
                    # The workspace entry was evicted before the deletion;
                    # the case record still drops.
                    pass
                except WorkspaceBusyError:
                    # Fail-closed: keep the case record and the entry; the
                    # API layer reports 409 and the caller retries later.
                    raise
            del self._cases[workspace]
            logger.info(
                "Case unregistered: workspace=%s title=%s", workspace, record.title
            )
            return record

    async def refresh_mirror(self, workspace: str) -> None:
        """Recompute the mirror statistics from the workspace's documents.

        The hook document events call — upload success, delete completion,
        pipeline status flip. ``uploaded_count`` is the document count of the
        case workspace; ``ai_analysis_ratio`` is the share of documents that
        completed AI analysis (``DocStatus.PROCESSED``). Both are best-effort:
        a workspace without a live instance, or a failing doc_status read,
        keeps the stale values — the next event heals them, so this never
        raises and never blocks a caller. ``updated_at`` is not stamped:
        mirror refreshes are document events, not metadata edits.

        Args:
            workspace: The case's workspace name.

        Raises:
            InvalidCaseError: The workspace name is illegal.
        """
        workspace = self._validated_workspace(workspace)
        entry = (
            self._workspace_registry.get(workspace)
            if self._workspace_registry is not None
            else None
        )
        if entry is None:
            logger.debug(
                "Case mirror refresh skipped: no live workspace instance for %s",
                workspace,
            )
            return
        try:
            counts = await entry.rag.doc_status.get_all_status_counts()
        except Exception as exc:
            logger.warning(
                "Case mirror refresh for %s kept stale values: doc_status read failed: %s",
                workspace,
                exc,
            )
            return
        total = sum(int(count) for count in counts.values())
        ratio = (
            round(counts.get(DocStatus.PROCESSED.value, 0) / total, 4) if total else 0.0
        )
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                return
            record.uploaded_count = total
            record.ai_analysis_ratio = ratio

    async def stats(self) -> dict[str, Any]:
        """Kanban aggregate: total plus a zero-filled count per status lane.

        Returns:
            ``{"total": int, "status_counts": {status: count}}`` with every
            status of ``CASE_STATUSES`` present (0 when no case holds it), so
            the board renders stable lanes.
        """
        status_counts = {status: 0 for status in CASE_STATUSES}
        async with self._lock:
            cases = list(self._cases.values())
        for case in cases:
            status_counts[case.status] = status_counts.get(case.status, 0) + 1
        return {"total": len(cases), "status_counts": status_counts}

    def _validated_workspace(self, workspace: str) -> str:
        """Validate a workspace name, mapping the workspace rule to the case rule.

        Raises:
            InvalidCaseError: The name fails ``validate_workspace_name``.
        """
        try:
            return validate_workspace_name(workspace)
        except ValueError as exc:
            raise InvalidCaseError(str(exc)) from exc
