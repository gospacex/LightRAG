import type { DocStatus, WorkspaceInfo } from '@/api/lightrag'

/**
 * Case (workspace) → kanban lane aggregation. Pure logic so the lane rules
 * are pinned by a unit test instead of by whatever a rendered board happens
 * to show.
 *
 * A "case" IS a workspace; the lane is derived from the case's document
 * status distribution (GET /workspaces gives the cases, one
 * POST /documents/paginated per case gives its status_counts). The status
 * vocabulary has no "closed" member, so the lane is a convention over the
 * real states (documented per rule below).
 */
export type KanbanLane =
  | 'pending'
  | 'investigating'
  | 'trial'
  | 'closed'
  | 'archived'

/** Display order, left to right. Five lanes mirroring the backend case
 *  registry's CASE_STATUSES (待立案/调查中/审理中/已结案/已归档): the archived
 *  lane is terminal — a case there is withdrawn from active review but never
 *  deleted (backend CaseRegistry.archive / unarchive). The document-level
 *  swimlane's fifth member (KanbanLaneStatus ARCHIVED, PR #16) mirrors
 *  client-side as KanbanLaneStatus in api/lightrag.ts for PATCH
 *  /documents/{doc_id}/status; it stays outside this case-lane vocabulary. */
export const KANBAN_LANES: readonly KanbanLane[] = [
  'pending',
  'investigating',
  'trial',
  'closed',
  'archived'
]

/** Statuses that mean the pipeline is actively working on the case. */
const IN_FLIGHT_STATUSES: readonly DocStatus[] = [
  'parsing',
  'analyzing',
  'processing',
  'preprocessed'
]

/** Statuses that mean open work needing attention (no case is ever dropped). */
const ATTENTION_STATUSES: readonly DocStatus[] = ['failed', 'deleting']

/**
 * Lane rules, first match wins:
 * - no documents yet → 待立案 (nothing filed)
 * - any in-flight document → 调查中 (materials under processing)
 * - any failed/deleting document → 审理中 (open work; a finished case never
 *   reports these, so this stays until the operator resolves it)
 * - documents all processed → 已结案 (every material ingested; the case's data
 *   lifecycle is complete)
 * - counts absent (fetch failed for one case) → 待立案, so a half-loaded board
 *   never silently claims a case is closed
 */
export const laneFromCounts = (
  counts: Record<string, number> | undefined,
  documents: number
): KanbanLane => {
  if (documents === 0 || !counts) return 'pending'
  if (IN_FLIGHT_STATUSES.some((status) => (counts[status] ?? 0) > 0)) return 'investigating'
  if (ATTENTION_STATUSES.some((status) => (counts[status] ?? 0) > 0)) return 'trial'
  if ((counts['processed'] ?? 0) > 0) return 'closed'
  return 'pending'
}

/** Human-set case fields from the case registry (GET /cases), rendered by
 *  the card per the prototype: number, title, 涉案金额 · 律师, 截止. All
 *  optional — an unregistered case (or a registry outage) renders with what
 *  the document counts give, never a blank card. */
export interface CaseCardMeta {
  caseNumber?: string
  title?: string
  leadLawyer?: string
  amount?: string
  deadline?: string
  /** The case's last update from the registry: its close date for a closed
   *  card (the prototype's 结案 date), since the case registry has no
   *  dedicated closed_at column. */
  closedAt?: string
  /** The archive transition's timestamp for an archived card. */
  archivedAt?: string
  uploadedCount?: number
}

export interface CaseCardData extends CaseCardMeta {
  workspace: string
  lane: KanbanLane
  documents: number
  /** processed / documents, 0-100; the board's "AI 分析" share. */
  analysisPercent: number
  counts: Record<string, number>
}

/** Aggregate one case's share of a lane. analysisPercent is 0 when the case
 * has no documents (nothing to have analysed). */
export const buildCaseCard = (
  workspace: WorkspaceInfo,
  counts: Record<string, number> | undefined,
  meta: CaseCardMeta = {}
): CaseCardData => {
  const documents = workspace.documents ?? 0
  const lane = laneFromCounts(counts, documents)
  const analysisPercent =
    documents > 0 ? Math.round(((counts?.['processed'] ?? 0) / documents) * 100) : 0
  return {
    workspace: workspace.workspace,
    lane,
    documents,
    analysisPercent,
    counts: counts ?? {},
    ...meta
  }
}

export interface KanbanBoard {
  lanes: { lane: KanbanLane; cards: CaseCardData[] }[]
  totalCases: number
}

/** Group cards into lanes in KANBAN_LANES order. */
export const buildKanbanBoard = (cards: CaseCardData[]): KanbanBoard => ({
  lanes: KANBAN_LANES.map((lane) => ({
    lane,
    cards: cards.filter((card) => card.lane === lane)
  })),
  totalCases: cards.length
})

/** A case as the registry reports it: identity plus the human-set status. */
export interface CaseStatusEntry {
  workspace: string
  /** One of the registry's case statuses (待立案/调查中/审理中/已结案). */
  status: string
}

/** One lane's bucket when grouping cases by their case status. */
export interface KanbanLaneBucket {
  lane: KanbanLane
  cases: CaseStatusEntry[]
}

/** The registry's case-status vocabulary mapped onto the kanban lanes. */
const LANE_BY_CASE_STATUS: Record<string, KanbanLane> = {
  待立案: 'pending',
  调查中: 'investigating',
  审理中: 'trial',
  已结案: 'closed',
  已归档: 'archived'
}

/** The inverse map: the human-set status a lane move must persist on the
 *  case registry (PUT /cases/{case_id}, or POST /cases/{id}/archive for the
 *  terminal lane). Kept next to its inverse so a lane vocabulary can never
 *  drift from the status vocabulary. */
export const CASE_STATUS_BY_LANE: Record<KanbanLane, string> = {
  pending: '待立案',
  investigating: '调查中',
  trial: '审理中',
  closed: '已结案',
  archived: '已归档'
}

/** Lane for a registered case's status; null when the case has no usable
 *  status (unregistered, or outside the vocabulary) so the caller can fall
 *  back to the document-status-derived lane. */
export const laneFromCaseStatus = (status: string | undefined | null): KanbanLane | null =>
  status ? (LANE_BY_CASE_STATUS[status] ?? null) : null

/**
 * Bucket cases by their human-set case status into the four lanes, in
 * KANBAN_LANES order. A case whose status is missing or outside the
 * vocabulary lands in pending — the same fail-safe lane laneFromCounts
 * uses when a case's counts are absent, so a half-loaded list never
 * silently claims a case is closed.
 */
export const groupByLane = (cases: readonly CaseStatusEntry[]): KanbanLaneBucket[] =>
  KANBAN_LANES.map((lane) => ({
    lane,
    cases: cases.filter((c) => (LANE_BY_CASE_STATUS[c.status] ?? 'pending') === lane)
  }))
