import type { KanbanLane } from './kanbanAggregation'
import {
  scanNewDocumentsForWorkspace,
  reprocessFailedForWorkspace,
  clearDocumentsForWorkspace,
  type ScanResponse,
  type ReprocessFailedResponse,
  type DocActionResponse
} from '@/api/lightrag'

/**
 * Kanban drag-and-drop: which lane transitions have a backend action, and
 * which are informational only. The board's lanes are derived from document
 * status counts, so a lane move is a request to change that distribution —
 * only the transitions the pipeline can actually drive have an action.
 *
 * Lane semantics (from kanbanAggregation.ts laneFromCounts):
 *   pending       — no documents
 *   investigating — documents in flight (parsing/analyzing/processing/preprocessed)
 *   trial         — documents failed or deleting
 *   closed        — all documents processed
 */

export type KanbanAction =
  | { kind: 'scan'; run: (workspace: string) => Promise<ScanResponse> }
  | { kind: 'reprocess'; run: (workspace: string) => Promise<ReprocessFailedResponse> }
  | { kind: 'clear'; run: (workspace: string) => Promise<DocActionResponse> }
  | { kind: 'none'; reason: string }

/**
 * Resolve a drag from `source` to `target` into the action the backend can
 * perform for that workspace. Returns { kind: 'none' } for transitions the
 * pipeline doesn't drive (the board shows the lane the counts compute to;
 * a drag to a lane the counts can't reach is informational, not a command).
 */
export const resolveLaneTransition = (
  source: KanbanLane,
  target: KanbanLane
): KanbanAction => {
  // pending → investigating: start scanning (documents enter the pipeline)
  if (source === 'pending' && target === 'investigating') {
    return { kind: 'scan', run: (w) => scanNewDocumentsForWorkspace(w) }
  }

  // trial → investigating: reprocess failed documents (retry)
  if (source === 'trial' && target === 'investigating') {
    return { kind: 'reprocess', run: (w) => reprocessFailedForWorkspace(w) }
  }

  // closed → pending: clear all documents (destructive — UI confirms first)
  // Any → pending: clearing is the only way back to empty
  if (target === 'pending' && source !== 'pending') {
    return { kind: 'clear', run: (w) => clearDocumentsForWorkspace(w) }
  }

  // Transitions the pipeline can't drive directly:
  //   investigating → closed: processing must complete naturally
  //   investigating → trial: failure happens during processing
  //   pending → trial/closed: no documents to fail or process
  //   trial → closed: failed docs must be reprocessed first
  //   closed → investigating/trial: documents are gone
  return { kind: 'none', reason: 'noAction' }
}

/** Lane transitions that are destructive and need user confirmation. */
export const isDestructiveTransition = (action: KanbanAction): boolean => action.kind === 'clear'
