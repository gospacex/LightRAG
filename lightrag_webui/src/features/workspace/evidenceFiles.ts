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

/** The native KG-write marker from doc-status metadata. `None` means a
 *  document predating the marker; `pre_graph` means the extraction never
 *  reached the graph, so no OKF/graph products exist yet. */
export const okfGraphWriteState = (doc: DocStatusResponse): string | null => {
  const raw = doc.metadata?.kg_write_state
  return typeof raw === 'string' ? raw : null
}

/** True when the document really has OKF-derived graph products. Chunks alone
 *  are not enough: an interrupted extraction can leave chunks staged while the
 *  graph is still empty (`kg_write_state: pre_graph`). */
export const isOkfGraphReady = (doc: DocStatusResponse): boolean => {
  const marker = okfGraphWriteState(doc)
  if (marker === null) return isOkfReady(doc)
  return marker === 'graph_mutation_started'
}

/** True when the document finished the native pipeline and its chunks are in
 *  the RAG index. A `processing` row with staged chunks is not done: the
 *  extraction LLM may still fail, which is exactly the "处理中" stuck state. */
export const isRagReady = (doc: DocStatusResponse): boolean =>
  doc.status === 'processed' && isOkfGraphReady(doc) && (doc.chunks_count ?? 0) > 0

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
/** True when a record IS the converted Markdown file (`合同.md`). */
export const isMarkdownRecord = (doc: DocStatusResponse): boolean =>
  basename(doc.file_path).toLowerCase().endsWith('.md')

/**
 * The already-indexed Markdown document derived from `doc` — same stem,
 * `.md` suffix, a different row id. `null` when the edit target is itself
 * the `.md` row or no Markdown row has been ingested yet.
 *
 * Why it matters: editing the Markdown (PUT /documents/{id}/markdown) only
 * rewrites the file under the case input dir. Neither /documents/scan
 * (deduplicates by path: "Skipping already processed file") nor
 * /documents/reprocess_failed (FAILED/PENDING/interrupted rows only) will
 * re-extract a Markdown row that was already ingested, so a later edit would
 * never reach OKF / RAG / the graph. The native way out is to delete that
 * stale row (its chunks, vectors and graph entries go with it) and let the
 * next scan ingest the edited file as a fresh row.
 */
export const derivedMarkdownDoc = (
  docs: DocStatusResponse[],
  doc: DocStatusResponse
): DocStatusResponse | null => {
  if (isMarkdownRecord(doc)) return null
  const mdName = markdownFilename(doc.file_path)
  return docs.find((d) => d.id !== doc.id && basename(d.file_path) === mdName) ?? null
}

/**
 * The non-Markdown row a `.md` row was converted from (same stem). Deleting
 * an ingested `.md` row also removes the edited file under the input dir, so
 * the edit must be written back — and the write endpoint keys on a row id,
 * which after the delete is this source row.
 */
export const sourceDocOf = (
  docs: DocStatusResponse[],
  doc: DocStatusResponse
): DocStatusResponse | null => {
  if (!isMarkdownRecord(doc)) return doc
  const mdName = basename(doc.file_path)
  return (
    docs.find((d) => d.id !== doc.id && markdownFilename(d.file_path) === mdName) ?? null
  )
}

/**
 * The row a regenerate action must replace: the ingested `.md` row — the
 * edited file itself when `doc` is that row, otherwise the derived one.
 */
export const regenerateTarget = (
  docs: DocStatusResponse[],
  doc: DocStatusResponse
): DocStatusResponse | null => (isMarkdownRecord(doc) ? doc : derivedMarkdownDoc(docs, doc))

/**
 * The row whose readiness answers "did regeneration succeed": the `.md` row
 * for the same stem when one exists (it carries the edited content's
 * products), otherwise the original row.
 */
export const readinessRow = (
  docs: DocStatusResponse[],
  doc: DocStatusResponse
): DocStatusResponse => {
  // Resolve against the FRESH feed: the row may have been deleted and
  // re-ingested since `doc` was read (same id and path, new status).
  const base = docs.find((d) => d.id === doc.id || d.file_path === doc.file_path) ?? doc
  return derivedMarkdownDoc(docs, base) ?? base
}

/** One row per evidence stem, the `.md` row winning over its source upload.
 *  After an edit both rows exist (the source `合同.docx` and the ingested
 *  `合同.md`); listing both rendered two identical `合同.md` names. */
const onePerStem = (docs: DocStatusResponse[]): DocStatusResponse[] => {
  const byStem = new Map<string, DocStatusResponse>()
  for (const doc of docs) {
    const stem = markdownFilename(doc.file_path)
    const current = byStem.get(stem)
    if (!current || (isMarkdownRecord(doc) && !isMarkdownRecord(current))) {
      byStem.set(stem, doc)
    }
  }
  return docs.filter((doc) => byStem.get(markdownFilename(doc.file_path)) === doc)
}

export const evidenceFilesForStage = (
  docs: DocStatusResponse[],
  stage: EvidenceStage
): DocStatusResponse[] => {
  if (stage === 'cleaning') return onePerStem(docs.filter(isCleaningReady))
  if (stage === 'okf') return onePerStem(docs.filter(isCleaningReady))
  return docs
}

/** Tab badge counts from the same feed (not from the aggregate endpoint). */
export const evidenceStageCounts = (docs: DocStatusResponse[]): Record<EvidenceStage, number> => ({
  raw: docs.length,
  cleaning: onePerStem(docs.filter(isCleaningReady)).length,
  okf: onePerStem(docs.filter(isCleaningReady)).filter(isOkfReady).length
})
