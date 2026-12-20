import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, ChevronRightIcon, FileSearchIcon, Loader2Icon } from 'lucide-react'
import { queryGraphs, type LightragGraphType } from '@/api/lightrag'
import { useWorkspaceRetrievalHistoryStore } from '@/stores/workspaceRetrievalHistory'
import { basename, fileEntityIndex, provenanceFromMessages } from '../provenance'

/**
 * 溯源: where the analysis module's generated data comes from.
 *
 * Two views, both built only from what the server actually returned:
 *
 * 1. 回答溯源 — every answered question of the current analysis session with
 *    the evidence chunks POST /query retrieved for it, and a keyword
 *    association of each paragraph with a chunk. An answer that retrieved no
 *    chunks, or that the answering model never wrote, is labelled as having no
 *    evidence basis; it is never given a source it did not have.
 * 2. 证据 → 实体 — the case graph's own `file_path` records, reversed into
 *    "which entities were extracted from which evidence file". The ontology's
 *    concepts are these entities (GET /ontology/okf), so this is their trail.
 */
export default function ProvenancePanel() {
  const { t } = useTranslation()
  const messages = useWorkspaceRetrievalHistoryStore((state) => state.history) ?? []
  const answers = provenanceFromMessages(messages)
  const [files, setFiles] = useState<ReturnType<typeof fileEntityIndex> | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    // label=* is the viewer's own whole-graph fetch; depth and node cap keep it
    // bounded for a large case.
    queryGraphs('*', 1, 1000)
      .then((graph: LightragGraphType) => {
        if (!cancelled) setFiles(fileEntityIndex(graph.nodes ?? []))
      })
      .catch((error) => {
        console.error('Failed to load the graph provenance:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const statusTone: Record<string, string> = {
    traced: 'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400',
    partly_traced: 'border-amber-600/40 bg-amber-600/10 text-amber-700 dark:text-amber-400',
    no_evidence: 'border-destructive/40 bg-destructive/10 text-destructive',
    not_generated: 'border-border bg-muted text-muted-foreground'
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{t('board.provenance.note')}</p>

      <section className="flex flex-col gap-3" aria-label={t('board.provenance.answers')}>
        <h2 className="text-sm font-semibold">{t('board.provenance.answers')}</h2>
        {answers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('board.provenance.answersEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {[...answers].reverse().map((answer) => (
              <ProvenanceItem key={answer.id} answer={answer} tone={statusTone[answer.status]} />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3 border-t border-border pt-4" aria-label={t('board.provenance.entities')}>
        <h2 className="text-sm font-semibold">{t('board.provenance.entities')}</h2>
        <p className="text-xs text-muted-foreground">{t('board.provenance.entitiesHint')}</p>
        {loadFailed ? (
          <p className="text-sm text-destructive" role="alert">
            {t('board.provenance.loadFailed')}
          </p>
        ) : files === null ? (
          <Loader2Icon className="size-5 animate-spin text-muted-foreground" aria-label={t('board.provenance.loading')} />
        ) : files.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('board.provenance.entitiesEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {files.map((file) => (
              <li key={file.file} className="rounded-lg border border-border/60 p-2">
                <div className="flex items-center gap-2 text-sm">
                  <FileSearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 break-all font-medium">{file.file}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {t('board.provenance.entityCount', { count: file.entities.length })}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {file.entities.map((entity) => (
                    <span
                      key={entity}
                      className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-xs"
                    >
                      {entity}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** One answered question: status, per-paragraph association, then the chunks. */
function ProvenanceItem({
  answer,
  tone
}: {
  answer: ReturnType<typeof provenanceFromMessages>[number]
  tone: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const statusKey = `board.provenance.status.${answer.status}`
  const noBasis = answer.status === 'no_evidence' || answer.status === 'not_generated'

  return (
    <li className="rounded-xl border border-border p-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-start gap-2 text-left"
      >
        {open ? (
          <ChevronDownIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium break-words">{answer.question}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className={`rounded-full border px-2 py-0.5 ${tone}`}>{t(statusKey)}</span>
            {answer.references.length > 0 && (
              <span>
                {t('board.provenance.summary', {
                  traced: answer.tracedCount,
                  total: answer.paragraphs.length,
                  refs: answer.references.length
                })}
              </span>
            )}
          </span>
        </span>
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-3 pl-6">
          {noBasis && (
            <p className="text-xs text-destructive" role="note">
              {answer.status === 'not_generated'
                ? t('board.provenance.notGeneratedHint')
                : t('board.provenance.noEvidenceHint')}
            </p>
          )}
          {answer.paragraphs.length > 0 && (
            <ol className="flex flex-col gap-1.5">
              {answer.paragraphs.map((paragraph) => (
                <li key={paragraph.index} className="rounded-lg bg-secondary/50 p-2 text-sm">
                  <p className="break-words">{paragraph.text}</p>
                  <p
                    className={[
                      'mt-1 text-xs',
                      paragraph.refIndex === null ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'
                    ].join(' ')}
                  >
                    {paragraph.refIndex === null
                      ? t('board.provenance.paragraph.unlocated')
                      : t('board.provenance.paragraph.located', {
                        n: paragraph.refIndex + 1,
                        file: basename(answer.references[paragraph.refIndex].file_path)
                      })}
                  </p>
                  {/* The hard check: a number in the answer that no evidence
                      chunk contains is a fact with no source. */}
                  {paragraph.missingNumbers.length > 0 && (
                    <p className="mt-1 text-xs text-destructive" role="note">
                      {t('board.provenance.paragraph.missingNumbers', {
                        numbers: paragraph.missingNumbers.join('、')
                      })}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
          {answer.references.length > 0 && (
            <ol className="flex flex-col gap-2">
              {answer.references.map((ref, index) => (
                <li key={ref.reference_id} className="rounded-lg border border-border/60 p-2 text-xs">
                  <p className="font-medium break-all text-foreground">
                    {t('board.provenance.chunkTitle', { n: index + 1, file: basename(ref.file_path) || ref.reference_id })}
                  </p>
                  {(ref.content ?? []).map((text, chunkIdx) => (
                    <blockquote
                      key={chunkIdx}
                      className="mt-1 border-l-2 border-border pl-2 text-foreground/90 whitespace-pre-wrap break-words"
                    >
                      {text}
                    </blockquote>
                  ))}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  )
}
