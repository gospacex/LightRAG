import { describe, expect, it } from 'bun:test'
import {
  buildFilterPatch,
  type SearchFilterState
} from './searchFilters'

describe('buildFilterPatch (law-case-workbench Task 14)', () => {
  const base: SearchFilterState = {
    source: 'all',
    docId: '',
    elementType: 'all',
    traceability: true
  }

  it('maps all-choices to an empty patch (no filters applied)', () => {
    const patch = buildFilterPatch(base)
    expect(patch.source_filter).toBeUndefined()
    expect(patch.doc_ids).toBeUndefined()
    expect(patch.chunk_type).toBeUndefined()
    expect(patch.include_chunk_content).toBe(true)
  })

  it('maps a source selection to source_filter', () => {
    const patch = buildFilterPatch({ ...base, source: 'okf' })
    expect(patch.source_filter).toBe('okf')
  })

  it('maps a document selection to doc_ids', () => {
    const patch = buildFilterPatch({ ...base, docId: 'doc-123' })
    expect(patch.doc_ids).toEqual(['doc-123'])
  })

  it('maps an element type selection to chunk_type', () => {
    const patch = buildFilterPatch({ ...base, elementType: 'entity' })
    expect(patch.chunk_type).toEqual(['entity'])
  })

  it('rejects an unknown source value', () => {
    expect(() => buildFilterPatch({ ...base, source: 'bogus' as never })).toThrow()
  })

  it('traceability toggle controls include_chunk_content', () => {
    expect(buildFilterPatch({ ...base, traceability: false }).include_chunk_content).toBe(false)
  })
})
