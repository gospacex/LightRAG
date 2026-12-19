import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DownloadIcon, EyeIcon, FileTextIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  deleteDocuments,
  getDocumentsPaginated,
  type DocStatus,
  type DocStatusResponse
} from '@/api/lightrag'
import { downloadDocumentContent, fetchDocumentContent } from './documentContent'

/** Status pill tone per doc status (mirrors the kanban lane vocabulary). */
const STATUS_TONE: Record<DocStatus, string> = {
  pending: 'bg-lane-pending/15 text-lane-pending border-lane-pending/40',
  parsing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  analyzing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  processing: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  preprocessed: 'bg-lane-investigating/15 text-lane-investigating border-lane-investigating/40',
  processed: 'bg-lane-trial/15 text-lane-trial border-lane-trial/40',
  deleting: 'bg-lane-closed/15 text-lane-closed border-lane-closed/40',
  failed: 'bg-destructive/15 text-destructive border-destructive/40'
}

/**
 * Fetch one page of the case's materials. Module level so the effect below
 * never reaches a setState through a component-scope async function (the
 * react-hooks set-state-in-effect rule does not track module-scope promise
 * chains). The workspace header rides the store's axios interceptor, so the
 * request scopes to the current case with nothing extra.
 */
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

interface CaseDocumentListProps {
  /** Notified with the clicked material; absent, cards are static. */
  onSelect?: (document: DocStatusResponse) => void
}

/**
 * The current case's material list — one card per document with its
 * processing status and extended fields (chunks, length, created date, error),
 * plus the card actions (F6): preview (the content endpoint, RAW), download
 * (the stored file), delete (per-case delete). Shared by the source page
 * (material management); the analysis page reads the same paginated feed.
 */
export default function CaseDocumentList({ onSelect }: CaseDocumentListProps) {
  const { t } = useTranslation()
  const [documents, setDocuments] = useState<DocStatusResponse[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ id: string; name: string; content: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    void fetchCaseDocuments(page)
      .then(({ documents: rows, total: count }) => {
        if (!cancelled) {
          setDocuments(rows)
          setTotal(count)
          setLoadFailed(false)
        }
      })
      .catch((error) => {
        console.error('Failed to load the case materials:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [page])

  const reload = (): void => {
    setRefreshing(true)
    void fetchCaseDocuments(page)
      .then(({ documents: rows, total: count }) => {
        setDocuments(rows)
        setTotal(count)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to reload the case materials:', error)
        setLoadFailed(true)
      })
      .finally(() => setRefreshing(false))
  }

  const handleDownload = async (document: DocStatusResponse): Promise<void> => {
    const filename = document.file_path.split('/').pop() || document.id
    await downloadDocumentContent(document.id, filename)
  }

  const handlePreview = async (document: DocStatusResponse): Promise<void> => {
    try {
      const content = await fetchDocumentContent(document.id, 'raw')
      setPreview({ id: document.id, name: document.file_path.split('/').pop() || document.id, content })
    } catch (error) {
      console.error('Failed to load the material preview:', error)
    }
  }

  const handleDelete = (document: DocStatusResponse): void => {
    if (!window.confirm(t('board.documents.deleteConfirm'))) return
    setDeletingId(document.id)
    void deleteDocuments([document.id])
      .then(() => {
        // The removed card would otherwise linger until the next reload.
        setDocuments((rows) => rows.filter((row) => row.id !== document.id))
        if (preview?.id === document.id) setPreview(null)
      })
      .catch((error) => {
        console.error('Failed to delete the material:', error)
        window.alert(error instanceof Error ? error.message : String(error))
      })
      .finally(() => setDeletingId(null))
  }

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

  if (documents.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card py-10">
        <FileTextIcon className="size-6 text-muted-foreground/60" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">{t('board.documents.empty')}</p>
      </div>
    )
  }

  return (
    <>
      <div className="grid min-h-0 grow grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
        {documents.map((document) => (
          <div
            key={document.id}
            className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3 transition-colors hover:border-primary/60 hover:bg-secondary/40"
          >
            <button
              type="button"
              onClick={() => onSelect?.(document)}
              className="flex flex-col gap-1.5 text-left"
            >
              <div className="flex items-center gap-2">
                <FileTextIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 grow truncate text-sm font-medium">
                  {document.file_path.split('/').pop() || document.id}
                </span>
                <span
                  className={['shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]', STATUS_TONE[document.status]].join(' ')}
                >
                  {t(`board.documents.status.${document.status}`)}
                </span>
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {document.content_summary || t('board.documents.noSummary')}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                <span>{t('board.documents.chunks', { count: document.chunks_count ?? 0 })}</span>
                <span>{document.content_length} chars</span>
                <span>{document.created_at ? document.created_at.slice(0, 10) : '—'}</span>
              </div>
              {document.error_msg ? (
                <p className="line-clamp-1 text-[10px] text-destructive" title={document.error_msg}>
                  {document.error_msg}
                </p>
              ) : null}
            </button>
            <div className="mt-1 flex items-center gap-1 border-t border-border/60 pt-1.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => void handlePreview(document)}
                aria-label={t('board.documents.preview')}
              >
                <EyeIcon className="size-3.5" aria-hidden="true" />
                {t('board.documents.preview')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => void handleDownload(document)}
                aria-label={t('board.documents.download')}
              >
                <DownloadIcon className="size-3.5" aria-hidden="true" />
                {t('board.documents.download')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                onClick={() => handleDelete(document)}
                disabled={deletingId === document.id}
                aria-label={t('board.documents.delete')}
              >
                <Trash2Icon className="size-3.5" aria-hidden="true" />
                {t('board.documents.delete')}
              </Button>
            </div>
          </div>
        ))}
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
          <Button size="sm" variant="ghost" onClick={reload} disabled={refreshing}>
            <RefreshCwIcon
              className={['size-4', refreshing && 'animate-spin'].filter(Boolean).join(' ')}
              aria-hidden="true"
            />
            {t('board.documents.refresh')}
          </Button>
        </div>
      </div>

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={preview.name}
        >
          <div className="flex h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
              <span className="min-w-0 grow truncate text-sm font-medium">{preview.name}</span>
              <Button size="sm" variant="outline" onClick={() => setPreview(null)}>
                {t('common.close')}
              </Button>
            </div>
            <pre className="min-h-0 grow overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed">
              {preview.content}
            </pre>
          </div>
        </div>
      )}
    </>
  )
}
