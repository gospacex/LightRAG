import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DownloadIcon, MessageSquareIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import { type DocStatusResponse } from '@/api/lightrag'
import { useWorkspaceStore } from '@/stores/workspace'
import CaseDocumentList from '../CaseDocumentList'
import {
  downloadDocumentContent,
  fetchDocumentContent,
  isFetchableFormat,
  type DocumentContentFormat
} from '../documentContent'

/** The data tabs, in the prototype's order (raw / markdown / okf). */
const DATA_TABS: { id: DocumentContentFormat; labelKey: string }[] = [
  { id: 'raw', labelKey: 'board.analysis.tabs.raw' },
  { id: 'markdown', labelKey: 'board.analysis.tabs.markdown' },
  { id: 'okf', labelKey: 'board.analysis.tabs.okf' }
]

/**
 * 分析 (W4): one case's detail — the material cards on the left, the selected
 * material's data tabs (RAW / markdown / OKF) on the right, and the ask-the-
 * case chat below (placeholder until the W5 integration). The case identity is
 * the route argument when present (/analysis/:case) and the current case
 * otherwise; the kanban cards deep-link through the former.
 */
export default function AnalysisPage() {
  const { t } = useTranslation()
  const { case: caseParam } = useParams()
  const currentWorkspace = useWorkspaceStore.use.workspace()

  const workspace = caseParam ? decodeURIComponent(caseParam) : currentWorkspace

  const [selected, setSelected] = useState<DocStatusResponse | null>(null)
  const [tab, setTab] = useState<DocumentContentFormat>('raw')
  const [content, setContent] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)

  // Revoke the previous download's object URL whenever the panel changes.
  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl)
    }
  }, [downloadUrl])

  useEffect(() => {
    // No material selected: nothing to fetch, and the panel below renders the
    // select note instead of stale content.
    if (!selected) return
    // OKF has no backend endpoint: the tab renders its placeholder and never
    // fetches. Anything else reads the content contract.
    if (!isFetchableFormat(tab)) return
    let cancelled = false
    void fetchDocumentContent(selected.id, tab)
      .then((text) => {
        if (!cancelled) {
          setContent(text)
          setLoadFailed(false)
        }
      })
      .catch((error) => {
        console.error('Failed to load the material content:', error)
        if (!cancelled) {
          setContent(null)
          setLoadFailed(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [selected, tab])

  const handleDownload = async (): Promise<void> => {
    if (!selected) return
    const url = await downloadDocumentContent(
      selected.id,
      selected.file_path.split('/').pop() || selected.id
    )
    if (url) setDownloadUrl(url)
  }

  if (!workspace) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t('board.analysis.selectCase')}</p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex min-h-0 grow gap-3">
        <div className="min-w-0 grow">
          <CaseDocumentList onSelect={setSelected} />
        </div>

        <aside className="flex w-full shrink-0 flex-col rounded-xl border border-border bg-card p-3 md:w-96 md:border-l-0 md:p-4">
          {!selected ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t('board.analysis.selectMaterial')}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="min-w-0 grow truncate text-sm font-medium">
                  {selected.file_path.split('/').pop() || selected.id}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDownload()}
                  disabled={!content || tab === 'okf'}
                >
                  <DownloadIcon className="size-4" aria-hidden="true" />
                  {t('board.analysis.download')}
                </Button>
              </div>

              <div className="mt-2 flex gap-1 rounded-lg bg-secondary p-1" role="tablist">
                {DATA_TABS.map(({ id, labelKey }) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={[
                      'rounded-md px-2.5 py-1 text-xs transition-colors',
                      tab === id
                        ? 'bg-card text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    ].join(' ')}
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>

              {tab === 'okf' ? (
                <div className="mt-3 flex min-h-0 grow flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-secondary/40 p-6 text-center">
                  <p className="text-sm text-muted-foreground">{t('board.analysis.okfPending')}</p>
                </div>
              ) : loadFailed ? (
                <p className="mt-3 text-sm text-destructive" role="alert">
                  {t('board.analysis.loadFailed')}
                </p>
              ) : (
                <div className="mt-3 min-h-0 grow overflow-auto rounded-lg bg-secondary/40 p-3">
                  {content === null ? (
                    <div className="flex h-full items-center justify-center">
                      <div className="border-primary size-6 animate-spin rounded-full border-4 border-t-transparent" role="status" aria-label="Loading" />
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-card-foreground">
                      {content}
                    </pre>
                  )}
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      <div className="flex shrink-0 items-center gap-2 rounded-xl border border-dashed border-border bg-card px-4 py-6 text-sm text-muted-foreground">
        <MessageSquareIcon className="size-4 shrink-0" aria-hidden="true" />
        {t('board.analysis.chatPlaceholder')}
      </div>
    </div>
  )
}
