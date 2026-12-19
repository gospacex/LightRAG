import { useState, useCallback, useEffect } from 'react'
import type { ReactNode } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover'
import Button from '@/components/ui/Button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import Input from '@/components/ui/Input'
import { PlusIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { useWorkspaceStore, validateWorkspaceName, type WorkspaceNameError } from '@/stores/workspace'
import { toast } from 'sonner'

interface WorkspaceSwitcherProps {
  className?: string
  /** Optional id for the trigger button, so a wrapping <label htmlFor> can
   * associate with the control (the board shell's "current case" label). */
  id?: string
  /** Optional labelled trigger replacing the icon-only button (the board's
   * "create case" action reuses this control's popover and create dialog
   * instead of duplicating them). */
  trigger?: ReactNode
  /** Case-switching only: hide the create-case action. The kanban owns the
   *  only case-creation entry; the top-bar switcher never creates cases. */
  switchOnly?: boolean
  /** Workspace names hidden from the list (archived cases). */
  excludeWorkspaces?: ReadonlySet<string>
  /** Called when the popover opens, so the owner can refresh its case list. */
  onOpen?: () => void
}

const NAME_MAX_LENGTH = 64

/** Cases a switch-only dropdown offers: archived ones are hidden. Exported
 *  so the filter itself is pinned by a unit test instead of by Radix Select
 *  interactions in a DOM shim. */
// eslint-disable-next-line react-refresh/only-export-components
export const filterSwitchableWorkspaces = <T extends { workspace: string }>(
  workspaces: readonly T[],
  exclude?: ReadonlySet<string>
): T[] =>
  exclude ? workspaces.filter((entry) => !exclude.has(entry.workspace)) : [...workspaces]

/** Radix Select forbids an empty string value; the server-default case is
 *  represented by '' everywhere else, so map it to a sentinel in the list. */
const DEFAULT_CASE_VALUE = '__default_case__'

export default function WorkspaceSwitcher({
  className,
  id,
  trigger,
  switchOnly = false,
  excludeWorkspaces,
  onOpen
}: WorkspaceSwitcherProps) {
  const [opened, setOpened] = useState<boolean>(false)
  const [createOpen, setCreateOpen] = useState<boolean>(false)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<WorkspaceNameError | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const { t } = useTranslation()

  const workspace = useWorkspaceStore.use.workspace()
  const workspaces = useWorkspaceStore.use.workspaces()
  const workspacesLoaded = useWorkspaceStore.use.workspacesLoaded()
  const setWorkspace = useWorkspaceStore.use.setWorkspace()
  const fetchWorkspaces = useWorkspaceStore.use.fetchWorkspaces()
  const createWorkspace = useWorkspaceStore.use.createWorkspace()

  // 列表与服务端保持一致：Popover 打开时拉取一次；创建成功后 store 内部已
  // 合并新项，这里再整体刷一次保证 documents 等字段是最新的。
  useEffect(() => {
    if (opened && !workspacesLoaded) {
      void fetchWorkspaces().catch((error) => {
        console.error('Failed to fetch workspaces:', error)
      })
    }
  }, [opened, workspacesLoaded, fetchWorkspaces])

  const handleSwitch = useCallback(
    (value: string) => {
      setWorkspace(value === DEFAULT_CASE_VALUE ? '' : value)
      setOpened(false)
    },
    [setWorkspace]
  )

  const handleOpenChange = useCallback((open: boolean) => {
    setOpened(open)
    if (open) onOpen?.()
  }, [onOpen])

  const openCreate = useCallback(() => {
    setName('')
    setNameError(null)
    setCreateOpen(true)
  }, [])

  const closeCreate = useCallback(() => {
    setCreateOpen(false)
    setSubmitting(false)
    setNameError(null)
  }, [])

  const submitCreate = useCallback(async () => {
    if (submitting) return // 防重复提交：按钮已 disabled，这里再兜一层
    const trimmed = name.trim()
    const error = validateWorkspaceName(trimmed)
    if (error) {
      setNameError(error)
      return
    }
    setSubmitting(true)
    try {
      const response = await createWorkspace(trimmed)
      toast.success(
        response.created
          ? t('settings.workspaceCreated', { name: response.workspace })
          : t('settings.workspaceExists', { name: response.workspace })
      )
      closeCreate()
      void fetchWorkspaces().catch((error) => {
        console.error('Failed to refresh workspace list:', error)
      })
    } catch (error) {
      console.error('Failed to create workspace:', error)
      toast.error(t('settings.workspaceCreateFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [submitting, name, createWorkspace, fetchWorkspaces, closeCreate, t])

  const errorText =
    nameError === 'empty'
      ? t('settings.workspaceNameRequired')
      : nameError === 'invalid'
        ? t('settings.workspaceInvalidName')
        : ''

  const visibleWorkspaces = filterSwitchableWorkspaces(workspaces, excludeWorkspaces)

  return (
    <Popover open={opened} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button
            variant="ghost"
            size="icon"
            side="bottom"
            tooltip={t('header.workspace')}
            // A tooltip is only a description, never the accessible name — an
            // icon-only button needs the explicit aria-label.
            aria-label={t('header.workspace')}
            id={id}
            // 36px visual size; the ::after overlay widens the TOUCH target to
            // 44px (PRD: primary touch targets ≥44px) without moving layout.
            className={cn(
              'relative h-9 w-9 after:absolute after:-inset-1 after:content-[\'\']',
              className
            )}
          >
            <PlusIcon className="h-5 w-5" aria-hidden="true" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-56">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">{t('header.workspace')}</span>
            {!switchOnly && (
              <Button
                variant="ghost"
                size="sm"
                onClick={openCreate}
                disabled={submitting}
                aria-label={t('header.createWorkspace')}
              >
                <PlusIcon className="h-4 w-4" aria-hidden="true" />
                {t('header.createWorkspace')}
              </Button>
            )}
          </div>

          <Select value={workspace || DEFAULT_CASE_VALUE} onValueChange={handleSwitch}>
            <SelectTrigger>
              {/* Explicit children keep the label visible when the selected
                  case is excluded from the list (e.g. an archived case). */}
              <SelectValue>{workspace || t('header.workspaceDefault')}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {visibleWorkspaces.map((entry) => (
                <SelectItem
                  key={entry.workspace || DEFAULT_CASE_VALUE}
                  value={entry.workspace || DEFAULT_CASE_VALUE}
                >
                  {entry.workspace || t('header.workspaceDefault')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </PopoverContent>

      {/* 创建表单：在 Popover 之外渲染 Dialog，避免弹层层级问题。
          switchOnly 的下拉框只用于切换案件，连创建表单都不挂载。 */}
      {!switchOnly && (
        <Dialog open={createOpen} onOpenChange={(open) => { if (!submitting) setCreateOpen(open) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('header.createWorkspace')}</DialogTitle>
              <DialogDescription>{t('settings.workspaceDescription')}</DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-2">
              <label htmlFor="workspace-name" className="text-sm font-medium">
                {t('settings.workspaceName')}
              </label>
              <Input
                id="workspace-name"
                value={name}
                maxLength={NAME_MAX_LENGTH}
                placeholder={t('settings.workspaceNamePlaceholder')}
                onChange={(event) => {
                  setName(event.target.value)
                  if (nameError) setNameError(null)
                }}
                disabled={submitting}
                aria-invalid={nameError !== null}
              />
              {nameError && (
                <p role="alert" className="text-xs text-red-500">
                  {errorText}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={closeCreate} disabled={submitting}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void submitCreate()} disabled={submitting}>
                {t('common.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Popover>
  )
}
