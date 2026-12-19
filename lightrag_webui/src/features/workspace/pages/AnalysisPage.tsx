import { type ChangeEvent, useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Loader2Icon, SparklesIcon, TimerIcon } from 'lucide-react'
import { useQuerySettingsStore } from '@/stores/querySettings'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkspaceQueryView from '../WorkspaceQueryView'
import Button from '@/components/ui/Button'
import {
  extractCaseTimeline,
  getCases,
  type CaseSummary,
  type TimelineEntry
} from '@/api/lightrag'

/** Evidence-source provenance buckets the server accepts (raw|markdown|okf). */
const SOURCE_FILTERS: { id: 'raw' | 'markdown' | 'okf' | undefined; labelKey: string }[] = [
  { id: undefined, labelKey: 'board.analysis.provenanceFilters.all' },
  { id: 'raw', labelKey: 'board.analysis.provenanceFilters.raw' },
  { id: 'markdown', labelKey: 'board.analysis.provenanceFilters.markdown' },
  { id: 'okf', labelKey: 'board.analysis.provenanceFilters.okf' }
]

/** Chunk-type buckets the server accepts (entity|relation|chunk). */
const CHUNK_TYPES = ['entity', 'relation', 'chunk'] as const

/**
 * 分析 (law-case-workbench): the case chat — the query view with the timeline
 * rail. The chat sends /query with the evidence provenance filters
 * (source_filter / chunk_type) and the case-analysis prompt template wired
 * below; the timeline rail extracts the case's event chain via
 * POST /cases/{id}/timeline (synchronous on the server: a failure stores
 * nothing, so retry is always safe). The case identity is the route argument
 * when present (/analysis/:case) and the current case otherwise; the kanban
 * cards deep-link through the former.
 */
export default function AnalysisPage() {
  const { t } = useTranslation()
  const { case: caseParam } = useParams()
  const currentWorkspace = useWorkspaceStore.use.workspace()

  const workspace = caseParam ? decodeURIComponent(caseParam) : currentWorkspace

  if (!workspace) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t('board.analysis.selectCase')}</p>
      </div>
    )
  }

  return (
    <div className="flex h-full gap-3 overflow-hidden p-2 md:p-4">
      <div className="min-w-0 grow">
        <WorkspaceQueryView />
      </div>
      <aside className="flex w-full shrink-0 flex-col gap-3 overflow-auto md:w-80 md:border-l md:border-border md:p-0">
        <TimelinePanel caseId={workspace} />
        <ProvenancePanel />
        <PromptPanel />
      </aside>
    </div>
  )
}

/** The case's event chain: extracted on demand, retryable on failure. */
function TimelinePanel({ caseId }: { caseId: string }) {
  const { t } = useTranslation()
  const [cases, setCases] = useState<CaseSummary[]>([])
  const [timeline, setTimeline] = useState<TimelineEntry[]>([])
  const [extracting, setExtracting] = useState(false)
  const [extractFailed, setExtractFailed] = useState(false)

  const extract = useCallback(async (): Promise<void> => {
    setExtracting(true)
    setExtractFailed(false)
    try {
      setTimeline((await extractCaseTimeline(caseId)).timeline)
    } catch (error) {
      console.error('Failed to extract the case timeline:', error)
      setExtractFailed(true)
    } finally {
      setExtracting(false)
    }
  }, [caseId])

  useEffect(() => {
    let cancelled = false
    void getCases()
      .then((response) => {
        if (!cancelled) setCases(response.cases)
      })
      .catch((error) => {
        console.error('Failed to load the case list:', error)
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <TimerIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <h2 className="text-sm font-medium">{t('board.analysis.timeline')}</h2>
        <select
          className="ml-auto rounded-lg border border-border bg-secondary px-2 py-1 text-xs"
          value={caseId}
          onChange={(event) => {
            // The rail edits the board's current case; every request carries
            // the workspace header, so the query view follows automatically.
            useWorkspaceStore.getState().setWorkspace(event.target.value)
          }}
          aria-label={t('board.analysis.caseLabel')}
        >
          {cases.length === 0 ? (
            <option value={caseId}>{caseId}</option>
          ) : (
            cases.map((entry) => (
              <option key={entry.case_id} value={entry.case_id}>
                {entry.title || entry.case_id}
              </option>
            ))
          )}
        </select>
      </div>
      <Button
        size="sm"
        variant="outline"
        onClick={() => void extract()}
        disabled={extracting}
      >
        {extracting ? (
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <SparklesIcon className="size-4" aria-hidden="true" />
        )}
        {extracting ? t('board.analysis.extracting') : t('board.analysis.extractTimeline')}
      </Button>
      {extractFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.analysis.timelineFailed')}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void extract()}
            disabled={extracting}
          >
            {t('board.ontology.retry')}
          </button>
        </p>
      ) : null}
      {timeline.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('board.analysis.timelineEmpty')}</p>
      ) : null}
      {timeline.length > 0 ? (
        <ol className="flex flex-col gap-1.5">
          {timeline.map((entry, index) => (
            <li key={`${entry.time}-${index}`} className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2">
              <span className="font-mono text-xs text-muted-foreground">{entry.time || '—'}</span>
              <span className="text-xs">{entry.event}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}

/** Evidence provenance: source bucket + chunk-type buckets into /query. */
function ProvenancePanel() {
  const { t } = useTranslation()
  const querySettings = useQuerySettingsStore.use.querySettings()
  const updateQuerySettings = useQuerySettingsStore.use.updateQuerySettings()

  const setSourceFilter = useCallback(
    (source: 'raw' | 'markdown' | 'okf' | undefined) => {
      updateQuerySettings({ source_filter: source })
    },
    [updateQuerySettings]
  )

  const toggleChunkType = useCallback(
    (chunkType: string) => {
      const selected = querySettings.chunk_type ?? []
      const next = selected.includes(chunkType)
        ? selected.filter((type) => type !== chunkType)
        : [...selected, chunkType]
      updateQuerySettings({ chunk_type: next })
    },
    [querySettings.chunk_type, updateQuerySettings]
  )

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <h2 className="text-sm font-medium">{t('board.analysis.provenance')}</h2>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('board.analysis.provenance')}>
        {SOURCE_FILTERS.map(({ id, labelKey }) => (
          <button
            key={labelKey}
            type="button"
            aria-pressed={querySettings.source_filter === id}
            onClick={() => setSourceFilter(id)}
            className={[
              'rounded-full border px-2 py-0.5 text-xs transition-colors',
              querySettings.source_filter === id
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'
            ].join(' ')}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('board.analysis.chunkTypes')}>
        {CHUNK_TYPES.map((chunkType) => {
          const selected = (querySettings.chunk_type ?? []).includes(chunkType)
          return (
            <button
              key={chunkType}
              type="button"
              aria-pressed={selected}
              onClick={() => toggleChunkType(chunkType)}
              className={[
                'rounded-full border px-2 py-0.5 font-mono text-xs capitalize transition-colors',
                selected
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground'
              ].join(' ')}
            >
              {chunkType}
            </button>
          )
        })}
      </div>
    </section>
  )
}

/** The case-analysis prompt template sent as /query's user_prompt. */
function PromptPanel() {
  const { t } = useTranslation()
  const querySettings = useQuerySettingsStore.use.querySettings()
  const updateQuerySettings = useQuerySettingsStore.use.updateQuerySettings()

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      updateQuerySettings({ user_prompt: event.target.value })
    },
    [updateQuerySettings]
  )

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <h2 className="text-sm font-medium">{t('board.analysis.prompt')}</h2>
      <textarea
        className="h-24 resize-none rounded-lg border border-border bg-secondary/40 p-2 font-mono text-xs leading-relaxed"
        placeholder={t('board.analysis.promptPlaceholder')}
        value={querySettings.user_prompt}
        onChange={handleChange}
        aria-label={t('board.analysis.prompt')}
      />
    </section>
  )
}
