import type { OntologyAboxFact } from '@/api/lightrag'

/**
 * The graph facts a similar-case query is derived from: ABox classification
 * rows (entity + class). The panel takes the top-frequency concept as the
 * query word, and falls back to entity names when the graph is too thin
 * for a concept to mean anything.
 */
export type SimilarCaseGraphInput = {
  /** Only entity + class are read; evidence counts are irrelevant here. */
  facts: ReadonlyArray<Pick<OntologyAboxFact, 'entity' | 'class'>>
  total: number
}

/** The catch-all class label carries no legal meaning — a query built from
 *  "Other" matches nothing a lawyer wants, so it never becomes the query. */
const CATCH_ALL_CLASS = '其他'

/**
 * Derive the similar-case query word from the current case's graph.
 * Null when there is nothing to derive from — the panel then stays a pure
 * manual form rather than sending a blank query.
 */
export const deriveSimilarCaseQuery = (input: SimilarCaseGraphInput): string | null => {
  if (input.facts.length === 0 || input.total === 0) return null
  const counts = new Map<string, number>()
  for (const fact of input.facts) {
    const cls = fact.class?.trim()
    if (!cls || cls === CATCH_ALL_CLASS) continue
    counts.set(cls, (counts.get(cls) ?? 0) + 1)
  }
  // Map iteration order is first-seen, and Array.prototype.sort is stable,
  // so equal counts break toward the first-seen concept.
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const [topConcept] = ranked[0] ?? []
  if (topConcept) return topConcept
  const names = input.facts.map((f) => f.entity?.trim()).filter(Boolean)
  return names.length > 0 ? names[0] : null
}
