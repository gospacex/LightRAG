import { validateWorkspaceName } from '@/stores/workspace'

/**
 * The analysis page's case scope (bug4: AI 分析默认关联案件问答).
 *
 * The analysis page's Q&A must default to the CURRENT CASE: every question
 * is answered against that case's evidence, so every request it sends has to
 * carry the case's workspace (the SPA's request layer turns the workspace
 * store's selection into the ``LIGHTRAG-WORKSPACE`` header — see
 * api/lightrag.ts). Two inputs feed that selection:
 *
 * - the ``:case`` route param (``/analysis/<case>`` deep links, e.g. a kanban
 *   card's analysis entry): the URL names the case, so the page adopts it —
 *   this is the "默认带当前案件上下文" default;
 * - the board's current case (the workspace store's selection, set by the
 *   board's case switcher): when the URL names no case, the page follows the
 *   board's selection, which is the case the user was last working on.
 *
 * An invalid ``:case`` param (a name the backend's workspace registry would
 * reject) is ignored rather than adopted: selecting it would make every
 * request fail closed with 400, and the board's selection stays the safer
 * scope. The backend re-validates whatever is selected, so this is an
 * up-front client guard, not a trust boundary.
 */

/** The case the analysis page's Q&A is scoped to; empty = the server's own
 *  default workspace (no case selected anywhere). */
export function resolveAnalysisCase(
  caseParam: string | undefined,
  currentSelection: string
): string {
  if (caseParam && validateWorkspaceName(caseParam) === null) {
    return caseParam
  }
  return currentSelection
}

/** The workspace selection the page should APPLY for this mount; null when
 *  the current selection already is the scope (no switch, so no identity
 *  epoch bump, so no remount). Only a valid ``:case`` param that differs
 *  from the current selection produces a selection. */
export function analysisCaseSelection(
  caseParam: string | undefined,
  currentSelection: string
): string | null {
  if (!caseParam || caseParam === currentSelection) return null
  return validateWorkspaceName(caseParam) === null ? caseParam : null
}
