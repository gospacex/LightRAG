import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SparklesIcon, WandSparklesIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import { cleanDocumentMarkdown, generateDocumentOkf } from '@/api/lightrag'
import CaseDocumentList from '../CaseDocumentList'

/**
 * 资料 (W4): the current case's material list — one card per document with its
 * processing status and the preview / download / delete card actions (F6).
 * The AI operations bar (clean Markdown / generate OKF) targets one document
 * by id; both tasks are async and leave no half-product on failure.
 */
export default function SourcePage() {
  const { t } = useTranslation()
  const [docId, setDocId] = useState('')
  const [busy, setBusy] = useState<'clean' | 'okf' | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const run = async (kind: 'clean' | 'okf') => {
    if (!docId.trim() || busy) return
    setBusy(kind)
    setMessage(null)
    try {
      if (kind === 'clean') {
        const res = await cleanDocumentMarkdown(docId.trim())
        setMessage(
          t('board.source.cleanResult', {
            fixes: res.fixes ?? 0,
            dataPoints: res.data_points ?? 0
          })
        )
      } else {
        await generateDocumentOkf(docId.trim())
        setMessage(t('board.source.okfStarted'))
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <Input
          value={docId}
          onChange={(e) => setDocId(e.target.value)}
          placeholder={t('board.source.docIdPlaceholder')}
          className="max-w-xs"
          autoComplete="off"
        />
        <Button size="sm" onClick={() => void run('clean')} disabled={busy !== null}>
          <SparklesIcon className="size-4" aria-hidden="true" />
          {t('board.source.aiClean')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void run('okf')} disabled={busy !== null}>
          <WandSparklesIcon className="size-4" aria-hidden="true" />
          {t('board.source.aiGenerateOkf')}
        </Button>
        {message && <span className="text-xs text-muted-foreground">{message}</span>}
      </div>
      <div className="min-h-0 grow">
        <CaseDocumentList />
      </div>
    </div>
  )
}
