import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import Button from '@/components/ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import { useGraphStore } from '@/stores/graph'
import { deleteEntity } from '@/api/lightrag'

/**
 * DELETE /graph/entity/delete form. The delete is irreversible (the entity
 * and all of its relationships are removed), so submitting shows the entity
 * name in a confirm step first.
 */
const EntityDeleteDialog = ({
  open,
  entityName,
  onOpenChange
}: {
  open: boolean
  entityName: string
  onOpenChange: (open: boolean) => void
}) => {
  const { t } = useTranslation()
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleConfirm = async () => {
    setDeleting(true)
    setError(null)
    try {
      await deleteEntity(entityName)
      // The vertex is gone once the fetch re-runs; clear the dangling
      // selection first, then bump the version to re-drive the fetch loop.
      useGraphStore.getState().clearSelection()
      useGraphStore.getState().incrementGraphDataVersion()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('graphPanel.propertiesView.node.deleteEntity')}</DialogTitle>
          <DialogDescription>
            {t('graphPanel.propertiesView.node.deleteEntityDescription', {
              name: entityName
            })}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={deleting}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => void handleConfirm()}
            disabled={deleting}
          >
            {deleting
              ? t('common.saving')
              : t('graphPanel.propertiesView.node.deleteEntityConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default EntityDeleteDialog
