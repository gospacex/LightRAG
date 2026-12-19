import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PlusIcon, RefreshCwIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import WorkspaceSwitcher from '@/components/workspace/WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'
import { getCases, getDocumentStatusCounts, persistCaseLane } from '@/api/lightrag'
import {
  buildCaseCard,
  buildKanbanBoard,
  CASE_STATUS_BY_LANE,
  KANBAN_LANES,
  laneFromCaseStatus,
  type KanbanLane,
  type KanbanBoard,
  type CaseCardData,
  type CaseCardMeta
} from '../kanbanAggregation'
import {
  laneOverrideFor,
  readCaseLaneOverrides,
  writeCaseLaneOverride,
  type CaseLaneOverrides
} from '../caseLaneOverrides'
import type { WorkspaceInfo } from '@/api/lightrag'

const laneLabelKey = (lane: KanbanLane): string =>
  `board.kanban.lane${lane.charAt(0).toUpperCase()}${lane.slice(1)}`

/** Prototype's lane palette: slate pending, blue investigating, amber
 * trial, green closed, slate archived. The CSS tokens are named after the
 * *older* lane semantics, so map each lane to the color the prototype
 * actually shows; archived reuses the slate family of the terminal lanes. */
const LANE_TONE: Record<KanbanLane, string> = {
  pending: 'bg-lane-closed',
  investigating: 'bg-lane-investigating',
  trial: 'bg-lane-pending',
  closed: 'bg-lane-trial',
  archived: 'bg-lane-closed'
}

const LANE_HEADING: Record<KanbanLane, string> = {
  pending: 'text-foreground',
  investigating: 'text-lane-investigating',
  trial: 'text-lane-pending',
  closed: 'text-lane-trial',
  archived: 'text-lane-closed'
}

const LANE_BADGE: Record<KanbanLane, string> = {
  pending: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40',
  investigating: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  trial: 'bg-lane-pending/15 text-lane-pending border-lane-pending/40',
  closed: 'bg-lane-trial/15 text-lane-trial border-lane-trial/40',
  archived: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40'
}

/** Prototype's four summary cards: total, under review, investigating, closed.
 * Colors follow the same white / amber / blue / green order. */
const STAT_CARDS: readonly { labelKey: string; lane?: KanbanLane; tone: string }[] = [
  { labelKey: 'board.kanban.statTotal', tone: 'text-foreground' },
  { labelKey: 'board.kanban.laneTrial', lane: 'trial', tone: 'text-lane-pending' },
  { labelKey: 'board.kanban.laneInvestigating', lane: 'investigating', tone: 'text-lane-investigating' },
  { labelKey: 'board.kanban.laneClosed', lane: 'closed', tone: 'text-lane-trial' }
]

type BoardData = { board: KanbanBoard }

/** The HTML5 dataTransfer payload for the server-default case: an empty
 *  workspace name would be indistinguishable from "no drag data". */
const DEFAULT_CASE_DRAG_KEY = '@default_case_drag'

/** The board: every case (workspace) as one card, placed in the lane its
 *  human-set case status names. Lane ownership, highest priority first:
 *    1. a local lane override (a previous drag; survives server restarts);
 *    2. the case's status from GET /cases (PUT on every drag);
 *    3. the document status distribution (unregistered cases only).
 *  One POST /documents/paginated per case supplies the per-status counts for
 *  the card's numbers; the per-case workspace header rides on
 *  getDocumentStatusCounts, not on the entry-wide workspace header.
 */
const fetchKanbanBoard = async (
  workspaces: WorkspaceInfo[],
  overrides: CaseLaneOverrides = readCaseLaneOverrides()
): Promise<BoardData> => {
  // A single workspace can fail (e.g. its storage is not initialized yet).
  // Keep its card with empty counts instead of rejecting Promise.all, which
  // would flip the page into the load-failed branch and drop every lane.
  // An unavailable /cases registry degrades to the derived lane, never to
  // an error: the board must keep five lanes on a fresh deployment.
  const [counts, caseReply] = await Promise.all([
    Promise.all(
      workspaces.map((workspace) =>
        getDocumentStatusCounts(workspace.workspace)
          .then((statusCounts) => [workspace, statusCounts] as const)
          .catch(() => [workspace, {} as Record<string, number>] as const)
      )
    ),
    getCases().catch(() => ({ cases: [] }))
  ])

  const statuses = new Map<string, string>()
  const caseMetas = new Map<string, CaseCardMeta>()
  for (const record of caseReply.cases) {
    if (record && typeof record.workspace === 'string') {
      statuses.set(record.workspace, record.status)
      caseMetas.set(record.workspace, {
        caseNumber: record.case_number,
        title: record.title,
        leadLawyer: record.lead_lawyer,
        amount: record.amount,
        deadline: record.deadline,
        closedAt: record.updated_at,
        archivedAt: record.archived_at,
        uploadedCount: record.uploaded_count
      })
    }
  }

  // A string-only /workspaces reply has no document counts; the paginated
  // response's `all` count is authoritative for the card's numbers.
  const cards: CaseCardData[] = counts.map(([workspace, statusCounts]) => {
    const base = buildCaseCard(
      { ...workspace, documents: statusCounts['all'] ?? workspace.documents ?? 0 },
      statusCounts,
      caseMetas.get(workspace.workspace)
    )
    const lane =
      laneOverrideFor(overrides, base.workspace) ??
      laneFromCaseStatus(statuses.get(base.workspace)) ??
      base.lane
    return { ...base, lane }
  })
  return { board: buildKanbanBoard(cards) }
}

/** Build a board with one card moved to a different lane (optimistic update). */
const moveCardOnBoard = (board: KanbanBoard, workspace: string, target: KanbanLane): KanbanBoard => {
  const card = board.lanes.flatMap((l) => l.cards).find((c) => c.workspace === workspace)
  if (!card) return board
  const updated: CaseCardData = { ...card, lane: target }
  return {
    totalCases: board.totalCases,
    lanes: KANBAN_LANES.map((lane) => ({
      lane,
      cards: lane === target
        ? [...board.lanes.find((l) => l.lane === lane)?.cards.filter((c) => c.workspace !== workspace) ?? [], updated]
        : board.lanes.find((l) => l.lane === lane)?.cards.filter((c) => c.workspace !== workspace) ?? []
    }))
  }
}

export default function KanbanPage() {
  const { t } = useTranslation()
  const workspaces = useWorkspaceStore.use.workspaces()
  const fetchWorkspaces = useWorkspaceStore.use.fetchWorkspaces()
  const setWorkspace = useWorkspaceStore.use.setWorkspace()

  const [data, setData] = useState<BoardData | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'all' | KanbanLane>('all')

  // DnD state
  const [draggedWorkspace, setDraggedWorkspace] = useState<string | null>(null)
  const [dragOverLane, setDragOverLane] = useState<KanbanLane | null>(null)
  const boardRef = useRef<KanbanBoard | null>(null)

  const board = data?.board ?? null
  useEffect(() => { boardRef.current = board }, [board])

  // The effect's own promise chain defers every setState past the await.
  useEffect(() => {
    let cancelled = false
    void fetchKanbanBoard(workspaces)
      .then((next) => {
        if (!cancelled) {
          setData(next)
          setLoadFailed(false)
        }
      })
      .catch((error) => {
        console.error('Failed to load the kanban board:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => { cancelled = true }
  }, [workspaces])

  // Manual reload (refresh button + retry) shares the effect's chain shape
  // but is invoked from handlers, so setState-in-effect never sees it.
  const reloadBoard = useCallback((): void => {
    setRefreshing(true)
    void fetchKanbanBoard(workspaces)
      .then((next) => {
        setData(next)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load the kanban board:', error)
        setLoadFailed(true)
      })
      .finally(() => setRefreshing(false))
  }, [workspaces])

  const handleDragStart = useCallback((e: React.DragEvent, workspace: string): void => {
    setDraggedWorkspace(workspace)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', workspace || DEFAULT_CASE_DRAG_KEY)
    // A filtered board hides the other lanes: dragging must reveal every
    // drop target, otherwise the card looks like it vanished on drop.
    setStatusFilter('all')
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent, lane: KanbanLane): void => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dragOverLane !== lane) setDragOverLane(lane)
  }, [dragOverLane])

  const handleDragLeave = useCallback((e: React.DragEvent, lane: KanbanLane): void => {
    // dragleave bubbles from every child of the lane; only clear when the
    // pointer actually left the section, or the highlight flickers.
    const next = e.relatedTarget as Node | null
    if (next && e.currentTarget.contains(next)) return
    if (dragOverLane === lane) setDragOverLane(null)
  }, [dragOverLane])

  const handleDragEnd = useCallback((): void => {
    setDraggedWorkspace(null)
    setDragOverLane(null)
  }, [])

  /** Shared by the drop handler and the card's lane select: a single-pointer
   *  / keyboard alternative to dragging (WCAG 2.2 AA Dragging Movements).
   *  ANY lane is a legal target — the lane is the lawyer-set case status,
   *  not a document pipeline state, so no transition is "automatic". */
  const requestMove = useCallback((workspace: string, target: KanbanLane): void => {
    const currentBoard = boardRef.current
    const sourceLane = currentBoard?.lanes.find(
      (l) => l.cards.some((c) => c.workspace === workspace)
    )?.lane
    if (!currentBoard || !sourceLane || sourceLane === target) return

    // Optimistic AND durable first: the local override wins on the next
    // reload, so a slow or failed /cases sync never snaps the card back.
    // A durable write is never reported as one that did not happen, so a
    // sync failure is logged, not rolled back (see caseLaneOverrides.ts).
    writeCaseLaneOverride(workspace, target)
    setData((prev) => prev ? { ...prev, board: moveCardOnBoard(currentBoard, workspace, target) } : prev)
    toast.success(t('board.kanban.dragSuccess', { lane: t(laneLabelKey(target)) }))

    void persistCaseLane(workspace, CASE_STATUS_BY_LANE[target]).catch((error) => {
      console.warn('Kanban lane status sync failed; local lane kept:', error)
    })
  }, [t])

  const handleDrop = useCallback((e: React.DragEvent, target: KanbanLane): void => {
    e.preventDefault()
    setDragOverLane(null)
    const raw = draggedWorkspace !== null
      ? draggedWorkspace
      : e.dataTransfer.getData('text/plain')
    setDraggedWorkspace(null)
    if (!raw) return
    const workspace = raw === DEFAULT_CASE_DRAG_KEY ? '' : raw
    requestMove(workspace, target)
  }, [draggedWorkspace, requestMove])

  const laneCount = (lane: KanbanLane): number =>
    board?.lanes.find((l) => l.lane === lane)?.cards.length ?? 0

  return (
    <div className="flex h-full flex-col gap-4 p-4 md:p-6">
      {/* Page heading + actions, as in the prototype's content header. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-foreground">{t('board.title.board')}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('board.subtitle.board')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-label={t('board.kanban.refresh')}
            onClick={() => void fetchWorkspaces().then(() => reloadBoard())}
            disabled={refreshing}
          >
            <RefreshCwIcon
              className={['size-4', refreshing && 'animate-spin'].filter(Boolean).join(' ')}
              aria-hidden="true"
            />
          </Button>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | KanbanLane)}
            aria-label={t('board.kanban.allCases')}
            className="h-9 rounded-lg border border-border bg-card px-3 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="all">{t('board.kanban.allCases')}</option>
            {KANBAN_LANES.map((lane) => (
              <option key={lane} value={lane}>{t(laneLabelKey(lane))}</option>
            ))}
          </select>
          <WorkspaceSwitcher
            trigger={
              <Button size="sm">
                <PlusIcon className="size-4" aria-hidden="true" />
                {t('board.kanban.createCase')}
              </Button>
            }
          />
        </div>
      </div>

      {/* Summary row: four cards, always visible so the layout matches the
          prototype even on an empty deployment. */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {STAT_CARDS.map((stat) => (
          <div key={stat.labelKey} className="rounded-xl border border-border bg-card p-3 text-center">
            <div className={`text-lg font-bold ${stat.tone}`}>
              {stat.lane ? laneCount(stat.lane) : board?.totalCases ?? workspaces.length}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {t(stat.labelKey)}
            </div>
          </div>
        ))}
      </div>

      {loadFailed ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-destructive/40 bg-card py-10">
          <p className="text-sm text-destructive">{t('board.kanban.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => reloadBoard()} disabled={refreshing}>
            {t('board.kanban.retry')}
          </Button>
        </div>
      ) : board === null ? (
        <div className="grid min-h-0 grow grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {KANBAN_LANES.map((lane) => (
            <section key={lane} className="flex animate-pulse flex-col gap-2 rounded-xl border border-border bg-card p-2">
              <div className="h-4 w-24 rounded bg-secondary" />
              <div className="h-16 rounded bg-secondary/60" />
            </section>
          ))}
        </div>
      ) : (
        <div className="grid min-h-0 grow grid-cols-1 gap-3 overflow-y-auto sm:grid-cols-2 xl:grid-cols-4">
          {board.lanes.map(({ lane, cards }) => {
            const visibleCards = statusFilter === 'all' || statusFilter === lane ? cards : []
            return (
              <section
                key={lane}
                onDragOver={(e) => handleDragOver(e, lane)}
                onDragLeave={(e) => handleDragLeave(e, lane)}
                onDrop={(e) => handleDrop(e, lane)}
                aria-label={t(laneLabelKey(lane))}
                className={[
                  'flex min-h-32 flex-col gap-2 overflow-y-auto rounded-xl border bg-card/40 p-2 transition-colors',
                  dragOverLane === lane
                    ? 'border-primary/60 bg-primary/5 ring-2 ring-primary/30'
                    : 'border-border'
                ].join(' ')}
              >
                <header className="flex items-center gap-2 px-1 py-1">
                  <span className={`size-1.5 rounded-full ${LANE_TONE[lane]}`} aria-hidden="true" />
                  <h3 className={`text-xs font-semibold ${LANE_HEADING[lane]}`}>{t(laneLabelKey(lane))}</h3>
                  <span className="ml-auto text-xs text-muted-foreground">{visibleCards.length}</span>
                </header>

                {visibleCards.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-1 py-3">
                    <p className="text-xs text-muted-foreground/70">{t('board.kanban.laneEmpty')}</p>
                    {board.totalCases === 0 && lane === 'pending' && (
                      <WorkspaceSwitcher
                        trigger={
                          <Button size="sm">
                            <PlusIcon className="size-4" aria-hidden="true" />
                            {t('board.kanban.createCase')}
                          </Button>
                        }
                      />
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {visibleCards.map((card) => {
                      const moveId = `move-${lane}-${encodeURIComponent(card.workspace) || 'default'}`
                      // Prototype's terminal-card treatment: the closed lane
                      // and the archived lane (the prototype's "已归档" badge
                      // and 结案 · 归档 bottom row) instead of the open
                      // lanes' 截止 · 上传/AI 分析 row. Archived is the
                      // backend's terminal lane beyond closed: still listed,
                      // just no longer the focus.
                      const isClosed = lane === 'closed'
                      const isArchived = lane === 'archived'
                      return (
                        <div
                          key={card.workspace}
                          draggable
                          onDragStart={(e) => handleDragStart(e, card.workspace)}
                          onDragEnd={handleDragEnd}
                          className={[
                            'animate-fade-in cursor-grab rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/60',
                            draggedWorkspace === card.workspace
                              ? 'opacity-50 ring-2 ring-primary/40'
                              : '',
                            // Prototype dims the closed card: finished cases
                            // are still listed, just no longer the focus.
                            isClosed || isArchived ? 'opacity-80' : ''
                          ].join(' ')}
                        >
                          <Link
                            to="/source"
                            onClick={() => setWorkspace(card.workspace)}
                            // The card is the drag source, not the link:
                            // without this a browser drags the <a> URL.
                            draggable={false}
                            className="block cursor-pointer"
                            aria-label={`${card.title || card.workspace || t('board.shell.defaultCase')} · ${t('board.nav.source')}`}
                          >
                            {/* Prototype card head: case number on the left,
                                lane badge on the right; an archived case
                                shows the prototype's 已归档 badge. */}
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-[10px] text-muted-foreground">
                                {card.caseNumber || card.workspace || t('board.shell.defaultCase')}
                              </span>
                              <span
                                className={[
                                  'shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]',
                                  isArchived ? LANE_BADGE.archived : LANE_BADGE[lane]
                                ].join(' ')}
                              >
                                {isArchived ? t('board.kanban.archived') : t(laneLabelKey(lane))}
                              </span>
                            </div>
                            <div className="mt-1.5 truncate text-sm font-semibold text-foreground">
                              {card.title || card.workspace || t('board.shell.defaultCase')}
                            </div>
                            {/* Prototype's 涉案 ¥X · Y律师 line; a case with no
                                registry record (or a partial one) falls back to
                                the document counts it does have. */}
                            {card.amount || card.leadLawyer ? (
                              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                {t('board.kanban.amount', {
                                  amount: card.amount || '—',
                                  lawyer: card.leadLawyer || ''
                                })}
                              </div>
                            ) : (
                              <div className="mt-1 truncate text-xs text-muted-foreground">
                                {t('board.kanban.documents', { count: card.documents })}
                              </div>
                            )}
                            <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2 text-[10px] text-muted-foreground">
                              <span className="truncate">
                                {isArchived
                                  ? card.archivedAt
                                    ? t('board.kanban.closedAt', { date: card.archivedAt })
                                    : t('board.kanban.archived')
                                  : isClosed
                                    ? card.closedAt
                                      ? t('board.kanban.closedAt', { date: card.closedAt })
                                      : t('board.kanban.laneClosed')
                                    : `${t('board.kanban.deadline')}${card.deadline ? ' ' + card.deadline : ''}`}
                              </span>
                              <span className="shrink-0">
                                {isClosed || isArchived
                                  ? t('board.kanban.archivedDocs', { count: card.documents })
                                  : card.uploadedCount !== undefined
                                    ? t('board.kanban.uploadedProgress', {
                                      count: card.uploadedCount,
                                      total: card.documents
                                    })
                                    : t('board.kanban.analysis', { percent: card.analysisPercent })}
                              </span>
                            </div>
                          </Link>
                          {/* Tap/keyboard alternative to dragging: pick the
                              target lane instead of moving the pointer. */}
                          <div className="mt-2 flex items-center gap-1.5">
                            <label htmlFor={moveId} className="shrink-0 text-[10px] text-muted-foreground">
                              {t('board.kanban.moveTo')}
                            </label>
                            <select
                              id={moveId}
                              aria-label={t('board.kanban.moveTo')}
                              value={lane}
                              onChange={(e) => requestMove(card.workspace, e.target.value as KanbanLane)}
                              className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1 text-[10px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {KANBAN_LANES.map((option) => (
                                <option key={option} value={option}>
                                  {t(laneLabelKey(option))}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}

    </div>
  )
}
