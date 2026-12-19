import { Suspense, lazy, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  GitMergeIcon,
  Link2Icon,
  Loader2Icon,
  PlusIcon,
  Trash2Icon,
  PencilIcon,
  BotIcon,
  SendIcon,
  XIcon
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
  createEntity,
  createRelation,
  deleteEntity,
  mergeEntities,
  updateEntity,
  runGraphAssistant
} from '@/api/lightrag'

// The interactive graph is the admin entry's viewer, loaded on demand so the
// workspace entry's first load stays free of sigma/graphology/mermaid.
const GraphViewer = lazy(() => import('@/features/GraphViewer'))

/**
 * 图谱 (W2): the interactive graph presented exactly like the admin entry's
 * viewer (full-bleed canvas with the same overlay controls), plus the two
 * graph-writing affordances the admin entry never exposed — creating a
 * relation between existing entities and merging duplicate entities — both
 * behind the case's workspace header.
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
  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)

  return (
    <div className="relative h-full w-full overflow-hidden">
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
          onClick={() => setCreateOpen(true)}
          title={t('board.graph.createEntity.title')}
          aria-label={t('board.graph.createEntity.title')}
        >
          <PlusIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.createEntity.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setEditOpen(true)}
          title={t('board.graph.editEntity.title')}
          aria-label={t('board.graph.editEntity.title')}
        >
          <PencilIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.editEntity.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setDeleteOpen(true)}
          title={t('board.graph.deleteEntity.title')}
          aria-label={t('board.graph.deleteEntity.title')}
        >
          <Trash2Icon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.deleteEntity.title')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setAssistantOpen((v) => !v)}
          title={t('board.graph.assistant.title')}
          aria-label={t('board.graph.assistant.title')}
        >
          <BotIcon className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('board.graph.assistant.title')}</span>
        </Button>
      </div>

      {assistantOpen && <GraphAssistantPanel onClose={() => setAssistantOpen(false)} />}

      <RelationCreateDialog open={relationOpen} onOpenChange={setRelationOpen} />
      <EntityMergeDialog open={mergeOpen} onOpenChange={setMergeOpen} />
      <EntityCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
      <EntityEditDialog open={editOpen} onOpenChange={setEditOpen} />
      <EntityDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
    </div>
  )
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

/** POST /graph/entity/create: add a new node with description/type. */
const EntityCreateDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [entityType, setEntityType] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setName('')
    setDescription('')
    setEntityType('')
    setError(null)
  }, [])

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(t('board.graph.validation.entityNameRequired'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const data: Record<string, string> = {}
      if (description.trim()) data.description = description.trim()
      if (entityType.trim()) data.entity_type = entityType.trim()
      await createEntity(name.trim(), data)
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
            <span className="text-muted-foreground">{t('board.graph.entityPlaceholder')}</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.descriptionLabel')}</span>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityTypeLabel')}</span>
            <Input value={entityType} onChange={(e) => setEntityType(e.target.value)} autoComplete="off" />
          </label>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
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

/** POST /graph/entity/edit: update an entity's attributes. */
const EntityEditDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setName('')
    setDescription('')
    setError(null)
  }, [])

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(t('board.graph.validation.entityNameRequired'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const updated: Record<string, string> = {}
      if (description.trim()) updated.description = description.trim()
      await updateEntity(name.trim(), updated)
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
          <DialogTitle>{t('board.graph.editEntity.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.editEntity.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityPlaceholder')}</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.descriptionLabel')}</span>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </label>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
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

/** DELETE /graph/entity/delete: remove an entity and its relationships. */
const EntityDeleteDialog = ({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setName('')
    setError(null)
  }, [])

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(t('board.graph.validation.entityNameRequired'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await deleteEntity(name.trim())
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
          <DialogTitle>{t('board.graph.deleteEntity.title')}</DialogTitle>
          <DialogDescription>{t('board.graph.deleteEntity.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">{t('board.graph.entityPlaceholder')}</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </label>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? t('common.saving') : t('board.graph.deleteEntity.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Right-floating AI assistant panel: natural-language → one graph operation. */
const GraphAssistantPanel = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation()
  const [instruction, setInstruction] = useState('')
  const [messages, setMessages] = useState<{ role: 'user' | 'ai'; text: string }[]>([])
  const [submitting, setSubmitting] = useState(false)

  const submit = async (text: string) => {
    if (!text.trim() || submitting) return
    setMessages((m) => [...m, { role: 'user', text: text.trim() }])
    setInstruction('')
    setSubmitting(true)
    try {
      const result = await runGraphAssistant(text.trim())
      const op = result?.operation ?? '—'
      const kept = result?.kept ? ` · ${result.kept}` : ''
      setMessages((m) => [...m, { role: 'ai', text: `${op}${kept} ✓` }])
    } catch (err) {
      setMessages((m) => [
        ...m,
        { role: 'ai', text: err instanceof Error ? err.message : String(err) }
      ])
    } finally {
      setSubmitting(false)
    }
  }

  const quick = [
    t('board.graph.assistant.quickMerge'),
    t('board.graph.assistant.quickQuery')
  ]

  return (
    <div className="bg-background/95 absolute top-14 right-4 z-20 flex h-[32rem] w-80 flex-col rounded-xl border-2 shadow-xl backdrop-blur-lg">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <BotIcon className="size-4" aria-hidden="true" />
          {t('board.graph.assistant.title')}
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('common.close')}>
          <XIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3 text-sm">
        <div className="text-muted-foreground rounded-lg bg-muted p-2 text-xs">
          {t('board.graph.assistant.hint')}
        </div>
        {messages.map((m, i) => (
          <div
            key={i}
            className={
              m.role === 'user'
                ? 'ml-auto max-w-[85%] rounded-lg bg-primary p-2 text-primary-foreground'
                : 'max-w-[85%] rounded-lg bg-muted p-2'
            }
          >
            {m.text}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1 px-3 pb-1">
        {quick.map((q) => (
          <Button key={q} size="sm" variant="outline" onClick={() => void submit(q)} disabled={submitting}>
            {q}
          </Button>
        ))}
      </div>
      <div className="flex gap-2 border-t p-3">
        <Input
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit(instruction)
          }}
          placeholder={t('board.graph.assistant.placeholder')}
          autoComplete="off"
        />
        <Button size="sm" onClick={() => void submit(instruction)} disabled={submitting}>
          <SendIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
