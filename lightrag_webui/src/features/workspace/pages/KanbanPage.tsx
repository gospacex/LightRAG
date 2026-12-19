import { useCallback, useEffect, useRef, useState } from 'react'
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
import { getDocumentStatusCounts } from '@/api/lightrag'
import { buildCaseCard, buildKanbanBoard, KANBAN_LANES, type KanbanLane, type KanbanBoard, type CaseCardData } from '../kanbanAggregation'
import { resolveLaneTransition, isDestructiveTransition, type KanbanAction } from '../kanbanTransitions'
import type { WorkspaceInfo } from '@/api/lightrag'

const LANE_TONE: Record<KanbanLane, string> = {
  pending: 'bg-lane-pending',
  investigating: 'bg-lane-investigating',
  trial: 'bg-lane-trial',
  closed: 'bg-lane-closed'
}

const LANE_BADGE: Record<KanbanLane, string> = {
  pending: 'bg-lane-pending/15 text-lane-pending border-lane-pending/40',
  investigating: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  trial: 'bg-lane-trial/15 text-lane-trial border-lane-trial/40',
  closed: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40'
}

const STATUSES_IN_FLIGHT = ['parsing', 'analyzing', 'processing', 'preprocessed']

/** The board: every case (workspace) as one card, placed in the lane its
 * document status distribution puts it in. Aggregates GET /workspaces (the
 * cases and their document totals) with one POST /documents/paginated per
 * case (its per-status counts) — the per-case workspace header rides on
 * getDocumentStatusCounts, not on the entry-wide workspace header.
 */
const fetchKanbanBoard = async (cases: WorkspaceInfo[]): Promise<KanbanBoard> => {
  const counts = await Promise.all(
    cases.map((workspace) =>
      getDocumentStatusCounts(workspace.workspace)
        .then((statusCounts) => [workspace, statusCounts] as const)
    )
  )
  return buildKanbanBoard(counts.map(([workspace, statusCounts]) => buildCaseCard(workspace, statusCounts)))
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

  const [board, setBoard] = useState<KanbanBoard | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  // DnD state
  const [draggedWorkspace, setDraggedWorkspace] = useState<string | null>(null)
  const [dragOverLane, setDragOverLane] = useState<KanbanLane | null>(null)
  const [pendingAction, setPendingAction] = useState<{ workspace: string; target: KanbanLane; action: KanbanAction } | null>(null)
  const boardRef = useRef<KanbanBoard | null>(null)

  useEffect(() => { boardRef.current = board }, [board])

  // The effect's own promise chain defers every setState past the await.
  useEffect(() => {
    let cancelled = false
    void fetchKanbanBoard(workspaces)
      .then((board) => {
        if (!cancelled) {
          setBoard(board)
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
      .then((board) => {
        setBoard(board)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load the kanban board:', error)
        setLoadFailed(true)
      })
      .finally(() => setRefreshing(false))
  }, [workspaces])

  const totalDocuments = workspaces.reduce((sum, workspace) => sum + (workspace.documents ?? 0), 0)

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

  const executeAction = useCallback(
    async (pending: { workspace: string; target: KanbanLane; action: KanbanAction }): Promise<void> => {
      const { workspace, target, action } = pending
      setPendingAction(null)

      if (action.kind === 'none') {
        toast.info(t('board.kanban.dragNoAction'))
        return
      }

      // Optimistic update: move the card before the API call.
      const currentBoard = boardRef.current
      if (currentBoard) {
        setBoard(moveCardOnBoard(currentBoard, workspace, target))
      }

      try {
        await action.run(workspace)
        toast.success(t('board.kanban.dragSuccess', { lane: t(`board.kanban.lane${target.charAt(0).toUpperCase()}${target.slice(1)}`) }))
        // Reload from server to get real counts.
        await reloadBoard()
      } catch (error) {
      // Rollback: restore the board from the last known state.
        if (currentBoard) setBoard(currentBoard)
        console.error('Kanban drag action failed:', error)
        toast.error(t('board.kanban.dragFailed'))
      }
    }, [reloadBoard, t])

  const handleDrop = useCallback((e: React.DragEvent, target: KanbanLane): void => {
    e.preventDefault()
    setDragOverLane(null)
    const workspace = draggedWorkspace ?? e.dataTransfer.getData('text/plain')
    setDraggedWorkspace(null)
    if (!workspace) return

    const sourceLane = boardRef.current?.lanes.find((l) => l.cards.some((c) => c.workspace === workspace))?.lane
    if (!sourceLane || sourceLane === target) return

    const action = resolveLaneTransition(sourceLane, target)
    const pending = { workspace, target, action }
    if (isDestructiveTransition(action)) {
      // Destructive: confirm first.
      setPendingAction(pending)
    } else {
      // Non-destructive: run immediately, passing the just-built payload —
      // reading `pendingAction` from this closure would see the pre-set
      // (null) state and no-op.
      void executeAction(pending)
    }
  }, [draggedWorkspace, executeAction])

  const handleConfirmClear = useCallback((): void => {
    // The confirm dialog only renders while pendingAction is set, so the
    // current render's closure carries the payload to run.
    if (pendingAction) void executeAction(pendingAction)
  }, [executeAction, pendingAction])

  const handleCancelClear = useCallback((): void => {
    setPendingAction(null)
  }, [])

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => void fetchWorkspaces().then(() => reloadBoard())}
            disabled={refreshing}
          >
            <RefreshCwIcon
              className={['size-4', refreshing && 'animate-spin'].filter(Boolean).join(' ')}
              aria-hidden="true"
            />
            {t('board.kanban.refresh')}
          </Button>
        </div>
        <WorkspaceSwitcher
          trigger={
            <Button size="sm">
              <PlusIcon className="size-4" aria-hidden="true" />
              {t('board.kanban.createCase')}
            </Button>
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-full border border-border bg-card px-2 py-0.5">
          {t('board.kanban.totalCases', { count: board?.totalCases ?? workspaces.length })}
        </span>
        <span className="rounded-full border border-border bg-card px-2 py-0.5">
          {t('board.kanban.totalDocuments', { count: totalDocuments })}
        </span>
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
      ) : board.totalCases === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card py-10">
          <p className="text-sm text-muted-foreground">{t('board.kanban.noCases')}</p>
          <WorkspaceSwitcher
            trigger={
              <Button size="sm">
                <PlusIcon className="size-4" aria-hidden="true" />
                {t('board.kanban.createCase')}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid min-h-0 grow grid-cols-1 gap-3 overflow-y-auto sm:grid-cols-2 xl:grid-cols-4">
          {board.lanes.map(({ lane, cards }) => (
            <section
              key={lane}
              onDragOver={(e) => handleDragOver(e, lane)}
              onDragLeave={() => handleDragLeave(lane)}
              onDrop={(e) => handleDrop(e, lane)}
              className={[
                'flex flex-col gap-2 overflow-y-auto rounded-xl border bg-card p-2 transition-colors',
                dragOverLane === lane ? 'border-primary/60 bg-primary/5' : 'border-border'
              ].join(' ')}
            >
              <header className="flex items-center gap-2 px-1 py-1">
                <span className={`size-2 rounded-full ${LANE_TONE[lane]}`} aria-hidden="true" />
                <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t(`board.kanban.lane${lane.charAt(0).toUpperCase()}${lane.slice(1)}`)}
                </h2>
                <span className="ml-auto text-xs text-muted-foreground">{cards.length}</span>
              </header>

              {cards.length === 0 ? (
                <p className="px-1 py-2 text-xs text-muted-foreground/70">{t('board.kanban.laneEmpty')}</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {cards.map((card) => (
                    <Link
                      key={card.workspace}
                      to={`/analysis/${encodeURIComponent(card.workspace)}`}
                      draggable
                      onDragStart={(e) => handleDragStart(e, card.workspace)}
                      className="animate-fade-in block cursor-grab rounded-lg border border-transparent bg-secondary/40 p-2 transition-colors hover:border-primary/60 hover:bg-secondary active:cursor-grabbing"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{card.workspace}</span>
                        <span
                          className={['ml-auto shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]', LANE_BADGE[lane]].join(' ')}
                        >
                          {t('board.kanban.documents', { count: card.documents })}
                        </span>
                      </div>
                      {STATUSES_IN_FLIGHT.some((status) => (card.counts[status] ?? 0) > 0) && (
                        <p className="mt-1 text-[10px] text-lane-investigating">
                          {t('board.kanban.inFlight', {
                            count: STATUSES_IN_FLIGHT.reduce(
                              (sum, status) => sum + (card.counts[status] ?? 0),
                              0
                            )
                          })}
                        </p>
                      )}
                      <div className="mt-2 flex items-center gap-2">
                        <div className="h-1.5 grow overflow-hidden rounded-full bg-secondary">
                          <div
                            className="h-full rounded-full bg-lane-trial transition-all"
                            style={{ width: `${card.analysisPercent}%` }}
                          />
                        </div>
                        <span className="text-[10px] text-muted-foreground">
                          {t('board.kanban.analysis', { percent: card.analysisPercent })}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          ))}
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
