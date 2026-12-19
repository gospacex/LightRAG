import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2Icon } from 'lucide-react'
import { getDocumentVersions, type DocumentVersion } from '@/api/lightrag'

/** Human-readable size for a version entry (bytes below 1 KB stay bytes). */
const formatSize = (sizeBytes: number): string =>
  sizeBytes < 1024 ? `${sizeBytes} B` : `${(sizeBytes / 1024).toFixed(1)} KB`

/** The entry's write time in the browser locale; an empty or unparsable
 *  timestamp falls back to the raw string rather than "Invalid Date". */
const formatTimestamp = (timestamp: string): string => {
  if (!timestamp) return '—'
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleString()
}

/**
 * The editor's version panel: the document's markdown revision history
 * (GET /documents/{id}/versions, PR #25). Display-only — the API exposes
 * version metadata, not past bodies, so entries cannot be restored; the
 * panel exists as the audit trail of the cleaning writes. `reloadToken`
 * bumps (e.g. right after a save) re-fetch the list.
 *
 * A server without the route answers 404 and the panel degrades to a
 * muted note: the editor itself stays fully usable.
 */
export default function MarkdownVersionPanel({
  docId,
  reloadToken,
  className = ''
}: {
  docId: string
  reloadToken: number
  className?: string
}) {
  const { t } = useTranslation()
  const [versions, setVersions] = useState<DocumentVersion[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void getDocumentVersions(docId)
      .then((list) => {
        if (!cancelled) {
          setVersions(list)
          setFailed(false)
        }
      })
      .catch((err) => {
        console.error('Failed to load markdown versions:', err)
        if (!cancelled) {
          setVersions(null)
          setFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [docId, reloadToken])

  return (
    <aside className={`flex w-72 shrink-0 flex-col overflow-hidden border-l border-border ${className}`}>
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <span className="text-xs font-medium">{t('board.source.versionsTitle')}</span>
        {versions ? (
          <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {versions.length}
          </span>
        ) : null}
      </div>

      {failed ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('board.source.versionsLoadFailed')}</p>
      ) : versions === null ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          {t('board.source.loading')}
        </div>
      ) : versions.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('board.source.versionsEmpty')}</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {versions.map((entry, index) => {
            const isLatest = index === versions.length - 1
            return (
              <div
                key={entry.version}
                className={`rounded-md border px-2.5 py-2 ${
                  isLatest ? 'border-primary/40 bg-primary/5' : 'border-border'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span className={isLatest ? 'font-medium text-primary' : 'font-medium'}>
                    {t('board.source.versionLabel', { version: entry.version })}
                  </span>
                  <span title={formatTimestamp(entry.timestamp)}>
                    {formatTimestamp(entry.timestamp)}
                  </span>
                </div>
                <p
                  className="mt-1 line-clamp-2 text-xs text-foreground/80"
                  title={entry.content_summary}
                >
                  {entry.content_summary || '—'}
                </p>
                <span className="mt-1 block text-[10px] text-muted-foreground">
                  {formatSize(entry.size_bytes)}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </aside>
  )
}
