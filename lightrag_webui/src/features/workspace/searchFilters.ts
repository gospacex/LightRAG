import type { QuerySettings } from '@/stores/querySettings'

/**
 * UI state for the retrieval-page filter bar (law-case-workbench Task 14).
 * Maps to the /query filter parameters that already exist on the backend.
 *
 * The 来源 / 文档id / 元素类型 filters were removed from the bar; only the
 * traceability toggle survives, plus the 案件 dropdown that switches the
 * workspace (a store action, not a query filter).
 */
export interface SearchFilterState {
  traceability: boolean
}

/**
 * Translate the filter bar state into a QuerySettings patch.
 *
 * `QuerySettings = Omit<QueryRequest, 'query'>`, so these keys flow straight
 * into the /query request built by useQuerySession. The traceability toggle
 * always maps to include_chunk_content.
 */
export function buildFilterPatch(state: SearchFilterState): Partial<QuerySettings> {
  return { include_chunk_content: state.traceability }
}
