import {
  deleteDocuments,
  getDocumentsPaginated,
  getDocumentMarkdown,
  getPipelineStatus,
  reprocessFailedDocuments,
  saveDocumentMarkdown,
  scanNewDocuments,
  type DocStatusResponse
} from '@/api/lightrag'
import {
  isRagReady,
  readinessRow,
  regenerateTarget,
  sourceDocOf
} from './evidenceFiles'

const POLL_MS = 3000
/** Upper bound on a local-LLM extraction of one evidence file. */
const IDLE_TIMEOUT_MS = 15 * 60 * 1000
/** How long to watch for `busy` before concluding nothing started. */
const START_WINDOW_MS = 20 * 1000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const readBusy = async (): Promise<boolean> => {
  // The endpoint can be slow while the event loop is busy extracting; a
  // failed poll is not a finished pipeline, so it only ends this read.
  try {
    return Boolean((await getPipelineStatus()).busy)
  } catch {
    return true
  }
}

/**
 * Block until the case pipeline has run and gone idle again.
 *
 * Two phases, because a job is queued before it is `busy`: the first waits
 * (bounded) for `busy` to appear so an idle-before-start reading does not
 * return early; the second waits for it to clear. When nothing becomes busy
 * inside the start window the trigger was a no-op and this resolves.
 */
export const waitForPipelineIdle = async (timeoutMs: number = IDLE_TIMEOUT_MS): Promise<void> => {
  const startDeadline = Date.now() + START_WINDOW_MS
  let sawBusy = false
  while (Date.now() < startDeadline) {
    if (await readBusy()) {
      sawBusy = true
      break
    }
    await sleep(POLL_MS)
  }
  if (!sawBusy) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await readBusy())) return
    await sleep(POLL_MS)
  }
  throw new Error('pipeline did not finish in time')
}

export type RegenerateOutcome =
  /** The edited content's row is indexed (chunks + graph written). */
  | { ok: true }
  | { ok: false; reason: 'busy' | 'not_ready' }

/**
 * Re-derive OKF / RAG / the graph from one evidence file using native
 * endpoints only, and report the REAL outcome rather than "a request was
 * accepted".
 *
 * Native facts this sequence is built on (verified against the 9621 API):
 * - Editing the Markdown (PUT /documents/{id}/markdown) only rewrites the
 *   file; nothing is re-extracted.
 * - /documents/scan deduplicates by path ("Skipping already processed file"),
 *   so an already-ingested Markdown is never re-read however it was edited.
 * - /documents/reprocess_failed touches FAILED/PENDING/interrupted rows only,
 *   yet answers "reprocessing_started" even when it resets zero rows.
 * - Deleting an ingested `.md` row also deletes the edited file under the
 *   input dir.
 *
 * So for an already-ingested Markdown: read the edited body, delete the stale
 * row, write the body back through the source row, then scan — the file is
 * ingested as a fresh row and extracted. Without an ingested Markdown (a
 * failed / interrupted upload) the native retry drives the pending rows.
 *
 * Success is read from the status feed afterwards: the row carrying this
 * evidence's products is `processed` with its graph written.
 */
export const regenerateEvidence = async (
  document: DocStatusResponse,
  documents: DocStatusResponse[]
): Promise<RegenerateOutcome> => {
  const target = regenerateTarget(documents, document)
  if (target) {
    // A `.md` uploaded directly has no source row to write the edit back
    // through; deleting it would lose the edit, so refuse instead.
    const writer = sourceDocOf(documents, document)
    if (!writer) return { ok: false, reason: 'not_ready' }
    let body: string
    try {
      body = await getDocumentMarkdown(target.id)
    } catch {
      return { ok: false, reason: 'not_ready' }
    }
    const deletion = await deleteDocuments([target.id])
    if (deletion.status !== 'deletion_started') return { ok: false, reason: 'busy' }
    await waitForPipelineIdle()
    await saveDocumentMarkdown(writer.id, body)
    const scan = await scanNewDocuments()
    if (scan.status !== 'scanning_started') return { ok: false, reason: 'busy' }
  } else {
    await reprocessFailedDocuments()
  }
  await waitForPipelineIdle()

  const response = await getDocumentsPaginated({
    page: 1,
    page_size: 50,
    sort_field: 'created_at',
    sort_direction: 'desc'
  })
  const row = readinessRow(response.documents, document)
  return isRagReady(row) ? { ok: true } : { ok: false, reason: 'not_ready' }
}
