import { Suspense, lazy, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  BotIcon,
  GitMergeIcon,
  Link2Icon,
  Loader2Icon,
  PlusIcon,
  SparklesIcon,
  Trash2Icon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import {
  reprocessFailedDocuments,
  scanNewDocuments,
  createEntity,
  createRelation,
  graphAssistant,
  mergeEntities
} from '@/api/lightrag'
import { waitForPipelineIdle } from '../regenerate'
import { useGraphStore } from '@/stores/graph'
import EntityDeleteDialog from '@/components/graph/EntityDeleteDialog'
import useLightragGraph from '@/hooks/useLightragGraph'

// The interactive graph is the admin entry's viewer, loaded on demand so the
// workspace entry's first load stays free of sigma/graphology/mermaid.
const GraphViewer = lazy(() => import('@/features/GraphViewer'))

/**
 * 图谱 (W2): the interactive graph presented exactly like the admin entry's
 * viewer (full-bleed canvas with the same overlay controls), plus the
 * graph-writing affordances the admin entry never exposed — creating a
 * relation between existing entities, merging duplicate entities, and
 * creating a brand-new entity — all behind the case's workspace header.
 *
 * 9621 alignment: the canvas fills the page the way the old knowledge-graph
 * tab did (no padded card, no toolbar above the canvas); the two
 * workspace-only actions float as a slim pill over the canvas's free
 * top-center strip, sharing the control cluster's glass language.
 */
export default function GraphPage() {
  const { t } = useTranslation()
  const [relationOpen, setRelationOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [createEntityOpen, setCreateEntityOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [buildOpen, setBuildOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)

  // The delete action targets the currently selected node; the entity name
  // the endpoint addresses is the stored entity_id, falling back to labels.
  const selectedNode = useGraphStore.use.selectedNode()
  const rawGraph = useGraphStore.use.rawGraph()
  const selectedNodeData = selectedNode ? rawGraph?.getNode(selectedNode) : undefined
  const selectedNodeName = selectedNodeData
    ? String(selectedNodeData.properties['entity_id'] ?? selectedNodeData.labels.join(', '))
    : ''

  return (
    // `flex flex-col` is load-bearing: the canvas wrapper below is a `grow`
    // flex item. Without the column flex context its height fell back to
    // `auto`, and the sigma canvases (100% of their parent) collapsed to 1px
    // — the graph loaded (nodes/edges counted) but nothing was drawn.
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {/* The fetch that fills the graph store lives in useLightragGraph(),
          which the viewer only mounts through its property panel. Mounting
          it here makes the graph load regardless of that display setting. */}
      <GraphDataLoader />
      <div className="min-h-0 grow overflow-hidden">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
            </div>
          }
        >
          <GraphViewer />
        </Suspense>
      </div>

      <div className="bg-background/60 absolute top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-xl border-2 p-1.5 backdrop-blur-lg">
        <Button
          size="sm"
          variant="default"
          onClick={() => setBuildOpen(true)}
          title={t('board.graph.buildFromOkf.title')}
          aria-label={t('board.graph.buildFromOkf.title')}
        >
          <SparklesIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.buildFromOkf.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setAssistantOpen(true)}
          title={t('board.graph.assistant.title')}
          aria-label={t('board.graph.assistant.title')}
        >
          <BotIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.assistant.title')}</span>
        </Button>
        <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
        <Button
          size="sm"
          onClick={() => setCreateEntityOpen(true)}
          title={t('board.graph.createEntity.title')}
          aria-label={t('board.graph.createEntity.title')}
        >
          <PlusIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.createEntity.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setRelationOpen(true)}
          title={t('board.graph.createRelation.title')}
          aria-label={t('board.graph.createRelation.title')}
        >
          <Link2Icon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.createRelation.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setMergeOpen(true)}
          title={t('board.graph.mergeEntities.title')}
          aria-label={t('board.graph.mergeEntities.title')}
        >
          <GitMergeIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.mergeEntities.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!selectedNode}
          title={t('graphPanel.propertiesView.node.deleteEntity')}
          aria-label={t('graphPanel.propertiesView.node.deleteEntity')}
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2Icon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('graphPanel.propertiesView.node.deleteEntity')}</span>
        </Button>
      </div>

      <RelationCreateDialog open={relationOpen} onOpenChange={setRelationOpen} />
      <EntityMergeDialog open={mergeOpen} onOpenChange={setMergeOpen} />
      <EntityCreateDialog open={createEntityOpen} onOpenChange={setCreateEntityOpen} />
      <GraphBuildDialog open={buildOpen} onOpenChange={setBuildOpen} />
      <GraphAssistantDialog open={assistantOpen} onOpenChange={setAssistantOpen} />
      {selectedNodeName && (
        <EntityDeleteDialog
          open={deleteOpen}
          entityName={selectedNodeName}
          onOpenChange={setDeleteOpen}
        />
      )}
    </div>
  )
}

/**
 * Drives the case graph's data fetch.
 *
 * The graph store outlives the page: it keeps whatever the previously viewed
 * case loaded, and `graphDataFetchAttempted` stays true after a completed
 * fetch, so a remount would show the PREVIOUS case's graph under the new
 * case's name. Every mount of the graph page therefore re-arms the fetch
 * (clear the stale graph, reopen the fetch gates, bump the data version the
 * hook keys on) before the hook's own effect runs. The re-arm runs in a state
 * initializer — not an effect — precisely so it precedes that effect.
 */
const GraphDataLoader = () => {
  useState(() => {
    const state = useGraphStore.getState()
    state.reset()
    state.setGraphDataFetchAttempted(false)
    state.setLabelsFetchAttempted(false)
    state.incrementGraphDataVersion()
    return null
  })
  useLightragGraph()
  return null
}

/** POST /graph/relation/create form: both entities must already exist. */
const RelationCreateDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [description, setDescription] = useState('')
  const [keywords, setKeywords] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setSource('')
    setTarget('')
    setDescription('')
    setKeywords('')
    setError(null)
  }, [])

  const handleSubmit = async () => {
    if (!source.trim() || !target.trim()) {
      setError(t('board.graph.validation.entityRequired'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await createRelation(source.trim(), target.trim(), {
        description: description.trim(),
        keywords: keywords.trim()
      })
      onOpenChange(false)
      reset()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('board.graph.createRelation.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.createRelation.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.source')}</span>
            <Input
              value={source}
              onChange={(event) => setSource(event.target.value)}
              placeholder={t('board.graph.entityPlaceholder')}
              autoComplete="off"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.target')}</span>
            <Input
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder={t('board.graph.entityPlaceholder')}
              autoComplete="off"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.descriptionLabel')}</span>
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.keywordsLabel')}</span>
            <Input
              value={keywords}
              onChange={(event) => setKeywords(event.target.value)}
              placeholder={t('board.graph.keywordsPlaceholder')}
            />
          </label>
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? t('common.saving') : t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * POST /graph/entities/merge form. The merge is irreversible (sources are
 * deleted, their edges rewired to the target), so submitting shows a
 * confirm step before the request.
 */
const EntityMergeDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [sourcesText, setSourcesText] = useState('')
  const [target, setTarget] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setSourcesText('')
    setTarget('')
    setConfirming(false)
    setError(null)
  }, [])

  const sources = sourcesText
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)

  const handleSubmit = async () => {
    if (sources.length === 0 || !target.trim()) {
      setError(t('board.graph.validation.mergeRequired'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const result = await mergeEntities(sources, target.trim())
      onOpenChange(false)
      reset()
      window.alert(
        t('board.graph.mergeResult', {
          merged: result?.merged_entity ?? target.trim(),
          deleted: (result?.deleted_entities ?? []).join(', '),
          transferred: result?.relationships_transferred ?? 0
        })
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('board.graph.mergeEntities.title')}</DialogTitle>
          <DialogDescription>
            {t('board.graph.mergeEntities.description')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.mergeSources')}</span>
            <Input
              value={sourcesText}
              onChange={(event) => setSourcesText(event.target.value)}
              placeholder={t('board.graph.mergeSourcesPlaceholder')}
              autoComplete="off"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.mergeTarget')}</span>
            <Input
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder={t('board.graph.entityPlaceholder')}
              autoComplete="off"
            />
          </label>
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          {confirming ? (
            <Button
              onClick={() => void handleSubmit()}
              disabled={submitting}
            >
              {submitting ? t('common.saving') : t('board.graph.mergeConfirm')}
            </Button>
          ) : (
            <Button onClick={() => setConfirming(true)} disabled={submitting}>
              {t('board.graph.mergeNext')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** POST /graph/entity/create form: the name is required, type and description optional. */
const EntityCreateDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [entityType, setEntityType] = useState('')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setName('')
    setEntityType('')
    setDescription('')
    setError(null)
  }, [])

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(t('board.graph.validation.entityNameRequired'))
      return
    }
    const entityData: Record<string, string> = {}
    if (entityType.trim()) entityData.entity_type = entityType.trim()
    if (description.trim()) entityData.description = description.trim()
    setSubmitting(true)
    setError(null)
    try {
      await createEntity(name.trim(), entityData)
      // The new vertex only exists once the fetch re-runs; the version bump
      // re-drives useLightragGraph's completed-fetch loop.
      useGraphStore.getState().incrementGraphDataVersion()
      onOpenChange(false)
      reset()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('board.graph.createEntity.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.createEntity.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityName')}</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('board.graph.entityPlaceholder')}
              autoComplete="off"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityType')}</span>
            <Input
              value={entityType}
              onChange={(event) => setEntityType(event.target.value)}
              placeholder={t('board.graph.entityTypePlaceholder')}
              autoComplete="off"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityDescription')}</span>
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
            />
          </label>
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? t('common.saving') : t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Build the case graph from its OKF artifacts (or the cleaned Markdown
 * fallback) by reusing the native document endpoints already listed in the
 * 9621 docs: POST /documents/reprocess_failed and POST /documents/scan.
 * Both drive the original extraction pipeline (which needs a configured LLM)
 * and write entities/relations into the case's graph — no bespoke endpoint.
 */
const GraphBuildDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [mode, setMode] = useState<'reprocess' | 'scan'>('reprocess')
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async () => {
    setSubmitting(true)
    setError(null)
    setResult(null)
    try {
      // Reuse the native document endpoints: both modes drive the original
      // extraction pipeline, which writes entities/relations into the case
      // graph. The outcome is reported after the pipeline has gone idle
      // again — the trigger response only says "accepted".
      if (mode === 'reprocess') {
        await reprocessFailedDocuments()
      } else {
        const scan = await scanNewDocuments()
        if (scan.status !== 'scanning_started') {
          throw new Error(scan.message || t('board.graph.buildTriggered'))
        }
      }
      await waitForPipelineIdle()
      setResult(t('board.graph.buildResult'))
      useGraphStore.getState().incrementGraphDataVersion()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('board.graph.buildFromOkf.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.buildFromOkf.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.buildSource')}</span>
            <select
              className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
              value={mode}
              onChange={(event) => setMode(event.target.value as 'reprocess' | 'scan')}
            >
              <option value="reprocess">{t('board.graph.buildMode.reprocess')}</option>
              <option value="scan">{t('board.graph.buildMode.scan')}</option>
            </select>
          </label>
        </div>
        {result && <p className="text-sm text-emerald-600 dark:text-emerald-400" role="status">{result}</p>}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.close')}
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <SparklesIcon className="size-4" aria-hidden="true" />
            )}
            {submitting ? t('board.graph.building') : t('board.graph.buildFromOkf.title')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * POST /graph/assistant: a chat box that turns a natural-language instruction
 * into a graph edit through the original LightRAG primitives (merge / delete /
 * edit / add / subgraph query). The backend parses the operation rule-based,
 * so the user sees exactly what was executed.
 */
const GraphAssistantDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [instruction, setInstruction] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async () => {
    if (!instruction.trim()) {
      setError(t('board.graph.assistant.required'))
      return
    }
    setSubmitting(true)
    setError(null)
    setResult(null)
    try {
      const response = await graphAssistant(instruction.trim())
      setResult(
        t('board.graph.assistant.result', {
          operation: response.operation,
          status: response.status
        })
      )
      setInstruction('')
      useGraphStore.getState().incrementGraphDataVersion()
      toast.success(t('board.graph.assistant.applied'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('board.graph.assistant.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.assistant.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <Textarea
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder={t('board.graph.assistant.placeholder')}
            rows={3}
            aria-label={t('board.graph.assistant.title')}
          />
          <p className="text-xs text-muted-foreground">{t('board.graph.assistant.hint')}</p>
        </div>
        {result && <p className="text-sm text-emerald-600 dark:text-emerald-400" role="status">{result}</p>}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.close')}
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <BotIcon className="size-4" aria-hidden="true" />
            )}
            {submitting ? t('board.graph.assistant.applying') : t('board.graph.assistant.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
