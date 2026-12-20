import { describe, expect, test } from 'bun:test'
import type { DocStatusResponse } from '@/api/lightrag'
import {
  EVIDENCE_STAGES,
  basename,
  evidenceFilesForStage,
  evidenceStageCounts,
  isCleaningReady,
  isOkfGraphReady,
  isOkfReady,
  isRagReady,
  markdownFilename,
  okfFilename,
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
