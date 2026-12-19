import { storageKey } from '@/lib/storageKeys'
import { KANBAN_LANES, type KanbanLane } from './kanbanAggregation'

/**
 * Client-side lane overrides for the kanban board.
 *
 * A case's lane is the human-set status of its /cases record. Two gaps make
 * a local override necessary:
 *
 * - the case registry is process-level (single worker, in memory), so a
 *   server restart drops every status and the board would snap every card
 *   back to the document-status-derived lane;
 * - the server-default case (empty workspace name) is deliberately refused
 *   by the case registry, so it can never have a /cases status.
 *
 * The override therefore wins over both the /cases status and the derived
 * lane. It is written on every move BEFORE the server sync, so a failed or
 * slow backend call never reverts a drag the user already saw succeed. The
 * server sync stays best-effort: the authoritative status is still kept for
 * other clients / a fresh browser profile, while this override is the
 * per-browser durability floor. This residue is intentional, documented
 * here, and heals itself: the next move rewrites the same key.
 *
 * Keys are workspace names; the empty default name maps to a sentinel that
 * no legal workspace name can contain (`@` is rejected by
 * validate_workspace_name's `[\w-]+` rule).
 */

const STORAGE_KEY = storageKey('workspace-case-lanes')
const DEFAULT_CASE_KEY = '@default_case__'

const isLane = (value: unknown): value is KanbanLane =>
  typeof value === 'string' && (KANBAN_LANES as readonly string[]).includes(value)

const keyFor = (workspace: string): string => workspace || DEFAULT_CASE_KEY

export type CaseLaneOverrides = Record<string, KanbanLane>

/** Read the validated override map; corrupt or unavailable storage is empty. */
export const readCaseLaneOverrides = (): CaseLaneOverrides => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, lane]) => isLane(lane))
    ) as CaseLaneOverrides
  } catch {
    return {}
  }
}

/** Persist one workspace's lane; returns the resulting map (never throws). */
export const writeCaseLaneOverride = (
  workspace: string,
  lane: KanbanLane
): CaseLaneOverrides => {
  const next = { ...readCaseLaneOverrides(), [keyFor(workspace)]: lane }
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Storage disabled/full: the in-memory board still holds the move for
    // this session; only cross-reload durability is lost.
  }
  return next
}

/** The override lane for one workspace, or null to fall back to /cases. */
export const laneOverrideFor = (
  overrides: CaseLaneOverrides,
  workspace: string
): KanbanLane | null => overrides[keyFor(workspace)] ?? null

/** The case status of the archived lane (已归档). */
export const ARCHIVED_CASE_STATUS = '已归档'

/**
 * Workspace names whose case is archived, i.e. in the 已归档 lane.
 * Combines the /cases statuses with the local overrides (which win), so a
 * case dragged back out of the archived lane is offered for switching again
 * even before the server-side status sync lands.
 */
export const archivedCaseKeys = (
  records: readonly { workspace: string; status: string }[] = [],
  overrides: CaseLaneOverrides = readCaseLaneOverrides()
): Set<string> => {
  const archived = new Set<string>()
  for (const record of records) {
    if (record.status === ARCHIVED_CASE_STATUS) archived.add(record.workspace)
  }
  for (const [key, lane] of Object.entries(overrides)) {
    const workspace = key === DEFAULT_CASE_KEY ? '' : key
    if (lane === 'archived') archived.add(workspace)
    else archived.delete(workspace)
  }
  return archived
}
