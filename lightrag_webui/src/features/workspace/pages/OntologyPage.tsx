import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BoxesIcon, Loader2Icon, RefreshCwIcon, SparklesIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getOntologyClasses,
  getOntologyCoverage,
  getAlignments,
  getConcepts,
  triggerOntologyExtract,
  createAlignment,
  createConcept,
  exportOntology,
  type ClassNode,
  type AlignmentResponse,
  type CoverageStats
} from '@/api/lightrag'

/** Module-level fetch so the effect never calls setState synchronously. */
const fetchOntology = async (): Promise<{
  classes: ClassNode[]
  alignments: AlignmentResponse[]
  concepts: string[]
  coverage: CoverageStats
}> => {
  const [cls, aligns, concs, cov] = await Promise.all([
    getOntologyClasses(),
    getAlignments(),
    getConcepts(),
    getOntologyCoverage()
  ])
  return { classes: cls, alignments: aligns, concepts: concs, coverage: cov }
}

/**
 * 本体管理: the case's ontology — class tree, concept alignments, atomic
 * concepts, and AI extraction. Uses the /ontology API family.
 */
export default function OntologyPage() {
  const { t } = useTranslation()
  const [classes, setClasses] = useState<ClassNode[]>([])
  const [alignments, setAlignments] = useState<AlignmentResponse[]>([])
  const [concepts, setConcepts] = useState<string[]>([])
  const [coverage, setCoverage] = useState<CoverageStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [extracting, setExtracting] = useState(false)
  const [newConcept, setNewConcept] = useState('')
  const [newAlignA, setNewAlignA] = useState('')
  const [newAlignB, setNewAlignB] = useState('')

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchOntology()
      setClasses(data.classes)
      setAlignments(data.alignments)
      setConcepts(data.concepts)
      setCoverage(data.coverage)
    } catch (error) {
      console.error('Failed to load ontology:', error)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchOntology()
      .then((data) => {
        if (cancelled) return
        setClasses(data.classes)
        setAlignments(data.alignments)
        setConcepts(data.concepts)
        setCoverage(data.coverage)
        setLoading(false)
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('Failed to load ontology:', error)
          setLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [])

  const handleExtract = async () => {
    setExtracting(true)
    try {
      await triggerOntologyExtract()
      await loadData()
    } catch (error) {
      console.error('Ontology extraction failed:', error)
    } finally {
      setExtracting(false)
    }
  }

  const handleAddConcept = async () => {
    if (!newConcept.trim()) return
    try {
      await createConcept(newConcept.trim())
      setNewConcept('')
      await loadData()
    } catch (error) {
      console.error('Failed to add concept:', error)
    }
  }

  const handleAddAlignment = async () => {
    if (!newAlignA.trim() || !newAlignB.trim()) return
    try {
      await createAlignment({ concept_a: newAlignA.trim(), concept_b: newAlignB.trim() })
      setNewAlignA('')
      setNewAlignB('')
      await loadData()
    } catch (error) {
      console.error('Failed to add alignment:', error)
    }
  }

  const handleExport = async () => {
    try {
      const content = await exportOntology()
      const blob = new Blob([content], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'ontology.json'
      a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed to export ontology:', error)
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-4 md:p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <BoxesIcon className="size-4 text-primary" />
          <h2 className="text-lg font-semibold">{t('board.ontology.title')}</h2>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={handleExtract} disabled={extracting}>
            {extracting ? <Loader2Icon className="size-4 animate-spin" /> : <SparklesIcon className="size-4" />}
            {t('board.ontology.extract')}
          </Button>
          <Button size="sm" variant="outline" onClick={loadData}>
            <RefreshCwIcon className="size-4" />
          </Button>
          <Button size="sm" variant="outline" onClick={handleExport}>
            {t('board.ontology.export')}
          </Button>
        </div>
      </div>

      {/* Coverage stats: derived from /ontology/classes, no independent store */}
      {coverage && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">{t('board.ontology.coverage.concepts')}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{coverage.atomic_concepts}</div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">{t('board.ontology.coverage.alignments')}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{coverage.alignments}</div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">{t('board.ontology.coverage.rate')}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">
              {(coverage.coverage * 100).toFixed(1)}%
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {coverage.classified_entities}/{coverage.total_entities}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Class Tree */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="mb-2 text-sm font-medium">{t('board.ontology.classTree')}</h3>
        {classes.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('board.ontology.empty')}</p>
        ) : (
          <div className="space-y-1">
            {classes.map((node) => (
              <div key={node.label}>
                <div className="flex items-center gap-2">
                  <span className="text-sm">{node.label}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{node.count}</span>
                </div>
                {node.children.length > 0 && (
                  <div className="ml-4 border-l border-border pl-2">
                    {node.children.map((child) => (
                      <div key={child.label} className="flex items-center gap-2 py-0.5">
                        <span className="text-xs">{child.label}</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{child.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Alignments */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="mb-2 text-sm font-medium">{t('board.ontology.alignments')}</h3>
        <div className="mb-2 flex gap-2">
          <input
            className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
            placeholder={t('board.ontology.conceptA')}
            value={newAlignA}
            onChange={(e) => setNewAlignA(e.target.value)}
          />
          <input
            className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
            placeholder={t('board.ontology.conceptB')}
            value={newAlignB}
            onChange={(e) => setNewAlignB(e.target.value)}
          />
          <Button size="sm" onClick={handleAddAlignment}>{t('board.ontology.addAlignment')}</Button>
        </div>
        {alignments.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('board.ontology.noAlignments')}</p>
        ) : (
          <div className="space-y-1">
            {alignments.map((a) => (
              <div key={a.id} className="flex items-center gap-2 text-sm">
                <span>{a.concept_a}</span>
                <span className="text-muted-foreground">≈</span>
                <span>{a.concept_b}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{a.similarity.toFixed(2)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Concepts */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="mb-2 text-sm font-medium">{t('board.ontology.concepts')}</h3>
        <div className="mb-2 flex gap-2">
          <input
            className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
            placeholder={t('board.ontology.conceptName')}
            value={newConcept}
            onChange={(e) => setNewConcept(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAddConcept() }}
          />
          <Button size="sm" onClick={handleAddConcept}>{t('board.ontology.add')}</Button>
        </div>
        {concepts.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('board.ontology.noConcepts')}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {concepts.map((c) => (
              <span key={c} className="rounded-full bg-muted px-2 py-0.5 text-xs">{c}</span>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
