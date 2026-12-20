import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2Icon, SaveIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getPermissions,
  savePermissions,
  type PermissionsResponse
} from '@/api/lightrag'
import { serverDetail } from './settingsShared'

/** GET /permissions matrix + PUT /permissions save. Roles and features come
 *  from the endpoint; saving sends the edited cells only and echoes them back. */
export function PermissionsTab() {
  const { t } = useTranslation()
  const [data, setData] = useState<PermissionsResponse | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [matrix, setMatrix] = useState<Record<string, Record<string, boolean>>>({})
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = useCallback((): void => {
    void getPermissions()
      .then((loaded) => {
        setData(loaded)
        setMatrix(loaded.permissions)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load the permissions matrix:', error)
        setLoadFailed(true)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const toggle = useCallback(
    (role: string, feature: string, value: boolean): void => {
      setMatrix((prev) => ({
        ...prev,
        [role]: { ...prev[role], [feature]: !value }
      }))
    },
    []
  )

  const submitSave = useCallback(async (): Promise<void> => {
    if (!data) return
    setSaving(true)
    setSaveFailed(null)
    setSaved(false)
    try {
      const response = await savePermissions(matrix)
      setMatrix(response.permissions)
      setSaved(true)
    } catch (error) {
      console.error('Failed to save the permissions matrix:', error)
      setSaveFailed(serverDetail(error) ?? t('board.settings.permissions.saveFailed'))
    } finally {
      setSaving(false)
    }
  }, [data, matrix, t])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.permissions.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={load}>
          {t('board.settings.members.retry')}
        </Button>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const { roles, features } = data

  return (
    <div className="flex flex-col gap-4 overflow-auto">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t('board.settings.permissions.description')}
            <span aria-hidden="true">·</span> {t('board.settings.permissions.formLabel')}
          </p>
          <Button size="sm" onClick={() => void submitSave()} disabled={saving}>
            {saving ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <SaveIcon className="size-4" aria-hidden="true" />
            )}
            {saving
              ? t('board.settings.permissions.saving')
              : t('board.settings.permissions.save')}
          </Button>
        </div>
        {saved ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400" role="status">
            {t('board.settings.permissions.saved')}
          </p>
        ) : null}
        {saveFailed ? (
          <p className="text-xs text-destructive" role="alert">
            {saveFailed}
          </p>
        ) : null}
      </div>

      <div className="overflow-auto rounded-xl border border-border bg-card p-3">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th>{t('board.settings.permissions.role')}</th>
              {features.map((feature) => (
                <th key={feature} className="px-2 text-center">
                  {feature}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {roles.map((role) => (
              <tr key={role} className="border-b border-border">
                <td>{role}</td>
                {features.map((feature) => {
                  const value = matrix[role]?.[feature] ?? false
                  return (
                    <td key={feature} className="px-2 text-center">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={value}
                        aria-label={`${t('board.settings.toggle')}: ${role} / ${feature}`}
                        onClick={() => toggle(role, feature, value)}
                        className={[
                          'flex size-6 items-center rounded-full border transition-colors',
                          value
                            ? 'border-emerald-600 bg-emerald-600'
                            : 'border-border bg-secondary'
                        ].join(' ')}
                      >
                        <span
                          className={[
                            'size-3 rounded-full transition-transform',
                            value ? 'translate-x-0 bg-card' : 'translate-x-6 bg-muted-foreground/60'
                          ].join(' ')}
                        />
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
