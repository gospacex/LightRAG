import type { QuerySettings } from '@/stores/querySettings'

/**
 * UI state for the retrieval-page filter bar (law-case-workbench Task 14).
 * Maps to the /query filter parameters that already exist on the backend.
 */
export interface SearchFilterState {
  source: 'all' | 'raw' | 'markdown' | 'okf'
  docId: string
  elementType: 'all' | 'entity' | 'relation' | 'chunk'
  traceability: boolean
}

/**
 * Translate the filter bar state into a QuerySettings patch.
 *
 * `QuerySettings = Omit<QueryRequest, 'query'>`, so these keys flow straight
 * into the /query request built by useQuerySession. "all" selections are
 * omitted (undefined) so the backend keeps its default, backward-compatible
 * behaviour. The traceability toggle always maps to include_chunk_content.
 */
export function buildFilterPatch(state: SearchFilterState): Partial<QuerySettings> {
  const patch: Partial<QuerySettings> = {
    include_chunk_content: state.traceability
  }

  if (state.source !== 'all') {
    if (state.source !== 'raw' && state.source !== 'markdown' && state.source !== 'okf') {
      throw new Error(`unknown source filter: ${state.source}`)
    }
    patch.source_filter = state.source
  } else {
    patch.source_filter = undefined
  }

  if (state.docId.trim()) {
    patch.doc_ids = [state.docId.trim()]
  } else {
    patch.doc_ids = undefined
  }

  if (state.elementType !== 'all') {
    if (
      state.elementType !== 'entity' &&
      state.elementType !== 'relation' &&
      state.elementType !== 'chunk'
    ) {
      throw new Error(`unknown element type filter: ${state.elementType}`)
    }
    patch.chunk_type = [state.elementType]
  } else {
    patch.chunk_type = undefined
  }

  return patch
}
