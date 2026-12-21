import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import { useQuerySettingsStore } from '@/stores/querySettings'
import { useWorkspaceStore } from '@/stores/workspace'
import {
  getOntologyAbox,
  insertText,
  querySimilarCases,
  scanNewDocuments,
  scanNewDocumentsForWorkspace,
  type SimilarCaseEntry,
  type SimilarCaseResponse,
  type SimilarCaseSourceMeta
} from '@/api/lightrag'
import WorkspaceQueryView from '../WorkspaceQueryView'
import ProvenancePanel from './ProvenancePanel'
import {
  analysisCaseSelection,
  resolveAnalysisCase
} from '../caseContext'
import {
  buildFilterPatch,
  type SearchFilterState
} from '../searchFilters'
import { PRESET_PROMPTS } from '../analysisPresets'
import { deriveSimilarCaseQuery } from '../similarCases'
import { waitForPipelineIdle } from '../regenerate'

/**
 * 检索: the entry's existing query page, re-hosted as a board module so the
 * shell gets its module nav. A workspace-specific filter bar (source / doc /
 * element type / traceability) feeds the shared query session through the
 * querySettings store — the backend /query filter parameters already exist.
 *
 * Case scope (bug4): the page defaults to the CURRENT CASE. The ``:case``
 * route param (deep links) is adopted as the workspace selection, so every
 * question — typed or preset — is answered against that case's evidence
 * with the request layer's LIGHTRAG-WORKSPACE header; without a param the
 * page follows the board's selected case. The banner makes the scope
 * explicit instead of implicit.
 *
 * Two tabs: 案件分析 (the query session) and 溯源 (where each answer's data
 * came from — see ProvenancePanel). The query view stays mounted while the
 * 溯源 tab is shown, only hidden: unmounting it would abort a question that
 * is still being answered.
 */
/**
 * One source's status row inside the similar-case panel: how the backing
 * source answered (ok / unconfigured / error). A `skipped` source was not
 * queried at all (single-source query) and renders nothing.
 */
const SourceStatus = ({ meta }: { meta: SimilarCaseSourceMeta }) => {
  const { t } = useTranslation()
  if (meta.status === 'skipped') return null
  const tone =
    meta.status === 'ok'
      ? 'text-emerald-600'
      : meta.status === 'unconfigured'
        ? 'text-amber-600'
        : 'text-red-600'
  return (
    <p className={`text-xs ${tone}`}>
      {meta.status === 'ok'
        ? t('board.analysis.similar.statusOk')
        : meta.status === 'unconfigured'
          ? t('board.analysis.similar.statusUnconfigured')
          : `${t('board.analysis.similar.statusError')}${meta.error ? `: ${meta.error}` : ''}`}
    </p>
  )
}

type AnalysisTab = 'analysis' | 'provenance'

const ANALYSIS_TABS: readonly { id: AnalysisTab; labelKey: string }[] = [
  { id: 'analysis', labelKey: 'board.analysis.tabs.analysis' },
  { id: 'provenance', labelKey: 'board.analysis.tabs.provenance' }
]

export default function SearchPage() {
  const { t } = useTranslation()
  const identityEpoch = useIdentityEpochStore((state) => state.epoch)
  const updateQuerySettings = useQuerySettingsStore.use.updateQuerySettings()
  const currentWorkspace = useWorkspaceStore.use.workspace()
  const setWorkspace = useWorkspaceStore.use.setWorkspace()
  const { case: caseParam } = useParams<{ case: string }>()
  const [filters, setFilters] = useState<SearchFilterState>({
    source: 'all',
    docId: '',
    elementType: 'all',
    traceability: true
  })
  const [tab, setTab] = useState<AnalysisTab>('analysis')
  const tablistRef = useRef<HTMLDivElement>(null)

  // Adopt the deep link's case as the current case (bug4): switching the
  // store selection is what injects the case workspace into every request
  // the query session sends. setWorkspace no-ops when the selection already
  // is the case, so the epoch-bump remount this effect survives cannot loop.
  useEffect(() => {
    const selection = analysisCaseSelection(caseParam, currentWorkspace)
    if (selection) setWorkspace(selection)
  }, [caseParam, currentWorkspace, setWorkspace])

  const scope = resolveAnalysisCase(caseParam, currentWorkspace)

  const apply = (next: SearchFilterState) => {
    setFilters(next)
    updateQuerySettings(buildFilterPatch(next))
  }

  // 类案参考: the embedded similar-case panel. Kept above the query session
  // so the analysis page's first screen stays the main flow; failures never
  // block it (a failed lookup is the empty state, a failed cite only toasts).
  const [similarQuery, setSimilarQuery] = useState('')
  const [similarResult, setSimilarResult] = useState<SimilarCaseResponse | null>(null)
  const [similarLoading, setSimilarLoading] = useState(false)
  const [citing, setCiting] = useState<string | null>(null)

  // Pull the query word from the current case's ABox facts (top-frequency
  // concept, entity names when the graph is too thin for a concept). A
  // failed /ontology/abox fetch leaves the manual form untouched.
  const pullFromCase = async () => {
    const abox = await getOntologyAbox(100).catch(() => null)
    const derived =
      abox && abox.coverage.total_entities > 0
        ? deriveSimilarCaseQuery({ facts: abox.facts, total: abox.coverage.total_entities })
        : null
    setSimilarQuery((prev) => (derived ? derived : prev))
  }

  const runSimilarQuery = async () => {
    const query = similarQuery.trim()
    if (!query) return
    setSimilarLoading(true)
    setSimilarResult(null)
    try {
      setSimilarResult(await querySimilarCases(query, currentWorkspace))
    } catch {
      /* panel never blocks the analysis page: a failed lookup is shown as
         the empty state, the main flow is untouched */
    } finally {
      setSimilarLoading(false)
    }
  }

  // Cite a case into the current workspace's KB through the native link:
  // write the case card as text, scan it into the pipeline, wait for idle.
  const citeCase = async (entry: SimilarCaseEntry) => {
    if (!entry.title) return
    setCiting(entry.title)
    try {
      await insertText(
        `# 类案参考 — ${entry.title}\n\n` +
          `${entry.court ? `法院：${entry.court}\n` : ''}` +
          `${entry.date ? `日期：${entry.date}\n` : ''}` +
          `${entry.snippet ? `摘要：${entry.snippet}\n\n` : ''}` +
          `链接：${entry.url ?? ''}\n`,
      )
      if (currentWorkspace) await scanNewDocumentsForWorkspace(currentWorkspace)
      else await scanNewDocuments()
      await waitForPipelineIdle()
    } catch {
      toast.error(t('board.analysis.similar.citeFailed'))
      /* KB unchanged */
    } finally {
      setCiting(null)
    }
  }

  const handleTabKeyDown = (event: React.KeyboardEvent) => {
    const current = ANALYSIS_TABS.findIndex((item) => item.id === tab)
    const last = ANALYSIS_TABS.length - 1
    const moves: Record<string, number> = {
      ArrowRight: (current + 1) % ANALYSIS_TABS.length,
      ArrowLeft: (current - 1 + ANALYSIS_TABS.length) % ANALYSIS_TABS.length,
      Home: 0,
      End: last
    }
    const next = moves[event.key]
    if (next === undefined) return
    event.preventDefault()
    setTab(ANALYSIS_TABS[next].id)
    tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  const selectCls =
    'h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground'

  return (
    <div className="flex h-full flex-col gap-2 p-2 md:p-4">
      <div
        ref={tablistRef}
        role="tablist"
        aria-label={t('board.title.analysis')}
        onKeyDown={handleTabKeyDown}
        className="flex shrink-0 gap-1 border-b border-border"
      >
        {ANALYSIS_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`analysis-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`analysis-panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            className={[
              'border-b-2 px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              tab === item.id
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            ].join(' ')}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>

      {/* Kept mounted (only hidden) on the 溯源 tab so an in-flight question is
          not aborted by looking at provenance. */}
      <div
        id="analysis-panel-analysis"
        role="tabpanel"
        aria-labelledby="analysis-tab-analysis"
        className={tab === 'analysis' ? 'contents' : 'hidden'}
      >
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-3 py-2">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t('board.search.source')}
            <select
              className={selectCls}
              value={filters.source}
              onChange={(e) =>
                apply({ ...filters, source: e.target.value as SearchFilterState['source'] })
              }
            >
              <option value="all">{t('board.search.all')}</option>
              <option value="raw">RAW</option>
              <option value="markdown">Markdown</option>
              <option value="okf">OKF</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t('board.search.docId')}
            <input
              className={`${selectCls} w-44`}
              value={filters.docId}
              placeholder={t('board.search.docIdPlaceholder')}
              onChange={(e) => apply({ ...filters, docId: e.target.value })}
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t('board.search.elementType')}
            <select
              className={selectCls}
              value={filters.elementType}
              onChange={(e) =>
                apply({ ...filters, elementType: e.target.value as SearchFilterState['elementType'] })
              }
            >
              <option value="all">{t('board.search.all')}</option>
              <option value="entity">{t('board.search.entity')}</option>
              <option value="relation">{t('board.search.relation')}</option>
              <option value="chunk">{t('board.search.chunk')}</option>
            </select>
          </label>
          <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={filters.traceability}
              onChange={(e) => apply({ ...filters, traceability: e.target.checked })}
            />
            {t('board.search.traceability')}
          </label>
        </div>
        {/* Case context (bug4): which case the Q&A below is scoped to — the
          deep link's case, else the board's selected case; the note states
          the scope instead of leaving it implicit. */}
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-xs">
          <span className="shrink-0 text-muted-foreground">{t('board.analysis.caseLabel')}</span>
          {scope ? (
            <>
              <span className="truncate font-medium text-foreground" title={scope}>
                {scope}
              </span>
              <span className="ml-auto shrink-0 text-muted-foreground">{t('board.analysis.caseScope')}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{t('board.analysis.selectCase')}</span>
          )}
        </div>
        {/* 类案参考: dual-source similar-case reference embedded ABOVE the
            query session — the first screen stays the main analysis flow. */}
        <section
          aria-label={t('board.analysis.similar.title')}
          className="rounded-xl border border-border bg-card px-3 py-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={similarQuery}
              onChange={(e) => setSimilarQuery(e.target.value)}
              placeholder={t('board.analysis.similar.queryPlaceholder')}
              className="h-8 min-w-48 flex-1 rounded-lg border border-border bg-background px-2 text-xs text-foreground"
            />
            <button
              type="button"
              onClick={pullFromCase}
              className="h-8 shrink-0 rounded-lg border border-border bg-background px-3 text-xs text-foreground hover:bg-muted"
            >
              {t('board.analysis.similar.fromCase')}
            </button>
            <button
              type="button"
              disabled={similarLoading}
              onClick={runSimilarQuery}
              className="h-8 shrink-0 rounded-lg bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50"
            >
              {t('board.analysis.similar.query')}
            </button>
          </div>
          {similarResult && (
            <div className="mt-2 flex flex-col gap-3 md:flex-row">
              <div className="min-w-0 grow">
                <h4 className="text-sm font-medium text-foreground">
                  {t('board.analysis.similar.casesHeading')}
                </h4>
                <SourceStatus meta={similarResult.meta.devnors} />
                {similarResult.cases.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('board.analysis.similar.emptyHint')}
                  </p>
                ) : (
                  similarResult.cases.map((entry) => (
                    <article
                      key={entry.url ?? entry.title}
                      className="mt-1 rounded-lg border border-border px-2 py-1.5"
                    >
                      <a
                        href={entry.url ?? undefined}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-foreground hover:underline"
                      >
                        {entry.title}
                      </a>
                      {entry.court && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {entry.court}
                        </span>
                      )}
                      {entry.date && <time className="text-xs text-muted-foreground">{entry.date}</time>}
                      <button
                        type="button"
                        disabled={citing !== null}
                        onClick={() => citeCase(entry)}
                        className="mt-1 rounded-md border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        {citing === entry.title
                          ? t('board.analysis.similar.citing')
                          : t('board.analysis.similar.cite')}
                      </button>
                    </article>
                  ))
                )}
              </div>
              <div className="min-w-0 grow">
                <h4 className="text-sm font-medium text-foreground">
                  {t('board.analysis.similar.updatesHeading')}
                </h4>
                <SourceStatus meta={similarResult.meta.anysearch} />
                {similarResult.updates.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('board.analysis.similar.emptyHint')}
                  </p>
                ) : (
                  similarResult.updates.map((entry) => (
                    <article
                      key={entry.url ?? entry.title}
                      className="mt-1 rounded-lg border border-border px-2 py-1.5"
                    >
                      <a
                        href={entry.url ?? undefined}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-foreground hover:underline"
                      >
                        {entry.title}
                      </a>
                      {entry.published && (
                        <time className="text-xs text-muted-foreground">{entry.published}</time>
                      )}
                    </article>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
        <div className="min-h-0 grow">
          <WorkspaceQueryView key={identityEpoch} presets={PRESET_PROMPTS} />
        </div>
      </div>
      {tab === 'provenance' && (
        <div
          id="analysis-panel-provenance"
          role="tabpanel"
          aria-labelledby="analysis-tab-provenance"
          className="min-h-0 grow"
        >
          <ProvenancePanel />
        </div>
      )}
    </div>
  )
}
