import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BoxesIcon,
  ChevronRightIcon,
  DownloadIcon,
  Loader2Icon,
  PlusIcon,
  SparklesIcon,
  Wand2Icon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  addOntologyConcept,
  createOntologyAlignment,
  deriveOntologyFromOkf,
  exportOntology,
  getOntologyAlignments,
  getOntologyClasses,
  getOntologyConcepts,
  triggerOntologyExtraction,
  type OntologyAlignment,
  type OntologyClassNode,
  type OntologyClassesResponse,
  type OntologyOkfResponse
} from '@/api/lightrag'

/**
 * 本体管理 (W3 + law-case-workbench): the case's knowledge-graph ontology —
 * the class tree (/ontology/classes), manual concept alignments
 * (/ontology/alignments), the OKF-driven ontology derivation
 * (native GET /ontology/okf) and atomic concepts (/ontology/concepts).
 *
 * The ontology is derived from the case's OKF products by the native
 * GET /ontology/okf (synchronous, LLM-free); the derivation result is shown
 * in its own panel — concepts, alignments and coverage in one build. The
 * interactive graph lives in its own 图谱 module; this page stays a
 * text/tree view of the ontology.
 */
export default function OntologyPage() {
  const [extractRequested, setExtractRequested] = useState(false)
  const [okfResult, setOkfResult] = useState<OntologyOkfResponse | null>(null)

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 md:p-6">
      <OntologyToolbar
        onExtractRequested={() => setExtractRequested(true)}
        onOkfGenerated={(result) => setOkfResult(result)}
      />
      {okfResult ? (
        <OkfResultPanel
          result={okfResult}
          onRefresh={() => void deriveOntologyFromOkf().then((next) => setOkfResult(next))}
        />
      ) : null}
      <ClassTreePanel extractRequested={extractRequested} />
      <AlignmentsPanel />
      <ConceptsPanel />
    </div>
  )
}

/**
 * OKF derivation results: concepts / alignments / coverage, plus the
 * per-document OKF-ready share. Reuses the native /ontology/okf response.
 */
function OkfResultPanel({
  result,
  onRefresh
}: {
  result: OntologyOkfResponse
  onRefresh: () => void
}) {
  const { t } = useTranslation()
  const coverage = result.coverage
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <BoxesIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <h2 className="text-sm font-medium">{t('board.ontology.okfResult')}</h2>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onRefresh}>
          {t('board.ontology.refresh')}
        </Button>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
        <ResultRow label={t('board.ontology.okfConcepts')} value={result.concepts.atomic_concepts.length} />
        <ResultRow label={t('board.ontology.okfAlignments')} value={result.alignments.total} />
        <ResultRow
          label={t('board.ontology.okfCoverage')}
          value={`${coverage.documents_okf_ready}/${coverage.total_documents}`}
        />
        <ResultRow label={t('board.ontology.okfEntities')} value={coverage.entities_okf} />
      </dl>
      <p className="text-xs text-muted-foreground">
        {t('board.ontology.okfEntitiesWithClass', { count: result.concepts.entities_with_class })}
        {t('board.ontology.okfRelations', { count: coverage.relations_okf })}
        {t('board.ontology.okfRatio', { percent: Math.round(coverage.ratio * 100) })}
      </p>
    </div>
  )
}

function ResultRow({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col">
      <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="font-mono text-sm">{value}</dd>
    </div>
  )
}

/** From-OKF generation (primary), AI extraction (fallback) + export download. */
function OntologyToolbar({
  onExtractRequested,
  onOkfGenerated
}: {
  onExtractRequested: () => void
  onOkfGenerated: (result: OntologyOkfResponse) => void
}) {
  const { t } = useTranslation()
  const [extracting, setExtracting] = useState(false)
  const [fromOkf, setFromOkf] = useState(false)

  // Primary path: derive the ontology from the case's OKF products via the
  // native GET /ontology/okf (one synchronous, LLM-free call). The derivation
  // is read-only — its result is rendered directly, no store write to poll.
  const runFromOkf = useCallback(async (): Promise<void> => {
    setFromOkf(true)
    try {
      onOkfGenerated(await deriveOntologyFromOkf())
    } catch (error) {
      console.error('Failed to derive ontology from OKF:', error)
    } finally {
      setFromOkf(false)
    }
  }, [onOkfGenerated])

  const runExtract = useCallback(async (): Promise<void> => {
    setExtracting(true)
    try {
      await triggerOntologyExtraction()
      // Extraction is async: the store flips on completion, and
      // ClassTreePanel polls until then. Surface errors there.
      onExtractRequested()
    } catch (error) {
      console.error('Failed to trigger ontology extraction:', error)
    } finally {
      setExtracting(false)
    }
  }, [onExtractRequested])

  const runExport = useCallback(async (): Promise<void> => {
    try {
      const blob = await exportOntology()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'ontology.json'
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed to export the ontology:', error)
    }
  }, [])

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
      <Button size="sm" onClick={() => void runFromOkf()} disabled={fromOkf || extracting}>
        {fromOkf ? (
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <SparklesIcon className="size-4" aria-hidden="true" />
        )}
        {fromOkf
          ? t('board.ontology.generating')
          : t('board.ontology.fromOkf')}
      </Button>
      <Button size="sm" variant="outline" onClick={() => void runExtract()} disabled={extracting || fromOkf}>
        {extracting ? (
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Wand2Icon className="size-4" aria-hidden="true" />
        )}
        {extracting
          ? t('board.ontology.extracting')
          : t('board.ontology.extract')}
      </Button>
      <Button size="sm" variant="outline" onClick={() => void runExport()}>
        <DownloadIcon className="size-4" aria-hidden="true" />
        {t('board.ontology.export')}
      </Button>
      <p className="ml-auto text-xs text-muted-foreground">{t('board.ontology.readOnly')}</p>
    </div>
  )
}

/**
 * Class tree with the extraction poll. source flips to 'extracted' when the
 * AI task completes; until then the aggregated (label-derived) tree is shown.
 */
function ClassTreePanel({ extractRequested }: { extractRequested: boolean }) {
  const { t } = useTranslation()
  const [meta, setMeta] = useState<OntologyClassesResponse | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [extractionFailed, setExtractionFailed] = useState(false)
  const [polling, setPolling] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setMeta(await getOntologyClasses())
    } catch (error) {
      console.error('Failed to load the class tree:', error)
      setLoadFailed(true)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void getOntologyClasses()
      .then((next) => {
        if (!cancelled) setMeta(next)
      })
      .catch((error) => {
        console.error('Failed to load the class tree:', error)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Poll the class tree after an extraction is requested, until the store
  // flips to 'extracted'. A failed task keeps the previous tree, so polling
  // errors are retryable via the refresh button.
  useEffect(() => {
    if (!extractRequested) return
    let cancelled = false
    const tick = async (): Promise<void> => {
      setPolling(true)
      try {
        const next = await getOntologyClasses()
        if (cancelled) return
        setMeta(next)
        if (next.source === 'extracted') return
        setTimeout(() => void tick(), 2000)
      } catch (error) {
        console.error('Ontology extraction poll failed:', error)
        if (!cancelled) setExtractionFailed(true)
      } finally {
        if (!cancelled) setPolling(false)
      }
    }
    void tick()
    return () => {
      cancelled = true
    }
  }, [extractRequested])

  if (loadFailed && !meta) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card py-8 text-center">
        <p className="text-sm text-destructive">{t('board.ontology.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('board.ontology.retry')}
        </Button>
      </div>
    )
  }

  const sourceLabel =
    meta?.source === 'okf'
      ? t('board.ontology.sourceOkf')
      : meta?.source === 'extracted'
        ? t('board.ontology.sourceExtracted')
        : t('board.ontology.sourceAggregated')

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">{t('board.ontology.classTree')}</h2>
        <span
          className="rounded-full border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground"
          role="status"
        >
          {sourceLabel}
        </span>
        <Button
          variant="ghost"
          className="ml-auto"
          onClick={() => void load()}
          disabled={polling}
        >
          {polling ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Wand2Icon className="size-3.5" aria-hidden="true" />
          )}
          {t('board.ontology.refresh')}
        </Button>
      </div>
      {extractionFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.ontology.pollFailed')}
        </p>
      ) : null}
      {!meta?.class_tree ? (
        <TreeLoading />
      ) : meta.class_tree.map((node) => (
        <TreeRows key={node.label} node={node} />
      ))}
      {meta ? (
        <p className="text-xs text-muted-foreground">
          {t('board.ontology.entitiesWithClass', { count: meta.entities_with_class ?? 0 })} ·{' '}
          {t('board.ontology.totalEntities', { count: meta.total_entities ?? 0 })}
        </p>
      ) : null}
    </div>
  )
}

function TreeLoading() {
  const { t } = useTranslation()
  return (
    <div className="flex items-center py-4">
      <Loader2Icon className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
      <p className="ml-2 text-xs text-muted-foreground">{t('board.ontology.loading')}</p>
    </div>
  )
}

function TreeRows({ node }: { node: OntologyClassNode }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-1 rounded-lg px-1 py-0.5 text-left text-sm hover:bg-secondary"
      >
        <ChevronRightIcon
          className={['size-3.5 transition-transform', expanded ? 'rotate-90' : ''].join(' ')}
          aria-hidden="true"
        />
        <span className="truncate">{node.label}</span>
        <span className="rounded-full bg-secondary px-1.5 text-xs text-muted-foreground">
          {t('board.ontology.nodeCount', { count: node.count })}
        </span>
      </button>
      {expanded && node.children.length > 0 ? (
        <div className="ml-4 border-l border-border pl-2">
          {node.children.map((child) => (
            <TreeRows key={child.label} node={child} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Manual A≈B alignments with similarity, plus the create form. */
function AlignmentsPanel() {
  const { t } = useTranslation()
  const [alignments, setAlignments] = useState<OntologyAlignment[]>([])
  const [conceptA, setConceptA] = useState('')
  const [conceptB, setConceptB] = useState('')
  const [createFailed, setCreateFailed] = useState(false)
  const [created, setCreated] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setAlignments((await getOntologyAlignments()).alignments)
    } catch (error) {
      console.error('Failed to load concept alignments:', error)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void getOntologyAlignments()
      .then((response) => {
        if (!cancelled) setAlignments(response.alignments)
      })
      .catch((error) => {
        console.error('Failed to load concept alignments:', error)
        if (!cancelled) setAlignments([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const create = useCallback(async (): Promise<void> => {
    if (!conceptA.trim() || !conceptB.trim()) return
    setCreateFailed(false)
    try {
      await createOntologyAlignment(conceptA.trim(), conceptB.trim())
      setConceptA('')
      setConceptB('')
      setCreated(true)
      await load()
    } catch (error) {
      console.error('Failed to create a concept alignment:', error)
      setCreateFailed(true)
    }
  }, [conceptA, conceptB, load])

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <h2 className="text-sm font-medium">{t('board.ontology.alignments')}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={conceptA}
          onChange={(event) => setConceptA(event.target.value)}
          placeholder={t('board.ontology.conceptA')}
          aria-label={t('board.ontology.conceptA')}
        />
        <span className="text-xs text-muted-foreground">≈</span>
        <Input
          value={conceptB}
          onChange={(event) => setConceptB(event.target.value)}
          placeholder={t('board.ontology.conceptB')}
          aria-label={t('board.ontology.conceptB')}
        />
        <Button size="sm" onClick={() => void create()} disabled={!conceptA.trim() || !conceptB.trim()}>
          <PlusIcon className="size-4" aria-hidden="true" />
          {t('board.ontology.addAlignment')}
        </Button>
      </div>
      {createFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.ontology.createFailed')}
        </p>
      ) : created ? (
        <p className="text-sm text-emerald-600 dark:text-emerald-400" role="status">
          {t('board.ontology.created')}
        </p>
      ) : null}
      {alignments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('board.ontology.emptyAlignments')}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {alignments.map((alignment) => (
            <li
              key={alignment.id}
              className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)] sm:gap-2 sm:py-0.5"
            >
              <span className="font-mono text-xs">
                {alignment.concept_a} ≈ {alignment.concept_b}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                {(alignment.similarity * 100).toFixed(0)} %
              </span>
              <span className="text-[10px] capitalize text-muted-foreground/70">
                {alignment.similarity_method}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Atomic concept labels with add. */
function ConceptsPanel() {
  const { t } = useTranslation()
  const [concepts, setConcepts] = useState<string[]>([])
  const [name, setName] = useState('')
  const [addFailed, setAddFailed] = useState(false)
  const [added, setAdded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setConcepts((await getOntologyConcepts()).concepts)
    } catch (error) {
      console.error('Failed to load atomic concepts:', error)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void getOntologyConcepts()
      .then((response) => {
        if (!cancelled) setConcepts(response.concepts)
      })
      .catch((error) => {
        console.error('Failed to load atomic concepts:', error)
        if (!cancelled) setConcepts([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const create = useCallback(async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) return
    setAddFailed(false)
    try {
      await addOntologyConcept(trimmed)
      setName('')
      setAdded(true)
      await load()
    } catch (error) {
      console.error('Failed to add an atomic concept:', error)
      setAddFailed(true)
    }
  }, [name, load])

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <h2 className="text-sm font-medium">{t('board.ontology.concepts')}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('board.ontology.conceptNamePlaceholder')}
          aria-label={t('board.ontology.conceptNamePlaceholder')}
        />
        <Button size="sm" onClick={() => void create()} disabled={!name.trim()}>
          <PlusIcon className="size-4" aria-hidden="true" />
          {t('board.ontology.add')}
        </Button>
      </div>
      {addFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.ontology.addFailed')}
        </p>
      ) : added ? (
        <p className="text-sm text-emerald-600 dark:text-emerald-400" role="status">
          {t('board.ontology.added')}
        </p>
      ) : null}
      {concepts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('board.ontology.emptyConcepts')}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {concepts.map((concept) => (
            <span
              key={concept}
              className="rounded-full border border-border bg-secondary px-2 py-0.5 font-mono text-xs"
            >
              {concept}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
