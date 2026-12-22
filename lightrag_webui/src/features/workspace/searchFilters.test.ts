import { describe, expect, test } from 'bun:test'
import { buildFilterPatch, type SearchFilterState } from './searchFilters'

describe('buildFilterPatch (law-case-workbench Task 14)', () => {
  const base: SearchFilterState = {
    traceability: true
  }

  test('maps the traceability toggle to include_chunk_content', () => {
    expect(buildFilterPatch(base).include_chunk_content).toBe(true)
    expect(buildFilterPatch({ traceability: false }).include_chunk_content).toBe(false)
  })
})
