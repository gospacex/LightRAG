import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DownloadIcon, MessageSquareIcon, SendIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  type DocStatusResponse,
  getCaseEntities,
  getCaseEvidenceProgress,
  queryText
} from '@/api/lightrag'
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

/** Preset prompts for the analysis chat quick buttons (backend template keys). */
const PROMPT_KEYS = ['质证提纲', '资金流向', '类似判例'] as const
const PROMPT_LABELS: Record<string, string> = {
  质证提纲: 'board.analysis.prompts.crossExam',
  资金流向: 'board.analysis.prompts.fundFlow',
  类似判例: 'board.analysis.prompts.similarCases'
}
const PROMPT_TEXTS: Record<string, string> = {
  质证提纲: '基于本案全部源料、图谱与本体，生成一份质证提纲，列出关键争点、证据来源与薄弱点。',
  资金流向: '基于本案知识图谱，梳理涉案资金的流向路径、关联账户与关键节点，并标注来源。',
  类似判例: '检索知识库中与本案案情类似的判例或先例，说明相似性并标注来源。'
}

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

  // Analysis-page conversation + case side panel data.
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [entities, setEntities] = useState<{ name: string }[]>([])
  const [progress, setProgress] = useState<{
    uploaded_count: number
    ai_analysis_ratio: number
    graph_entity_count: number
  } | null>(null)

  useEffect(() => {
    if (!workspace) return
    let cancelled = false
    void getCaseEntities(workspace)
      .then((r) => { if (!cancelled) setEntities(r.entities ?? []) })
      .catch(() => { if (!cancelled) setEntities([]) })
    void getCaseEvidenceProgress(workspace)
      .then((r) => { if (!cancelled) setProgress(r) })
      .catch(() => { if (!cancelled) setProgress(null) })
    return () => { cancelled = true }
  }, [workspace])

  const ask = async (text: string) => {
    if (!text.trim() || asking) return
    setAsking(true)
    setAnswer(null)
    try {
      const res = await queryText({ query: text.trim(), mode: 'mix' })
      setAnswer(typeof res.response === 'string' ? res.response : JSON.stringify(res))
    } catch (err) {
      setAnswer(err instanceof Error ? err.message : String(err))
    } finally {
      setAsking(false)
    }
  }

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

      <div className="flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <MessageSquareIcon className="size-4" aria-hidden="true" />
          {t('board.analysis.chatTitle')}
        </div>
        <div className="flex flex-wrap gap-1">
          {PROMPT_KEYS.map((key) => (
            <Button
              key={key}
              size="sm"
              variant="outline"
              onClick={() => {
                const text = PROMPT_TEXTS[key]
                setQuestion(text)
                void ask(text)
              }}
              disabled={asking}
            >
              {t(PROMPT_LABELS[key])}
            </Button>
          ))}
        </div>
        <div className="flex gap-2">
          <Input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void ask(question) }}
            placeholder={t('board.analysis.chatPlaceholder')}
            autoComplete="off"
          />
          <Button size="sm" onClick={() => void ask(question)} disabled={asking}>
            <SendIcon className="size-4" aria-hidden="true" />
          </Button>
        </div>
        {answer !== null && (
          <div className="max-h-40 overflow-auto rounded-lg bg-secondary/40 p-3 text-xs whitespace-pre-wrap">
            {answer}
          </div>
        )}
        {(entities.length > 0 || progress !== null) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
            <span>{t('board.analysis.entityCount')}: {entities.length}</span>
            {progress && (
              <>
                <span>{t('board.analysis.uploadedCount')}: {progress.uploaded_count}</span>
                <span>{t('board.analysis.aiRatio')}: {Math.round(progress.ai_analysis_ratio * 100)}%</span>
                <span>{t('board.analysis.graphCoverage')}: {progress.graph_entity_count}</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
