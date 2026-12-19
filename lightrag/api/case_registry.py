# lightrag/api/case_registry.py
"""Process-level case registry for the law-case-workbench.

One process serves several cases: every case IS a LightRAG workspace, and
this registry stores a case's metadata plus mirror statistics under the
workspace name. The registry is an in-memory dict guarded by one
``asyncio.Lock``; when a ``snapshot_path`` is given (the server passes
``<WORKING_DIR>/case_registry.json``), every metadata mutation is first
written atomically to that JSON snapshot, and :meth:`CaseRegistry.restore`
reloads it on startup. The snapshot keeps cases -- and therefore the kanban
lanes they belong to -- across process restarts. Case management MUST still
run on a single worker: the snapshot has no cross-process lock, so two
workers would overwrite each other's file. That is a deployment constraint
(documented), not a runtime check.

Snapshot consistency (no transactions across stores):

- the snapshot is the authority and memory its projection. A mutation builds
  the candidate state, writes it atomically (temp file + ``os.replace``),
  and only then swaps the in-memory dict. A failed write raises
  ``CaseSnapshotError`` and leaves BOTH untouched, so a durable write is
  never reported as one that did not happen;
- workspace preheat / unregister happens before the snapshot write in
  ``create`` / ``delete``. A failed write can therefore leave a preheated
  empty workspace (or an unregistered one while the case remains). Both are
  harmless, documented residues: the next request's lazy auto-create heals
  the instance, and the case record stays exactly as the snapshot says;
- mirror statistics (``uploaded_count`` / ``ai_analysis_ratio``) are NOT
  written to the snapshot. They are recomputed on document events, so a
  restarted process healing slightly stale mirror values is the same
  accepted residue the registry already documents for a failed refresh.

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
import json
import os
import tempfile
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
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

CASE_STATUSES = ("待立案", "调查中", "审理中", "已结案", "已归档")
"""The closed case-status vocabulary (the kanban lanes); no automatic transitions.

``已归档`` (archived) is the terminal lane: a case there is withdrawn from active
review but never deleted. The dedicated archive/unarchive operations
(``CaseRegistry.archive`` / ``CaseRegistry.unarchive``) move a case in and
out of it; the lane is also settable through ``update`` like any other status.
"""

DEFAULT_CASE_STATUS = CASE_STATUSES[0]
"""Status of a case at creation; transitions are lawyer-decided, never automatic."""

ARCHIVED_CASE_STATUS = "已归档"
"""The archived lane; ``archive``/``unarchive`` are its dedicated transitions."""

SNAPSHOT_VERSION = 1
"""Format version of the on-disk case snapshot (bumped on shape changes)."""


class CaseSnapshotError(RuntimeError):
    """The case snapshot could not be written or read back.

    Raised fail-loud: a failed write leaves the previous snapshot and the
    in-memory registry untouched, and an unreadable snapshot stops startup
    rather than silently dropping every registered case.
    """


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
    """One of ``CASE_STATUSES``; ``ARCHIVED_CASE_STATUS`` is the archived lane."""
    archived_from: str = ""
    """The status held when archived (empty while active); ``unarchive`` returns
    to it, or to ``DEFAULT_CASE_STATUS`` when a case was created already
    archived and never recorded one."""
    archived_at: str = ""
    """ISO timestamp of the archived transition (empty while active)."""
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
            "archived_from": self.archived_from,
            "archived_at": self.archived_at,
            "deadline": self.deadline,
            "lead_lawyer": self.lead_lawyer,
            "amount": self.amount,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "uploaded_count": self.uploaded_count,
            "ai_analysis_ratio": self.ai_analysis_ratio,
        }


class CaseRegistry:
    """Case registry: one record per workspace name, with an optional snapshot.

    Every operation is serialized by one ``asyncio.Lock``. Without a
    ``snapshot_path`` the registry is purely in-memory (unwired servers,
    test rigs). With one, every metadata mutation is written to disk first
    and :meth:`restore` reloads it on startup. Single-worker deployment is
    required in either mode (see the module docstring).

    Args:
        workspace_registry: The Wave 1 workspace registry, when wired. Case
            creation preheats through its ``get_or_create`` and case deletion
            unregisters through its ``remove``. ``None`` (unwired servers,
            test rigs) keeps cases recorded and dropped without touching
            workspace instances.
        default_workspace: The server's default workspace. Case creation on
            it is refused: the default workspace serves header-less requests
            and must remain deletable as a workspace, not as a case.
        snapshot_path: JSON snapshot to keep in sync with the registry.
            ``None`` disables persistence (used by test rigs).
    """

    def __init__(
        self,
        workspace_registry: WorkspaceRegistry | None = None,
        default_workspace: str = "",
        snapshot_path: str | Path | None = None,
    ) -> None:
        self._workspace_registry = workspace_registry
        self._default_workspace = default_workspace
        self._snapshot_path = Path(snapshot_path) if snapshot_path is not None else None
        self._cases: dict[str, CaseRecord] = {}
        self._lock = asyncio.Lock()

    def _write_snapshot_locked(self, candidate: dict[str, CaseRecord]) -> None:
        """Atomically persist ``candidate`` before it becomes the live state.

        Called with ``self._lock`` held. The write is temp-file + ``fsync`` +
        ``os.replace`` in the snapshot's own directory, so a crash never
        leaves a half-written snapshot. On failure ``CaseSnapshotError`` is
        raised and the previous snapshot stays intact; the caller must not
        swap its in-memory state.
        """
        if self._snapshot_path is None:
            return
        path = self._snapshot_path
        content = json.dumps(
            {
                "version": SNAPSHOT_VERSION,
                "cases": [record.to_dict() for record in candidate.values()],
            },
            ensure_ascii=False,
            indent=2,
            sort_keys=True,
        )
        tmp_path: str | None = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(
                dir=str(path.parent), prefix=".case_registry_", suffix=".tmp"
            )
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_path, path)
            tmp_path = None
        except Exception as exc:
            raise CaseSnapshotError(
                f"Failed to write case snapshot {path}: {exc}"
            ) from exc
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    async def restore(self) -> int:
        """Reload cases from the snapshot and preheat their workspaces.

        Called once at startup, after the default workspace's storages are
        up. An absent snapshot is a fresh deployment (returns 0); a corrupt
        or unsupported one fails loud with ``CaseSnapshotError`` rather than
        silently showing an empty kanban board. A workspace whose preheat
        fails keeps its case record and logs a warning: the next request's
        lazy auto-create heals the instance.

        Returns:
            Number of restored cases.
        """
        if self._snapshot_path is None or not self._snapshot_path.exists():
            return 0
        path = self._snapshot_path
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise CaseSnapshotError(
                f"Failed to read case snapshot {path}: {exc}"
            ) from exc
        if not isinstance(payload, dict) or payload.get("version") != SNAPSHOT_VERSION:
            raise CaseSnapshotError(
                f"Unsupported case snapshot version in {path}: "
                f"{payload.get('version') if isinstance(payload, dict) else type(payload).__name__}"
            )
        raw_cases = payload.get("cases")
        if not isinstance(raw_cases, list):
            raise CaseSnapshotError(f"Malformed case snapshot {path}: no cases list")

        records: dict[str, CaseRecord] = {}
        for raw in raw_cases:
            if not isinstance(raw, dict):
                raise CaseSnapshotError(f"Malformed case entry in {path}: {raw!r}")
            workspace = raw.get("workspace")
            status = raw.get("status")
            if not isinstance(workspace, str) or not isinstance(raw.get("title"), str):
                raise CaseSnapshotError(
                    f"Malformed case entry in {path}: missing workspace/title"
                )
            try:
                validate_workspace_name(workspace)
            except ValueError as exc:
                raise CaseSnapshotError(
                    f"Illegal workspace name in {path}: {workspace!r}"
                ) from exc
            if workspace in records:
                raise CaseSnapshotError(f"Duplicate case in {path}: {workspace!r}")
            if status not in CASE_STATUSES:
                raise CaseSnapshotError(
                    f"Unknown case status in {path}: {status!r}"
                )
            records[workspace] = CaseRecord(
                workspace=workspace,
                title=str(raw.get("title")),
                case_number=str(raw.get("case_number") or ""),
                status=status,
                archived_from=str(raw.get("archived_from") or ""),
                archived_at=str(raw.get("archived_at") or ""),
                deadline=str(raw.get("deadline") or ""),
                lead_lawyer=str(raw.get("lead_lawyer") or ""),
                amount=str(raw.get("amount") or ""),
                created_at=str(raw.get("created_at") or _now_iso()),
                updated_at=str(raw.get("updated_at") or _now_iso()),
                uploaded_count=int(raw.get("uploaded_count") or 0),
                ai_analysis_ratio=float(raw.get("ai_analysis_ratio") or 0.0),
            )

        if self._workspace_registry is not None:
            for workspace in records:
                try:
                    await self._workspace_registry.get_or_create(workspace)
                except Exception as exc:
                    logger.warning(
                        "Case snapshot preheat failed for %s; the next request "
                        "will lazily recreate the workspace: %s",
                        workspace,
                        exc,
                    )
        async with self._lock:
            self._cases = records
        logger.info("Restored %d cases from %s", len(records), path)
        return len(records)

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
            candidate = {**self._cases, workspace: record}
            # Snapshot first: a failed write must not leave a case that the
            # next startup would forget. The preheated workspace above is
            # the harmless documented residue of that failure.
            self._write_snapshot_locked(candidate)
            self._cases = candidate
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
            changes: dict[str, Any] = {}
            if title is not None:
                title = title.strip()
                if not title:
                    raise InvalidCaseError("title must not be empty")
                changes["title"] = title
            if case_number is not None:
                changes["case_number"] = case_number
            if status is not None:
                changes["status"] = status
            if deadline is not None:
                changes["deadline"] = deadline
            if lead_lawyer is not None:
                changes["lead_lawyer"] = lead_lawyer
            if amount is not None:
                changes["amount"] = amount
            changes["updated_at"] = _now_iso()
            updated = replace(record, **changes)
            candidate = {**self._cases, workspace: updated}
            # A status edit is a kanban lane move; it must reach the snapshot
            # before the in-memory board shows it, or a restart loses the lane.
            self._write_snapshot_locked(candidate)
            self._cases = candidate
            return updated

    async def archive(self, workspace: str) -> CaseRecord:
        """Move a case into the archived lane; idempotent, never busy-refused.

        A pure registry metadata action: the workspace stays registered, the
        pipeline is not consulted (there is structurally no busy refusal —
        unlike :meth:`delete`, archiving destroys nothing), and documents and
        graph are untouched. Archiving again a case already in the lane is a
        no-op that returns the current record WITHOUT a new ``updated_at``
        stamp: repeated archive clicks are normal client behaviour, not an
        error.

        Args:
            workspace: The case's workspace name.

        Returns:
            The archived record (``status`` = ``ARCHIVED_CASE_STATUS``,
            ``archived_from`` = the lane it left, ``archived_at`` stamped).

        Raises:
            InvalidCaseError: The workspace name is illegal.
            CaseNotFoundError: The workspace is not a registered case.
        """
        workspace = self._validated_workspace(workspace)
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                raise CaseNotFoundError(workspace)
            if record.status == ARCHIVED_CASE_STATUS:
                # Idempotent no-op: already archived, nothing changes and no
                # timestamp is stamped (a repeat click must look like nothing
                # happened, not like a fresh edit).
                return record
            now = _now_iso()
            archived = replace(
                record,
                status=ARCHIVED_CASE_STATUS,
                archived_from=record.status,
                archived_at=now,
                updated_at=now,
            )
            candidate = {**self._cases, workspace: archived}
            # Snapshot first: a failed write must not leave an archived case
            # the next startup would read back as active.
            self._write_snapshot_locked(candidate)
            self._cases = candidate
            logger.info(
                "Case archived: workspace=%s from=%s", workspace, record.status
            )
            return archived

    async def unarchive(self, workspace: str) -> CaseRecord:
        """Move an archived case back to the lane it was archived from.

        The restore target is ``archived_from``; a case created directly in
        the archived lane (or one whose record predates the field) has none
        and falls back to ``DEFAULT_CASE_STATUS``. Restoring a case that is
        NOT archived is a caller state mismatch and raises ``CaseNotFoundError``
        with wording that distinguishes it from a missing case (the API layer
        maps both to 404, the detail text tells them apart).

        Args:
            workspace: The case's workspace name.

        Returns:
            The restored record (``status`` = the restore target,
            ``archived_from`` / ``archived_at`` cleared, ``updated_at`` stamped).

        Raises:
            InvalidCaseError: The workspace name is illegal.
            CaseNotFoundError: The workspace is not a registered case, or it
                is not in the archived lane (nothing to restore).
        """
        workspace = self._validated_workspace(workspace)
        async with self._lock:
            record = self._cases.get(workspace)
            if record is None:
                raise CaseNotFoundError(workspace)
            if record.status != ARCHIVED_CASE_STATUS:
                raise CaseNotFoundError(
                    f"case {workspace!r} is not archived (status "
                    f"{record.status!r}), nothing to restore"
                )
            target = record.archived_from or DEFAULT_CASE_STATUS
            now = _now_iso()
            restored = replace(
                record,
                status=target,
                archived_from="",
                archived_at="",
                updated_at=now,
            )
            candidate = {**self._cases, workspace: restored}
            # Snapshot first, same as archive: the restored lane must reach
            # disk before the in-memory board shows it.
            self._write_snapshot_locked(candidate)
            self._cases = candidate
            logger.info("Case restored: workspace=%s to=%s", workspace, target)
            return restored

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
            candidate = {
                key: value for key, value in self._cases.items() if key != workspace
            }
            self._write_snapshot_locked(candidate)
            self._cases = candidate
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
