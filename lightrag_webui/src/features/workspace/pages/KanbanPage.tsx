import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PlusIcon, RefreshCwIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/AlertDialog'
import WorkspaceSwitcher from '@/components/workspace/WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'
import { getDocumentStatusCounts, getCases, type CaseResponse } from '@/api/lightrag'
import { buildCaseCard, buildKanbanBoard, KANBAN_LANES, type KanbanLane, type KanbanBoard, type CaseCardData } from '../kanbanAggregation'
import { resolveLaneTransition, isDestructiveTransition, type KanbanAction } from '../kanbanTransitions'
import type { WorkspaceInfo } from '@/api/lightrag'

const laneLabelKey = (lane: KanbanLane): string =>
  `board.kanban.lane${lane.charAt(0).toUpperCase()}${lane.slice(1)}`

/** Prototype's lane palette: slate pending, blue investigating, amber
 * trial, green closed. The CSS tokens are named after the *older* lane
 * semantics, so map each lane to the color the prototype actually shows. */
const LANE_TONE: Record<KanbanLane, string> = {
  pending: 'bg-lane-closed',
  investigating: 'bg-lane-investigating',
  trial: 'bg-lane-pending',
  closed: 'bg-lane-trial'
}

const LANE_HEADING: Record<KanbanLane, string> = {
  pending: 'text-foreground',
  investigating: 'text-lane-investigating',
  trial: 'text-lane-pending',
  closed: 'text-lane-trial'
}

const LANE_BADGE: Record<KanbanLane, string> = {
  pending: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40',
  investigating: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  trial: 'bg-lane-pending/15 text-lane-pending border-lane-pending/40',
  closed: 'bg-lane-trial/15 text-lane-trial border-lane-trial/40'
}

/** Prototype's four summary cards: total, under review, investigating, closed.
 * Colors follow the same white / amber / blue / green order. */
const STAT_CARDS: readonly { labelKey: string; lane?: KanbanLane; tone: string }[] = [
  { labelKey: 'board.kanban.statTotal', tone: 'text-foreground' },
  { labelKey: 'board.kanban.laneTrial', lane: 'trial', tone: 'text-lane-pending' },
  { labelKey: 'board.kanban.laneInvestigating', lane: 'investigating', tone: 'text-lane-investigating' },
  { labelKey: 'board.kanban.laneClosed', lane: 'closed', tone: 'text-lane-trial' }
]

type BoardData = { board: KanbanBoard; cases: CaseResponse[] }

/** The board: every case (workspace) as one card, placed in the lane its
 * document status distribution puts it in. Aggregates GET /cases (the
 * cases and their metadata) with one POST /documents/paginated per
 * case (its per-status counts) — the per-case workspace header rides on
 * getDocumentStatusCounts, not on the entry-wide workspace header.
 */
const fetchKanbanBoard = async (workspaces: WorkspaceInfo[]): Promise<BoardData> => {
  // Case metadata (number, title, amount, lawyer, deadline) is best-effort;
  // a missing registry still yields a usable board from workspace counts.
  const registry = await getCases().catch(() => [] as CaseResponse[])

  const counts = await Promise.all(
    workspaces.map((workspace) =>
      getDocumentStatusCounts(workspace.workspace)
        .then((statusCounts) => [workspace, statusCounts] as const)
    )
  )
  return {
    board: buildKanbanBoard(counts.map(([workspace, statusCounts]) => buildCaseCard(workspace, statusCounts))),
    cases: registry
  }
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

  const [data, setData] = useState<BoardData | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'all' | KanbanLane>('all')

  // DnD state
  const [draggedWorkspace, setDraggedWorkspace] = useState<string | null>(null)
  const [dragOverLane, setDragOverLane] = useState<KanbanLane | null>(null)
  const [pendingAction, setPendingAction] = useState<{ workspace: string; target: KanbanLane; action: KanbanAction } | null>(null)
  const boardRef = useRef<KanbanBoard | null>(null)

  const board = data?.board ?? null
  const caseByWorkspace = useMemo(
    () => new Map((data?.cases ?? []).map((entry) => [entry.workspace, entry])),
    [data]
  )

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
    e.dataTransfer.setData('text/plain', workspace)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent, lane: KanbanLane): void => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dragOverLane !== lane) setDragOverLane(lane)
  }, [dragOverLane])

  const handleDragLeave = useCallback((lane: KanbanLane): void => {
    if (dragOverLane === lane) setDragOverLane(null)
  }, [dragOverLane])

  const executeAction = useCallback(async (): Promise<void> => {
    if (!pendingAction) return
    const { workspace, target, action } = pendingAction
    setPendingAction(null)

    if (action.kind === 'none') {
      toast.info(t('board.kanban.dragNoAction'))
      return
    }

    // Optimistic update: move the card before the API call.
    const currentBoard = boardRef.current
    if (currentBoard) {
      setData((prev) => prev ? { ...prev, board: moveCardOnBoard(currentBoard, workspace, target) } : prev)
    }

    try {
      await action.run(workspace)
      toast.success(t('board.kanban.dragSuccess', { lane: t(laneLabelKey(target)) }))
      // Reload from server to get real counts.
      await reloadBoard()
    } catch (error) {
      // Rollback: restore the board from the last known state.
      if (currentBoard) {
        setData((prev) => prev ? { ...prev, board: currentBoard } : prev)
      }
      console.error('Kanban drag action failed:', error)
      toast.error(t('board.kanban.dragFailed'))
    }
  }, [pendingAction, reloadBoard, t])

  const handleDrop = useCallback((e: React.DragEvent, target: KanbanLane): void => {
    e.preventDefault()
    setDragOverLane(null)
    const workspace = draggedWorkspace ?? e.dataTransfer.getData('text/plain')
    setDraggedWorkspace(null)
    if (!workspace) return

    const sourceLane = boardRef.current?.lanes.find((l) => l.cards.some((c) => c.workspace === workspace))?.lane
    if (!sourceLane || sourceLane === target) return

    const action = resolveLaneTransition(sourceLane, target)
    if (isDestructiveTransition(action)) {
      // Destructive: confirm first.
      setPendingAction({ workspace, target, action })
    } else {
      setPendingAction({ workspace, target, action })
      void executeAction()
    }
  }, [draggedWorkspace, executeAction])

  const handleConfirmClear = useCallback((): void => {
    void executeAction()
  }, [executeAction])

  const handleCancelClear = useCallback((): void => {
    setPendingAction(null)
  }, [])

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
                onDragLeave={() => handleDragLeave(lane)}
                onDrop={(e) => handleDrop(e, lane)}
                className={[
                  'flex flex-col gap-2 overflow-y-auto rounded-xl border bg-card/40 p-2 transition-colors',
                  dragOverLane === lane ? 'border-primary/60 bg-primary/5' : 'border-border'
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
                      const detail = caseByWorkspace.get(card.workspace)
                      return (
                        <Link
                          key={card.workspace}
                          to={`/analysis/${encodeURIComponent(card.workspace)}`}
                          draggable
                          onDragStart={(e) => handleDragStart(e, card.workspace)}
                          className="animate-fade-in block cursor-grab rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/60 active:cursor-grabbing"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[10px] text-muted-foreground">
                              {detail?.case_number || card.workspace}
                            </span>
                            <span
                              className={['shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]', LANE_BADGE[lane]].join(' ')}
                            >
                              {detail?.status ?? t(laneLabelKey(lane))}
                            </span>
                          </div>
                          <div className="mt-1.5 truncate text-sm font-semibold text-foreground">
                            {detail?.title || card.workspace}
                          </div>
                          <div className="mt-1 truncate text-xs text-muted-foreground">
                            {detail
                              ? [detail.amount, detail.lead_lawyer].filter(Boolean).join(' · ')
                              : t('board.kanban.documents', { count: card.documents })}
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2 text-[10px] text-muted-foreground">
                            <span className="truncate">
                              {detail?.deadline
                                ? `${t('board.kanban.deadline')} ${detail.deadline}`
                                : t('board.kanban.analysis', { percent: card.analysisPercent })}
                            </span>
                            <span className="shrink-0">
                              {detail && card.documents > 0
                                ? t('board.kanban.uploadedProgress', {
                                  count: detail.uploaded_count,
                                  total: card.documents
                                })
                                : t('board.kanban.documents', { count: card.documents })}
                            </span>
                          </div>
                        </Link>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}

      {/* Destructive confirmation dialog */}
      <AlertDialog open={pendingAction?.action.kind === 'clear'} onOpenChange={(open) => { if (!open) handleCancelClear() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('board.kanban.clearConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('board.kanban.clearConfirmDesc', {
                case: pendingAction?.workspace ?? ''
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleCancelClear}>{t('board.kanban.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmClear}>{t('board.kanban.confirmClear')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
