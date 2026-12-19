import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import FileUploader from '@/components/ui/FileUploader'
import {
  batchUploadDocuments,
  getDocumentStats,
  type DocumentStats as Stats
} from '@/api/lightrag'
import CaseDocumentList from '../CaseDocumentList'
import EvidenceDetailPanel from '../EvidenceDetailPanel'
import { type DocStatusResponse } from '@/api/lightrag'

/**
 * 证据 (law-case-workbench): the current case's evidence library — upload
 * (batch /documents/upload rides the workspace header), conversion stats
 * (/documents/stats), the paginated material feed (RAW / markdown / OKF
 * derived tabs in the detail panel), and the evidence provenance the analysis
 * page's query filters read.
 */
export default function SourcePage() {
  const { t } = useTranslation()
  const [uploading, setUploading] = useState(false)
  const [uploadNonce, setUploadNonce] = useState(0)
  const [stats, setStats] = useState<Stats | null>(null)
  const [selected, setSelected] = useState<DocStatusResponse | null>(null)

  const loadStats = useCallback(async (): Promise<void> => {
    try {
      setStats(await getDocumentStats())
    } catch (error) {
      console.error('Failed to load the conversion stats:', error)
    }
  }, [])

  const handleUpload = useCallback(
    async (files: File[]): Promise<void> => {
      setUploading(true)
      try {
        await batchUploadDocuments(files)
        toast.success(t('board.source.uploaded', { count: files.length }))
        // Reset the feed's cache key so the list (and the stats) refetch.
        setUploadNonce((value) => value + 1)
        void loadStats()
      } catch (error) {
        console.error('Failed to upload the evidence:', error)
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setUploading(false)
      }
    },
    [loadStats, t]
  )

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

      <div className="min-h-0 grow">
        <CaseDocumentList key={uploadNonce} onSelect={setSelected} />
      </div>

      {selected ? (
        <EvidenceDetailPanel document={selected} onClose={() => setSelected(null)} />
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
