import { useTranslation } from 'react-i18next'
import Button from '@/components/ui/Button'
import { Trash2Icon } from 'lucide-react'
import { useAiRecordsStore } from '@/stores/aiRecords'

/**
 * The 资料 page's AI记录 tab: saved Q&A pairs, newest first, with the case
 * each pair was answered under. Each card is collapsible (the question is
 * the summary) and carries a 删除 action.
 */
export default function AiRecordsPanel() {
  const { t } = useTranslation()
  const records = useAiRecordsStore.use.records()

  if (records.length === 0) {
    return (
      <p className="rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
        {t('board.source.aiRecords.empty')}
      </p>
    )
  }

  return (
    <div role="list" aria-label={t('board.source.aiRecords.title')} className="flex flex-col gap-2">
      {records.map((record) => (
        <details
          key={record.id}
          role="listitem"
          className="group rounded-xl border border-border bg-card"
        >
          <summary className="flex cursor-pointer select-none items-center gap-2 px-3 py-2.5">
            <span className="min-w-0 grow truncate text-sm font-medium">{record.question}</span>
            <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
              {record.case || t('board.source.aiRecords.caseDefault')}
            </span>
          </summary>
          <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5">
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">
              {record.answer}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <time className="text-[10px] text-muted-foreground">
                {new Date(record.savedAt).toLocaleString()}
              </time>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-7"
                onClick={() => useAiRecordsStore.getState().removeRecord(record.id)}
                aria-label={t('board.source.aiRecords.delete', { question: record.question })}
              >
                <Trash2Icon className="size-3.5" aria-hidden="true" />
                {t('board.source.aiRecords.delete')}
              </Button>
            </div>
          </div>
        </details>
      ))}
    </div>
  )
}
