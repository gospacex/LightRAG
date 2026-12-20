import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  DownloadIcon,
  EyeIcon,
  FileTextIcon,
  PencilIcon,
  RefreshCwIcon,
  BoxesIcon,
  SparklesIcon,
  Loader2Icon,
  CheckCircle2Icon,
  XCircleIcon,
  CircleIcon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getDocumentsPaginated,
  type DocStatusResponse
} from '@/api/lightrag'
import { downloadDocumentContent } from './documentContent'
import { STATUS_TONE } from './evidenceStatusTone'
import { regenerateEvidence } from './regenerate'
import {
  basename,
  evidenceFilesForStage,
  isOkfGraphReady,
  markdownFilename,
  okfFilename,
  ragTagState,
  type EvidenceStage,
  type RagTagState
} from './evidenceFiles'

type GenState = 'idle' | 'working' | 'done' | 'failed'

/** One page of the current case's status feed. Module-level so the effect
 *  never closes over a component-scope async setState chain. */
const fetchCaseDocuments = async (
  page: number
): Promise<{ documents: DocStatusResponse[]; total: number }> => {
  const response = await getDocumentsPaginated({
    page,
    page_size: 50,
    sort_field: 'created_at',
    sort_direction: 'desc'
  })
  return { documents: response.documents, total: response.pagination.total_count }
}

interface EvidenceFileListProps {
  stage: EvidenceStage
  /** Bumped after an upload/save so the visible list refetches. */
  reloadNonce: number
  onPreview: (document: DocStatusResponse) => void
  /** Only the cleaning stage calls this: raw/OKF files have no edit path. */
  onEdit: (document: DocStatusResponse) => void
  onViewOkf: (document: DocStatusResponse) => void
}

/**
 * The evidence file list under one of the three stage tabs. The three tabs
 * share the same status feed and differ only in which artifacts they list and
 * which actions are legal: 源证 is read-only (preview/download), 清洗 opens
 * the Markdown editor, OKF opens the derived OKF summary.
 */
export default function EvidenceFileList({
  stage,
  reloadNonce,
  onPreview,
  onEdit,
  onViewOkf
}: EvidenceFileListProps) {
  const { t } = useTranslation()
  const [documents, setDocuments] = useState<DocStatusResponse[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loadedKey, setLoadedKey] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  // Per-document generation state for the two one-shot actions (OKF, RAG).
  // Keyed by doc id so the flags survive a list refresh within the same stage.
  const [okfState, setOkfState] = useState<Record<string, GenState>>({})
  const [ragState, setRagState] = useState<Record<string, GenState>>({})

  // Loading is derived from the feed key so the effect never calls setState
  // synchronously (react-hooks/set-state-in-effect).
  const feedKey = `${page}:${reloadNonce}`
  const loading = loadedKey !== feedKey

  useEffect(() => {
    let cancelled = false
    void fetchCaseDocuments(page)
      .then(({ documents: rows, total: count }) => {
        if (!cancelled) {
          setDocuments(rows)
          setTotal(count)
          setLoadFailed(false)
          setLoadedKey(feedKey)
        }
      })
      .catch((error) => {
        console.error('Failed to load the evidence files:', error)
        if (!cancelled) {
          setLoadFailed(true)
          setLoadedKey(feedKey)
        }
      })
    return () => {
      cancelled = true
    }
  }, [page, feedKey])

  const reload = (): void => {
    setRefreshing(true)
    void fetchCaseDocuments(page)
      .then(({ documents: rows, total: count }) => {
        setDocuments(rows)
        setTotal(count)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to reload the evidence files:', error)
        setLoadFailed(true)
      })
      .finally(() => setRefreshing(false))
  }

  const handleDownload = async (document: DocStatusResponse): Promise<void> => {
    await downloadDocumentContent(document.id, basename(document.file_path) || document.id)
  }

  /** One regeneration per case: the pipeline is a single shared resource. */
  const [generating, setGenerating] = useState(false)

  /**
   * One action for OKF and RAG: both are products of the same native
   * extraction, so "生成 OKF" and "生成 RAG" run the same regeneration.
   * The outcome label comes from the re-read status feed, never from the
   * trigger response — `/documents/reprocess_failed` answers "started" even
   * when it resets zero rows, which used to report success for a no-op.
   */
  const handleGenerate = async (document: DocStatusResponse, kind: 'okf' | 'rag') => {
    const set = kind === 'okf' ? setOkfState : setRagState
    set((prev) => ({ ...prev, [document.id]: 'working' }))
    setGenerating(true)
    try {
      const outcome = await regenerateEvidence(document, documents)
      set((prev) => ({ ...prev, [document.id]: outcome.ok ? 'done' : 'failed' }))
      if (outcome.ok) {
        toast.success(t(kind === 'okf' ? 'board.source.okfGenerated' : 'board.source.ragGenerated'))
      } else {
        toast.error(t(outcome.reason === 'busy' ? 'board.source.retry' : 'board.source.notReady'))
      }
      void reload()
    } catch (error) {
      set((prev) => ({ ...prev, [document.id]: 'failed' }))
      console.error('Failed to regenerate evidence:', error)
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setGenerating(false)
    }
  }

  const handleGenerateOkf = (document: DocStatusResponse): Promise<void> =>
    handleGenerate(document, 'okf')
  const handleGenerateRag = (document: DocStatusResponse): Promise<void> =>
    handleGenerate(document, 'rag')

  if (loadFailed) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-destructive/40 bg-card py-10">
        <p className="text-sm text-destructive">{t('board.documents.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={reload} disabled={refreshing}>
          {t('board.documents.retry')}
        </Button>
      </div>
    )
  }

  const rows = evidenceFilesForStage(documents, stage)
  const nameFor = (doc: DocStatusResponse): string =>
    stage === 'cleaning'
      ? markdownFilename(doc.file_path)
      : stage === 'okf'
        ? okfFilename(doc.file_path)
        : basename(doc.file_path) || doc.id

  return (
    <div className="flex min-h-0 grow flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">{t('board.source.listTitle')}</h2>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
          {rows.length}
          {total > documents.length ? ` / ${total}` : ''}
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={reload}
          disabled={refreshing || loading}
          aria-label={t('board.documents.refresh')}
        >
          <RefreshCwIcon
            className={['size-4', refreshing && 'animate-spin'].filter(Boolean).join(' ')}
            aria-hidden="true"
          />
          {t('board.documents.refresh')}
        </Button>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center py-10 text-sm text-muted-foreground">
          {t('board.source.loading')}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card py-10">
          <FileTextIcon className="size-6 text-muted-foreground/60" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{t(`board.source.empty.${stage}`)}</p>
        </div>
      ) : (
        <ul className="min-h-0 grow space-y-2 overflow-y-auto pr-1" aria-label={t('board.source.listTitle')}>
          {rows.map((document) => (
            <li
              key={document.id}
              className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5 transition-colors hover:border-primary/50"
            >
              <FileTextIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 grow">
                {stage === 'cleaning' ? (
                  <button
                    type="button"
                    onClick={() => onEdit(document)}
                    className="block max-w-full truncate text-left text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`${t('board.source.editMarkdown')}: ${nameFor(document)}`}
                    title={nameFor(document)}
                  >
                    {nameFor(document)}
                  </button>
                ) : (
                  <span className="block truncate text-sm font-medium" title={nameFor(document)}>
                    {nameFor(document)}
                  </span>
                )}
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                  <span
                    className={['rounded-full border px-1.5 py-0.5', STATUS_TONE[document.status]].join(' ')}
                  >
                    {t(`board.documents.status.${document.status}`)}
                  </span>
                  <span>{t('board.source.columnUpdated')}: {document.updated_at ? document.updated_at.slice(0, 10) : '—'}</span>
                  <span>{t('board.source.columnSize')}: {document.content_length} chars</span>
                  {stage !== 'raw' ? (
                    <span>{t('board.source.chunks', { count: document.chunks_count ?? 0 })}</span>
                  ) : null}
                  <RagTag
                    state={ragTagState(document, ragState[document.id] ?? 'idle')}
                    onGenerate={() => void handleGenerateRag(document)}
                    disabled={generating}
                  />
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {stage === 'raw' ? (
                  <>
                    <span className="rounded-md bg-secondary px-2 py-1 text-[10px] text-muted-foreground">
                      {t('board.source.readOnly')}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-xs"
                      onClick={() => onPreview(document)}
                      aria-label={`${t('board.documents.preview')}: ${nameFor(document)}`}
                    >
                      <EyeIcon className="size-3.5" aria-hidden="true" />
                      {t('board.documents.preview')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-xs"
                      onClick={() => void handleDownload(document)}
                      aria-label={`${t('board.documents.download')}: ${nameFor(document)}`}
                    >
                      <DownloadIcon className="size-3.5" aria-hidden="true" />
                      {t('board.documents.download')}
                    </Button>
                  </>
                ) : null}
                {stage === 'cleaning' ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-2 text-xs"
                      onClick={() => onEdit(document)}
                      aria-label={`${t('board.source.editMarkdown')}: ${nameFor(document)}`}
                    >
                      <PencilIcon className="size-3.5" aria-hidden="true" />
                      {t('board.source.editMarkdown')}
                    </Button>
                    <RagAction
                      state={ragState[document.id] ?? 'idle'}
                      label={t('board.source.generateRag')}
                      onClick={() => void handleGenerateRag(document)}
                      disabled={generating}
                    />
                  </>
                ) : null}
                {stage === 'okf' ? (
                  isOkfGraphReady(document) ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-2 text-xs"
                      onClick={() => onViewOkf(document)}
                      aria-label={`${t('board.source.viewOkf')}: ${nameFor(document)}`}
                    >
                      <BoxesIcon className="size-3.5" aria-hidden="true" />
                      {t('board.source.viewOkf')}
                    </Button>
                  ) : (
                    <GenButton
                      state={okfState[document.id] ?? 'idle'}
                      idleLabel={t('board.source.generateOkf')}
                      onClick={() => void handleGenerateOkf(document)}
                      disabled={generating}
                    />
                  )
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={page <= 1 || refreshing}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
          >
            {t('board.documents.prevPage')}
          </Button>
          <span className="text-xs text-muted-foreground">
            {t('board.documents.page', { page, total })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={documents.length < 50 || refreshing}
            onClick={() => setPage((value) => value + 1)}
          >
            {t('board.documents.nextPage')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Per-file RAG state tag. Static status text + icon (never color alone),
 *  shown on every evidence stage list, nowrap so a compact label never wraps. */
const RAG_TAG_TONE: Record<RagTagState, string> = {
  ready: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30 dark:text-emerald-400',
  working: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  failed: 'bg-destructive/15 text-destructive border-destructive/40',
  pending: 'bg-secondary text-muted-foreground border-border'
}

function RagTag({
  state,
  onGenerate,
  disabled = false
}: {
  state: RagTagState
  onGenerate?: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const label = t(`board.source.ragTag.${state}`)
  const classes = [
    'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5',
    RAG_TAG_TONE[state]
  ]
  const icon =
    state === 'ready' ? (
      <CheckCircle2Icon className="size-2.5" aria-hidden="true" />
    ) : state === 'working' ? (
      <Loader2Icon className="size-2.5 animate-spin" aria-hidden="true" />
    ) : state === 'failed' ? (
      <XCircleIcon className="size-2.5" aria-hidden="true" />
    ) : (
      <CircleIcon className="size-2.5" aria-hidden="true" />
    )

  // Ready is a static status badge. Not-ready tags are the "generate RAG"
  // entry point: one click drives the native /documents/scan ingestion and
  // the tag flips to working/done/failed with the native status response.
  if (state === 'ready' || !onGenerate) {
    return (
      <span className={classes.join(' ')} aria-label={label} title={label}>
        {icon}
        {label}
      </span>
    )
  }
  const actionLabel = t('board.source.generateRag')
  return (
    <button
      type="button"
      className={[...classes, 'transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'].join(' ')}
      onClick={onGenerate}
      disabled={state === 'working' || disabled}
      aria-label={`${label} · ${actionLabel}`}
      title={`${label} · ${actionLabel}`}
    >
      {icon}
      {label}
    </button>
  )
}

/** One-shot OKF generation button with inline working/done/failed feedback. */
function GenButton({
  state,
  idleLabel,
  onClick,
  disabled = false
}: {
  state: GenState
  idleLabel: string
  onClick: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  if (state === 'done') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
        <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
        {t('board.source.okfGenerated')}
      </span>
    )
  }
  if (state === 'failed') {
    return (
      <Button size="sm" variant="outline" className="h-8 px-2 text-xs" onClick={onClick}>
        <XCircleIcon className="size-3.5 text-destructive" aria-hidden="true" />
        {t('board.source.retry')}
      </Button>
    )
  }
  return (
    <Button
      size="sm"
      variant="default"
      className="h-8 px-2 text-xs"
      onClick={onClick}
      disabled={state === 'working' || disabled}
    >
      {state === 'working' ? (
        <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <SparklesIcon className="size-3.5" aria-hidden="true" />
      )}
      {state === 'working' ? t('board.source.generating') : idleLabel}
    </Button>
  )
}

/** RAG generation on the cleaning tab: only marks success / failure. */
function RagAction({
  state,
  label,
  onClick,
  disabled = false
}: {
  state: GenState
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  if (state === 'done') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
        <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
        {t('board.source.ragGenerated')}
      </span>
    )
  }
  if (state === 'failed') {
    return (
      <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={onClick}>
        <XCircleIcon className="size-3.5 text-destructive" aria-hidden="true" />
        {t('board.source.ragFailed')}
      </Button>
    )
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-8 px-2 text-xs"
      onClick={onClick}
      disabled={state === 'working' || disabled}
      title={label}
    >
      {state === 'working' ? (
        <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <SparklesIcon className="size-3.5" aria-hidden="true" />
      )}
      {state === 'working' ? t('board.source.generating') : label}
    </Button>
  )
}
