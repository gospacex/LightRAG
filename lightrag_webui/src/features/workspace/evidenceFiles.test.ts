import { describe, expect, test } from 'bun:test'
import type { DocStatusResponse } from '@/api/lightrag'
import {
  EVIDENCE_STAGES,
  basename,
  evidenceFilesForStage,
  evidenceStageCounts,
  derivedMarkdownDoc,
  isCleaningReady,
  isOkfGraphReady,
  isOkfReady,
  isRagReady,
  markdownFilename,
  isMarkdownRecord,
  okfFilename,
  readinessRow,
  regenerateTarget,
  sourceDocOf,
  ragTagState
} from './evidenceFiles'

const doc = (id: string, patch: Partial<DocStatusResponse> = {}): DocStatusResponse => ({
  id,
  content_summary: '',
  content_length: 100,
  status: 'pending',
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  file_path: `inputs/${id}.pdf`,
  ...patch
})

describe('evidence artifact names', () => {
  test('basename strips the backend path prefix', () => {
    expect(basename('inputs/合同.pdf')).toBe('合同.pdf')
    expect(basename('合同.pdf')).toBe('合同.pdf')
  })

  test('cleaning shows .md and OKF shows .okf', () => {
    expect(markdownFilename('inputs/合同.pdf')).toBe('合同.md')
    expect(okfFilename('inputs/合同.pdf')).toBe('合同.okf')
    expect(markdownFilename('inputs/README')).toBe('README.md')
    expect(okfFilename('inputs/.env')).toBe('.env.okf')
  })
})

describe('evidence stage predicates (same as /documents/stats)', () => {
  test('processed, failed and chunked rows are cleaning-ready', () => {
    expect(isCleaningReady(doc('a', { status: 'processed' }))).toBe(true)
    expect(isCleaningReady(doc('b', { status: 'failed' }))).toBe(true)
    expect(isCleaningReady(doc('c', { status: 'pending', chunks_count: 0 }))).toBe(true)
    expect(isCleaningReady(doc('d', { status: 'pending' }))).toBe(false)
  })

  test('only rows with chunks are OKF-ready', () => {
    expect(isOkfReady(doc('a', { chunks_count: 3 }))).toBe(true)
    expect(isOkfReady(doc('b', { chunks_count: 0 }))).toBe(false)
    expect(isOkfReady(doc('c'))).toBe(false)
  })
})

describe('RAG tag states', () => {
  test('an interrupted extraction is not RAG ready despite staged chunks', () => {
    const stuck = doc('a', {
      status: 'processing',
      chunks_count: 1,
      metadata: { kg_write_state: 'pre_graph' }
    })
    expect(isOkfGraphReady(stuck)).toBe(false)
    expect(isRagReady(stuck)).toBe(false)
    expect(ragTagState(stuck)).toBe('working')
  })

  test('a completed native pipeline is RAG ready', () => {
    const done = doc('a', {
      status: 'processed',
      chunks_count: 4,
      metadata: { kg_write_state: 'graph_mutation_started' }
    })
    expect(isOkfGraphReady(done)).toBe(true)
    expect(isRagReady(done)).toBe(true)
    expect(ragTagState(done)).toBe('ready')
    // Documents predating the marker fall back to the chunks predicate.
    expect(isOkfGraphReady(doc('b', { status: 'processed', chunks_count: 4 }))).toBe(true)
    expect(isRagReady(doc('c', { status: 'processed', chunks_count: 0 }))).toBe(false)
  })

  test('pipeline phases show working; failed and pending are distinct', () => {
    expect(ragTagState(doc('a', { status: 'processing' }))).toBe('working')
    expect(ragTagState(doc('b', { status: 'parsing' }))).toBe('working')
    expect(ragTagState(doc('c', { status: 'failed' }))).toBe('failed')
    expect(ragTagState(doc('d', { status: 'pending' }))).toBe('pending')
  })

  test('local trigger result wins until the status feed catches up', () => {
    const pendingDoc = doc('a', { status: 'pending' })
    expect(ragTagState(pendingDoc, 'working')).toBe('working')
    expect(ragTagState(pendingDoc, 'done')).toBe('ready')
    expect(ragTagState(pendingDoc, 'failed')).toBe('failed')
    expect(ragTagState(pendingDoc, 'idle')).toBe('pending')
  })
})

describe('evidence stage lists', () => {
  const docs = [
    doc('pending'),
    doc('converted', { status: 'processed', chunks_count: 0 }),
    doc('okf', { status: 'processed', chunks_count: 4 })
  ]

  test('stage order is the pipeline order', () => {
    expect(EVIDENCE_STAGES).toEqual(['raw', 'cleaning', 'okf'])
  })

  test('raw lists everything; cleaning and OKF list generation candidates', () => {
    expect(evidenceFilesForStage(docs, 'raw').map((d) => d.id)).toEqual(['pending', 'converted', 'okf'])
    expect(evidenceFilesForStage(docs, 'cleaning').map((d) => d.id)).toEqual(['converted', 'okf'])
    // The OKF tab lists every cleaned candidate, not just the already-generated
    // ones — otherwise a document with no OKF yet is invisible and the tab
    // looks permanently stuck in "处理中" with no generate action to click.
    expect(evidenceFilesForStage(docs, 'okf').map((d) => d.id)).toEqual(['converted', 'okf'])
    // isOkfReady still distinguishes the two so the UI shows generate vs view.
    expect(isOkfReady(docs[1])).toBe(false)
    expect(isOkfReady(docs[2])).toBe(true)
  })

  test('tab counts agree with the lists', () => {
    expect(evidenceStageCounts(docs)).toEqual({ raw: 3, cleaning: 2, okf: 1 })
  })

  test('an empty feed yields empty lists, never a crash', () => {
    expect(evidenceFilesForStage([], 'cleaning')).toEqual([])
    expect(evidenceStageCounts([])).toEqual({ raw: 0, cleaning: 0, okf: 0 })
  })
})

describe('edited Markdown re-derivation', () => {
  const done = { status: 'processed' as const, chunks_count: 1, metadata: { kg_write_state: 'graph_mutation_started' } }
  const source = doc('docx', { file_path: 'inputs/合同.docx', ...done })
  const ingested = doc('md1', { file_path: 'inputs/合同.md', ...done })
  const other = doc('o', { file_path: 'inputs/别的.docx', ...done })

  test('the ingested .md row of the same stem is the edit target', () => {
    expect(derivedMarkdownDoc([source, ingested, other], source)?.id).toBe('md1')
    // No Markdown ingested yet, or the row is itself the .md: nothing to replace.
    expect(derivedMarkdownDoc([source, other], source)).toBeNull()
    expect(derivedMarkdownDoc([source, ingested], ingested)).toBeNull()
  })

  test('a .md row is its own regenerate target; a source row is not', () => {
    expect(regenerateTarget([source, ingested], ingested)?.id).toBe('md1')
    expect(regenerateTarget([source, ingested], source)?.id).toBe('md1')
    expect(regenerateTarget([source], source)).toBeNull()
  })

  test('readiness is read from the .md row, which carries the edited products', () => {
    const stale = { ...source, id: 'docx' }
    const edited = doc('md1', { file_path: 'inputs/合同.md', status: 'failed' })
    expect(readinessRow([stale, edited], stale).id).toBe('md1')
    expect(isRagReady(readinessRow([stale, edited], stale))).toBe(false)
    expect(readinessRow([source], source).id).toBe('docx')
    expect(isMarkdownRecord(ingested)).toBe(true)
    expect(isMarkdownRecord(source)).toBe(false)
  })

  test('readiness resolves against the fresh feed, not the stale object', () => {
    const stale = { ...ingested, status: 'processing' as const }
    const fresh = doc('md1', { file_path: 'inputs/合同.md', ...done })
    // Same id and path re-ingested: the fresh processed row wins.
    expect(isRagReady(readinessRow([fresh, source], stale))).toBe(true)
    // Still mid-extraction in the feed: not ready, whatever the old object said.
    const stillRunning = { ...ingested, status: 'processing' as const }
    expect(isRagReady(readinessRow([stillRunning, source], ingested))).toBe(false)
  })

  test('the write-back row of a .md row is its same-stem source upload', () => {
    expect(sourceDocOf([source, ingested], ingested)?.id).toBe('docx')
    // A source row writes back through itself; a lone .md upload has none.
    expect(sourceDocOf([source, ingested], source)?.id).toBe('docx')
    expect(sourceDocOf([ingested], ingested)).toBeNull()
  })

  test('cleaning and OKF list one row per stem, the .md row winning', () => {
    const docs = [ingested, source, other]
    const cleaning = evidenceFilesForStage(docs, 'cleaning')
    expect(cleaning.map((d) => d.id)).toEqual(['md1', 'o'])
    expect(evidenceFilesForStage(docs, 'okf').map((d) => d.id)).toEqual(['md1', 'o'])
    expect(evidenceStageCounts(docs)).toEqual({ raw: 3, cleaning: 2, okf: 2 })
  })
})
