import type { DocStatus } from '@/api/lightrag'

/** Status pill tone per doc status (mirrors the kanban lane vocabulary).
 *  Shared by the material cards and the evidence stage lists; kept in a
 *  non-component module so Fast Refresh is not disabled for either. */
export const STATUS_TONE: Record<DocStatus, string> = {
  pending: 'bg-lane-pending/15 text-lane-pending border-lane-pending/40',
  parsing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  analyzing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  processing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  preprocessed: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  processed: 'bg-lane-trial/15 text-lane-trial border-lane-trial/40',
  deleting: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40',
  failed: 'bg-destructive/15 text-destructive border-destructive/40'
}
