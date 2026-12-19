import { type ChangeEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2Icon, SaveIcon } from 'lucide-react'
import { toast } from 'sonner'
import Button from '@/components/ui/Button'
import {
  getDocumentMarkdown,
  saveDocumentMarkdown,
  type DocStatusResponse
} from '@/api/lightrag'
import MarkdownVersionPanel from './MarkdownVersionPanel'
import { basename, markdownFilename } from './evidenceFiles'

/**
 * The 清洗 (data-cleaning) editor: click an .md file in the cleaning list and
 * edit the converted Markdown in place. Only this stage writes — the 源证 and
 * OKF lists never mount this dialog, so raw/OKF artifacts stay read-only.
 *
 * Read/save ride the PR #25 ext routes: GET /documents/{id}/markdown
 * (text/plain body), PUT /documents/{id}/markdown {markdown} — last-write-
 * wins, no CAS token; the version list is the audit trail and the dialog's
 * version panel shows it (GET /documents/{id}/versions). A 409 can still
 * arrive through the legacy content-endpoint fallback (older servers),
 * where it means the body changed elsewhere.
 */
export default function MarkdownEditorDialog({
  document,
  onClose,
  onSaved
}: {
  document: DocStatusResponse
  onClose: () => void
  onSaved?: () => void
}) {
  const { t } = useTranslation()
  const [content, setContent] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [versionsTick, setVersionsTick] = useState(0)

  const filename = markdownFilename(document.file_path)

  useEffect(() => {
    let cancelled = false
    void getDocumentMarkdown(document.id)
      .then((body) => {
        if (!cancelled) {
          setContent(body)
          setDraft(body)
          setLoadFailed(false)
        }
      })
      .catch((err) => {
        console.error('Failed to load markdown content:', err)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [document.id])

  const dirty = content !== null && draft !== content
  const requestClose = (): void => {
    if (saving) return
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  const handleSave = async (): Promise<void> => {
    if (!draft.trim()) {
      setError(t('board.source.saveFailed'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await saveDocumentMarkdown(document.id, draft)
      setContent(draft)
      setDraft(draft)
      // The write just appended a version entry; refresh the panel so the
      // audit trail shows the revision this save produced.
      setVersionsTick((tick) => tick + 1)
      toast.success(t('board.source.saved'))
      onSaved?.()
      onClose()
    } catch (err) {
      console.error('Failed to save markdown content:', err)
      const status = (err as Error & { status?: number }).status
      setError(status === 409 ? t('board.source.conflict') : t('board.source.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('board.source.mdEditorTitle')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') requestClose()
      }}
    >
      <div className="flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <span className="min-w-0 grow truncate text-sm font-medium" title={filename}>
            {filename}
          </span>
          <span className="hidden text-[10px] text-muted-foreground md:inline">
            {basename(document.file_path) || document.id}
          </span>
          {dirty ? (
            <span className="rounded-md bg-amber-500/15 px-2 py-1 text-[10px] text-amber-600">
              {t('board.source.unsaved')}
            </span>
          ) : null}
          <Button size="sm" variant="ghost" onClick={requestClose} disabled={saving}>
            {t('common.close')}
          </Button>
          <Button size="sm" onClick={() => void handleSave()} disabled={saving || !dirty || loadFailed}>
            <SaveIcon className="size-4" aria-hidden="true" />
            {t('board.source.save')}
          </Button>
        </div>

        <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
          {t('board.source.editingHint')}
        </p>

        {confirmDiscard ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs">
            <span className="grow">{t('board.source.unsaved')}</span>
            <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)}>
              {t('board.kanban.cancel')}
            </Button>
            <Button size="sm" variant="outline" onClick={onClose}>
              {t('board.source.discard')}
            </Button>
          </div>
        ) : null}

        {error ? (
          <p className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex min-h-0 grow">
          <div className="min-w-0 grow p-3">
            {loadFailed ? (
              <p className="text-sm text-destructive" role="alert">{t('board.source.loadFailed')}</p>
            ) : content === null ? (
              <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                {t('board.source.loading')}
              </div>
            ) : (
              <textarea
                className="h-full w-full resize-none rounded-lg border border-border bg-secondary/40 p-3 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={draft}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
                  setDraft(event.target.value)
                  setError('')
                }}
                aria-label={t('board.source.mdEditorTitle')}
                spellCheck={false}
              />
            )}
          </div>
          <MarkdownVersionPanel docId={document.id} reloadToken={versionsTick} />
        </div>
      </div>
    </div>
  )
}
