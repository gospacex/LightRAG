import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import Button from '@/components/ui/Button'
import FileUploader from '@/components/ui/FileUploader'
import {
  batchUploadDocuments,
  getDocumentStats,
  type DocStatusResponse,
  type DocumentStats as Stats
} from '@/api/lightrag'
import EvidenceFileList from '../EvidenceFileList'
import MarkdownEditorDialog from '../MarkdownEditorDialog'
import OkfSummaryDialog from '../OkfSummaryDialog'
import AiRecordsPanel from '../AiRecordsPanel'
import { fetchDocumentContent } from '../documentContent'
import { EVIDENCE_STAGES, type EvidenceStage } from '../evidenceFiles'

const STAGE_LABEL_KEY: Record<EvidenceStage, string> = {
  raw: 'board.source.stages.raw',
  cleaning: 'board.source.stages.cleaning',
  okf: 'board.source.stages.okf'
}

const TABS: { key: Tab; labelKey: string }[] = [
  ...EVIDENCE_STAGES.map((value) => ({ key: value, labelKey: STAGE_LABEL_KEY[value] })),
  { key: 'ai', labelKey: 'board.source.aiRecordsTab' }
]

type Tab = EvidenceStage | 'ai'

/**
 * 资料 (law-case-workbench): the current case's evidence pipeline in three
 * stages — 源证 (original evidence, read-only), 清洗MD (converted Markdown,
 * editable for data cleaning), OKF (artifacts converted from Markdown,
 * read-only) — plus the AI记录 tab listing saved Q&A pairs from the 分析
 * page. Each tab is that stage's file list; all requests ride the workspace
 * header, so switching the case in the top bar remounts the page under the
 * new case. Case creation lives only on the board.
 */
export default function SourcePage() {
  const { t } = useTranslation()
  const [stage, setStage] = useState<Tab>('raw')
  const [uploading, setUploading] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [stats, setStats] = useState<Stats | null>(null)
  const [editing, setEditing] = useState<DocStatusResponse | null>(null)
  const [okfView, setOkfView] = useState<DocStatusResponse | null>(null)
  const [preview, setPreview] = useState<{ name: string; content: string } | null>(null)
  const tablistRef = useRef<HTMLDivElement>(null)

  // The stat cards describe the current case, so they must be loaded on mount.
  // setState happens in the promise callback, never in the effect body.
  useEffect(() => {
    void getDocumentStats()
      .then((data) => setStats(data))
      .catch((error) => console.error('Failed to load the conversion stats:', error))
  }, [])

  // Stats are the only aggregate on the page; refresh them with the list.
  const refresh = useCallback((): void => {
    setReloadNonce((value) => value + 1)
    void getDocumentStats()
      .then((data) => setStats(data))
      .catch((error) => console.error('Failed to load the conversion stats:', error))
  }, [])

  const handleUpload = useCallback(
    async (files: File[]): Promise<void> => {
      setUploading(true)
      try {
        await batchUploadDocuments(files)
        toast.success(t('board.source.uploaded', { count: files.length }))
        refresh()
      } catch (error) {
        console.error('Failed to upload the evidence:', error)
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setUploading(false)
      }
    },
    [refresh, t]
  )

  const handlePreview = useCallback(async (document: DocStatusResponse): Promise<void> => {
    try {
      const content = await fetchDocumentContent(document.id, 'raw')
      const name = document.file_path.split('/').pop() || document.id
      setPreview({ name, content })
    } catch (error) {
      console.error('Failed to load the evidence preview:', error)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [])

  // Arrow-key navigation across the tabs, keeping tab order aligned with
  // visual order (keyboard users never need a pointer to switch stages).
  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const buttons = Array.from(
      tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []
    )
    if (buttons.length === 0) return
    event.preventDefault()
    const current = buttons.findIndex((button) => button.getAttribute('aria-selected') === 'true')
    let next: number
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length
    else next = (current + 1) % buttons.length
    setStage(TABS[next].key)
    buttons[next].focus()
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <StatCard label={t('board.source.statTotal')} value={stats?.total ?? '—'} />
        <StatCard label={t('board.source.statMarkdown')} value={stats?.markdown_converted ?? '—'} />
        <StatCard label={t('board.source.statOkf')} value={stats?.okf_ready ?? '—'} />
        <StatCard
          label={t('board.source.statStorage')}
          value={
            stats?.storage_usage
              ? `${stats.storage_usage.documents}`
              : t('board.source.statStorageUnit')
          }
        />
      </div>

      <div
        ref={tablistRef}
        role="tablist"
        aria-label={t('board.title.source')}
        onKeyDown={handleTabKeyDown}
        className="flex shrink-0 gap-1 border-b border-border"
      >
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`stage-tab-${item.key}`}
            aria-selected={stage === item.key}
            aria-controls={`stage-panel-${item.key}`}
            tabIndex={stage === item.key ? 0 : -1}
            onClick={() => setStage(item.key)}
            className={[
              'border-b-2 px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              stage === item.key
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            ].join(' ')}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>

      <div
        id={`stage-panel-${stage}`}
        role="tabpanel"
        aria-labelledby={`stage-tab-${stage}`}
        className="flex min-h-0 grow flex-col gap-3"
      >
        {stage === 'ai' ? (
          <AiRecordsPanel />
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{t(`board.source.stageHint.${stage}`)}</p>

            {/* Upload is a 源证 action: the cleaning and OKF stages are derived
                artifacts, never new original evidence files. */}
            {stage === 'raw' ? (
              <FileUploader
                onUpload={handleUpload}
                disabled={uploading}
                maxFileCount={Infinity}
                multiple
                description={t('board.source.uploadDescription')}
                className="rounded-xl border border-border bg-card"
              >
                <span className="sr-only">
                  {uploading ? t('board.source.uploading') : t('board.source.upload')}
                </span>
              </FileUploader>
            ) : null}

            <EvidenceFileList
              key={stage}
              stage={stage}
              reloadNonce={reloadNonce}
              onPreview={(document) => void handlePreview(document)}
              onEdit={setEditing}
              onViewOkf={setOkfView}
            />
          </>
        )}
      </div>

      {preview ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={preview.name}
        >
          <div className="flex h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
              <span className="min-w-0 grow truncate text-sm font-medium">{preview.name}</span>
              <span className="rounded-md bg-secondary px-2 py-1 text-[10px] text-muted-foreground">
                {t('board.source.readOnly')}
              </span>
              <Button size="sm" variant="outline" onClick={() => setPreview(null)}>
                {t('common.close')}
              </Button>
            </div>
            <pre className="min-h-0 grow overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed">
              {preview.content}
            </pre>
          </div>
        </div>
      ) : null}

      {editing ? (
        <MarkdownEditorDialog
          document={editing}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      ) : null}

      {okfView ? (
        <OkfSummaryDialog document={okfView} onClose={() => setOkfView(null)} />
      ) : null}
    </div>
  )
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-3">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="font-mono text-lg">{value}</span>
    </div>
  )
}
