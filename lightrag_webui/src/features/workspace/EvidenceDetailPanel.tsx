import { type ChangeEvent, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DownloadIcon, Loader2Icon } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getDocumentStats,
  getOkfSummary,
  type DocStatusResponse,
  type OkfSummary
} from '@/api/lightrag'
import {
  downloadDocumentContent,
  fetchDocumentContent,
  type DocumentContentFormat
} from './documentContent'

/** The detail tabs, in the prototype's order (raw / markdown / okf / cleaning). */
const DETAIL_TABS: { id: DocumentContentFormat | 'cleaning'; labelKey: string }[] = [
  { id: 'raw', labelKey: 'board.source.tabs.raw' },
  { id: 'markdown', labelKey: 'board.source.tabs.markdown' },
  { id: 'okf', labelKey: 'board.source.tabs.okf' },
  { id: 'cleaning', labelKey: 'board.source.tabs.cleaning' }
]

/**
 * The evidence detail panel (law-case-workbench): one document's tabs — RAW /
 * markdown (the GET endpoint, editable in place — saving waits for the
 * backend's PUT endpoint, python-3, so the save button is intentionally
 * absent) / OKF derived view (/documents/{id}/okf_summary: counts +
 * confidence) / AI cleaning derived view (/documents/stats aggregate beside
 * this document's conversion state).
 */
export default function EvidenceDetailPanel({
  document,
  onClose
}: {
  document: DocStatusResponse
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<DocumentContentFormat | 'cleaning'>('markdown')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={document.file_path.split('/').pop() || document.id}
    >
      <div className="flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <span className="min-w-0 grow truncate text-sm font-medium">
            {document.file_path.split('/').pop() || document.id}
          </span>
          <Button size="sm" variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void downloadDocumentContent(
              document.id,
              document.file_path.split('/').pop() || document.id
            )}
          >
            <DownloadIcon className="size-4" aria-hidden="true" />
            {t('board.documents.download')}
          </Button>
        </div>

        <div className="flex gap-1 border-b border-border px-3 py-2" role="tablist">
          {DETAIL_TABS.map(({ id, labelKey }) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id)
                setEditing(false)
              }}
              className={[
                'rounded-md px-2.5 py-1 text-xs transition-colors',
                tab === id ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
              ].join(' ')}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        <div className="min-h-0 grow overflow-auto p-4">
          {tab === 'raw' || tab === 'markdown' ? (
            <MarkdownTab
              documentId={document.id}
              format={tab}
              editing={editing}
              draft={draft}
              onEditingChange={setEditing}
              onDraftChange={(value) => setDraft(value)}
            />
          ) : null}
          {tab === 'okf' ? <OkfTab documentId={document.id} /> : null}
          {tab === 'cleaning' ? <CleaningTab document={document} /> : null}
        </div>
      </div>
    </div>
  )
}

/** RAW / markdown content: fetched read-only (markdown is editable in place). */
function MarkdownTab({
  documentId,
  format,
  editing,
  draft,
  onEditingChange,
  onDraftChange
}: {
  documentId: string
  format: DocumentContentFormat
  editing: boolean
  draft: string
  onEditingChange: (editing: boolean) => void
  onDraftChange: (value: string) => void
}) {
  const { t } = useTranslation()
  const [content, setContent] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchDocumentContent(documentId, format)
      .then((text) => {
        if (!cancelled) {
          setContent(text)
          onDraftChange(text)
          setLoadFailed(false)
        }
      })
      .catch((error) => {
        console.error('Failed to load the markdown content:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [documentId, format, onDraftChange])

  if (loadFailed) {
    return <p className="text-sm text-destructive" role="alert">{t('board.source.loadFailed')}</p>
  }

  return (
    <div className="flex h-full flex-col gap-2">
      {format === 'markdown' ? (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={editing ? 'secondary' : 'outline'}
            onClick={() => onEditingChange(!editing)}
          >
            {editing ? t('board.source.done') : t('board.source.edit')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('board.source.editHint')}</p>
        </div>
      ) : null}
      {editing && format === 'markdown' ? (
        <textarea
          className="h-full min-h-[50vh] w-full resize-none rounded-lg border border-border bg-secondary/40 p-3 font-mono text-xs leading-relaxed"
          value={draft}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onDraftChange(event.target.value)}
          aria-label={t('board.source.tabs.markdown')}
        />
      ) : (
        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
          {content ?? (
            <span className="flex items-center gap-2">
              <Loader2Icon className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
              {t('board.source.loading')}
            </span>
          )}
        </pre>
      )}
    </div>
  )
}

/** OKF derived view: counts + confidence from /documents/{id}/okf_summary. */
function OkfTab({ documentId }: { documentId: string }) {
  const { t } = useTranslation()
  const [summary, setSummary] = useState<OkfSummary | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setSummary(await getOkfSummary(documentId))
    } catch (error) {
      console.error('Failed to load the OKF summary:', error)
      setLoadFailed(true)
    }
  }, [documentId])

  useEffect(() => {
    let cancelled = false
    void getOkfSummary(documentId)
      .then((summary) => {
        if (!cancelled) setSummary(summary)
      })
      .catch((error) => {
        console.error('Failed to load the OKF summary:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [documentId])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center">
        <p className="text-sm text-destructive" role="alert">{t('board.source.okfFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('board.ontology.retry')}
        </Button>
      </div>
    )
  }

  if (!summary) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2Icon className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const rows: [string, string | number][] = [
    [t('board.source.okfReady'), summary.okf_ready ? t('board.source.yes') : t('board.source.no')],
    [t('board.source.entities', { count: summary.entity_count }), summary.entity_count],
    [t('board.source.relations', { count: summary.relation_count }), summary.relation_count],
    [t('board.source.chunks', { count: summary.knowledge_chunk_count }), summary.knowledge_chunk_count],
    [t('board.source.confidence'), summary.confidence]
  ]

  return (
    <dl className="mx-auto flex max-w-md flex-col gap-1.5">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] sm:gap-2 sm:py-0.5"
        >
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-mono text-xs">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** AI-cleaning derived view: the case's conversion stats beside this document. */
function CleaningTab({ document }: { document: DocStatusResponse }) {
  const { t } = useTranslation()
  const [stats, setStats] = useState<Awaited<ReturnType<typeof getDocumentStats>> | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setStats(await getDocumentStats())
    } catch (error) {
      console.error('Failed to load the conversion stats:', error)
      setLoadFailed(true)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void getDocumentStats()
      .then((stats) => {
        if (!cancelled) setStats(stats)
      })
      .catch((error) => {
        console.error('Failed to load the conversion stats:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center">
        <p className="text-sm text-destructive" role="alert">{t('board.source.cleaningFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('board.ontology.retry')}
        </Button>
      </div>
    )
  }

  if (!stats) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2Icon className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const convertedRatio = stats.total > 0 ? Math.round((stats.markdown_converted / stats.total) * 100) : 0

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2">
        <StatCard label={t('board.source.statTotal')} value={stats.total} />
        <StatCard label={t('board.source.statMarkdown')} value={`${convertedRatio}%`} />
        <StatCard label={t('board.source.statOkf')} value={stats.okf_ready} />
      </div>
      <p className="text-xs text-muted-foreground">
        {t('board.source.cleaningDescription', {
          total: stats.total,
          converted: stats.markdown_converted
        })}
      </p>
      <p className="text-xs text-muted-foreground">
        {t('board.source.currentDocument', {
          status: document.status,
          chunks: document.chunks_count ?? 0
        })}
      </p>
    </div>
  )
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-secondary/40 p-3">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="font-mono text-lg">{value}</span>
    </div>
  )
}
