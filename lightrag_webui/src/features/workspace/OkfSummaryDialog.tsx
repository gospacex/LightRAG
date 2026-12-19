import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2Icon } from 'lucide-react'
import Button from '@/components/ui/Button'
import { getOkfSummary, type DocStatusResponse, type OkfSummary } from '@/api/lightrag'
import { okfFilename } from './evidenceFiles'

/** Read-only OKF artifact view: the derived counts/confidence for one
 *  document. The OKF list never offers an edit action. */
export default function OkfSummaryDialog({
  document,
  onClose
}: {
  document: DocStatusResponse
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [summary, setSummary] = useState<OkfSummary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void getOkfSummary(document.id)
      .then((data) => {
        if (!cancelled) {
          setSummary(data)
          setFailed(false)
        }
      })
      .catch((error) => {
        console.error('Failed to load the OKF summary:', error)
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [document.id])

  const rows: [string, string | number][] = summary
    ? [
      [t('board.source.okfReady'), summary.okf_ready ? t('board.source.yes') : t('board.source.no')],
      [t('board.source.entities', { count: summary.entity_count }), summary.entity_count],
      [t('board.source.relations', { count: summary.relation_count }), summary.relation_count],
      [t('board.source.chunks', { count: summary.knowledge_chunk_count }), summary.knowledge_chunk_count],
      [t('board.source.confidence'), summary.confidence]
    ]
    : []

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('board.source.okfSummaryTitle')}
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <span className="min-w-0 grow truncate text-sm font-medium">
            {okfFilename(document.file_path)}
          </span>
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
        <div className="p-4">
          {failed ? (
            <p className="text-sm text-destructive" role="alert">{t('board.source.okfFailed')}</p>
          ) : summary === null ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              {t('board.source.okfLoading')}
            </div>
          ) : (
            <dl className="flex flex-col gap-2">
              {rows.map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-3 border-b border-border/60 pb-1.5">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-mono text-xs">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  )
}
