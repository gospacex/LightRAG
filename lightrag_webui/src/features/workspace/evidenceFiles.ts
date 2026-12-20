import type { DocStatusResponse } from '@/api/lightrag'

/**
 * The three evidence stages on the 证据 page, in pipeline order:
 *
 *   源证 (raw)      the original uploaded files — read-only
 *   清洗 (cleaning) the converted Markdown files — editable (data cleaning)
 *   OKF (okf)       the OKF/knowledge-graph derived products — read-only
 *
 * There is no separate artifact-listing endpoint: each stage's file list is
 * derived from the same `/documents/paginated` status feed, using exactly the
 * same predicates as `/documents/stats` counts (markdown_converted / okf_ready)
 * so the tab counts never disagree with the stat cards.
 */
export type EvidenceStage = 'raw' | 'cleaning' | 'okf'

export const EVIDENCE_STAGES: readonly EvidenceStage[] = ['raw', 'cleaning', 'okf']

/** Basename of a document's recorded file path (backend paths may be `/`-joined). */
export const basename = (filePath: string): string =>
  filePath.split('/').pop() || filePath

/** The Markdown artifact's display name: `合同.pdf` → `合同.md`. */
export const markdownFilename = (filePath: string): string => {
  const name = basename(filePath)
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.md`
}

/** The OKF artifact's display name: `合同.pdf` → `合同.okf`. */
export const okfFilename = (filePath: string): string => {
  const name = basename(filePath)
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.okf`
}

/** Mirrors /documents/stats' markdown_converted predicate. */
export const isCleaningReady = (doc: DocStatusResponse): boolean =>
  doc.status === 'processed' || doc.status === 'failed' || doc.chunks_count != null

/** Mirrors /documents/stats' okf_ready predicate. */
export const isOkfReady = (doc: DocStatusResponse): boolean => (doc.chunks_count ?? 0) > 0

/** True when the document's chunks are in the RAG index. The status feed's
 *  chunks_count is the durable evidence of indexing; `status` is only the
 *  pipeline phase and can lag behind (e.g. still `processing` after chunks
 *  were written). */
export const isRagReady = (doc: DocStatusResponse): boolean => (doc.chunks_count ?? 0) > 0

/** The four states the per-file RAG tag can show. `working` covers any
 *  pipeline phase that has not indexed chunks yet. */
export type RagTagState = 'ready' | 'working' | 'failed' | 'pending'

const PIPELINE_PHASES: ReadonlySet<string> = new Set([
  'parsing',
  'analyzing',
  'processing',
  'preprocessed'
])

/** Resolve the tag from the status feed, with the local one-shot trigger
 *  result taking precedence while the feed catches up. */
export const ragTagState = (
  doc: DocStatusResponse,
  local: 'idle' | 'working' | 'done' | 'failed' = 'idle'
): RagTagState => {
  if (local === 'working') return 'working'
  if (local === 'done') return 'ready'
  if (local === 'failed') return 'failed'
  if (isRagReady(doc)) return 'ready'
  if (doc.status === 'failed') return 'failed'
  if (PIPELINE_PHASES.has(doc.status)) return 'working'
  return 'pending'
}

/** The stage's evidence-file list, derived from one page of status rows.
 *
 * The OKF tab lists every *candidate* that has a cleaned Markdown body (the
 * same predicate as the 清洗 tab), not only the ones already generated. A
 * document with ``chunks_count === 0`` still shows here with a "生成 OKF"
 * action — filtering it out used to leave the tab apparently stuck in
 * "处理中" with no document to act on.
 */
export const evidenceFilesForStage = (
  docs: DocStatusResponse[],
  stage: EvidenceStage
): DocStatusResponse[] => {
  if (stage === 'cleaning') return docs.filter(isCleaningReady)
  if (stage === 'okf') return docs.filter(isCleaningReady)
  return docs
}

/** Tab badge counts from the same feed (not from the aggregate endpoint). */
export const evidenceStageCounts = (docs: DocStatusResponse[]): Record<EvidenceStage, number> => ({
  raw: docs.length,
  cleaning: docs.filter(isCleaningReady).length,
  okf: docs.filter(isOkfReady).length
})
