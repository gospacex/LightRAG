import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DatabaseIcon,
  KeyRoundIcon,
  Loader2Icon,
  PencilIcon,
  PlugIcon,
  RefreshCwIcon,
  SaveIcon,
  ServerCogIcon,
  UsersIcon,
  XIcon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  getConfig,
  resetConfig,
  saveConfig,
  testConnection,
  type ConfigGroup,
  type ConnectionTestResponse
} from '@/api/lightrag'
import { MembersTab } from './SettingsMembersTab'
import { PermissionsTab } from './SettingsPermissionsTab'
import { DataSourcesTab } from './SettingsDataSourcesTab'

type SettingsTab = 'llm' | 'sources' | 'members' | 'permissions'

/**
 * The workspace entry's deployment configuration (GET /config). Null when the
 * request fails. Module level so the effect below never reaches a setState
 * synchronously (the react-hooks set-state-in-effect rule).
 */
const fetchConfig = async (): Promise<ConfigGroup[] | null> => {
  try {
    // The integrations group has its own tab (DataSourcesTab); the LLM view
    // shows the server-side model configuration only.
    return (await getConfig()).groups.filter((group) => group.group !== 'integrations')
  } catch (error) {
    console.error('Failed to load the deployment configuration:', error)
    return null
  }
}


/**
 * 设置 (W3 / item 50): three sub-pages under one shell (the 案件 option tab was removed
 * per owner's 2026-12-19 instruction; case management lives on the board's
 * header switcher + 新建案件 button already).
 *
 * - LLM: the deployment's configuration (GET /config), read-only until the
 *   operator presses 编辑. In edit mode the fields become inputs; 保存 writes
 *   only the changed keys through POST /config/save (an atomic .env write,
 *   no hot-reload), and 连接测试 probes the running instance's LLM and
 *   Embedding bindings. Saving never claims the probe reflects unsaved or
 *   not-yet-restarted values — the UI states the restart requirement.
 * - Members: GET /users list + POST /users create + PUT /users/{id} update.
 *   The backend rejects an unknown role with 400 and an unknown id with 404;
 *   both surface as the server's own detail message.
 * - Permissions: GET /permissions matrix + PUT /permissions save. Roles and
 *   features come from the endpoint itself — the UI never invents vocabulary.
 */
export default function SettingsPage() {
  const { t } = useTranslation()
  const [tab, setTab] = useState<SettingsTab>('llm')

  const tabs: { id: SettingsTab; labelKey: string; icon: typeof ServerCogIcon }[] = [
    { id: 'llm', labelKey: 'board.settings.tabs.llm', icon: ServerCogIcon },
    { id: 'sources', labelKey: 'board.settings.tabs.sources', icon: DatabaseIcon },
    { id: 'members', labelKey: 'board.settings.tabs.members', icon: UsersIcon },
    { id: 'permissions', labelKey: 'board.settings.tabs.permissions', icon: KeyRoundIcon }
  ]

  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex flex-wrap gap-1 rounded-xl border border-border bg-card p-1" role="tablist">
        {tabs.map(({ id, labelKey, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={[
              'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors',
              tab === id
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
            ].join(' ')}
          >
            <Icon className="size-4" aria-hidden="true" />
            {t(labelKey)}
          </button>
        ))}
      </div>

      <div className="min-h-0 grow">
        {tab === 'llm' ? <LlmSettings /> : null}
        {tab === 'sources' ? <DataSourcesTab /> : null}
        {tab === 'members' ? <MembersTab /> : null}
        {tab === 'permissions' ? <PermissionsTab /> : null}
      </div>
    </div>
  )
}

/** One probe result row inside the connectivity results panel. */
function ProbeResult({
  title,
  result,
  showDimensions
}: {
  title: string
  result: ConnectionTestResponse['llm']
  showDimensions?: boolean
}) {
  const { t } = useTranslation()
  const label = result.connected
    ? [t('board.settings.test.connected'), 'text-emerald-600 dark:text-emerald-400']
    : [t('board.settings.test.notConnected'), 'text-destructive']

  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-secondary/40 p-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span
          className={[
            'rounded-full border px-2 py-0.5 text-xs',
            result.connected
              ? 'border-emerald-600/40 bg-emerald-600/10'
              : 'border-destructive/40 bg-destructive/10'
          ].join(' ')}
          role="status"
        >
          {label}
        </span>
      </div>
      <dl className="grid gap-x-6 gap-y-1 font-mono text-xs">
        <div className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2 sm:py-0.5">
          <dt className="text-muted-foreground">{t('board.settings.test.model')}</dt>
          <dd className="truncate">{result.model || '—'}</dd>
        </div>
        <div className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2 sm:py-0.5">
          <dt className="text-muted-foreground">{t('board.settings.test.latency')}</dt>
          <dd>{result.connected ? `${result.latency_ms} ms` : '—'}</dd>
        </div>
        {showDimensions ? (
          <div className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2 sm:py-0.5">
            <dt className="text-muted-foreground">{t('board.settings.test.dimensions')}</dt>
            <dd>{result.dimensions ? `${result.dimensions}` : '—'}</dd>
          </div>
        ) : null}
        {!result.connected && result.error ? (
          <p className="text-destructive">{result.error}</p>
        ) : null}
      </dl>
    </div>
  )
}

/** The deployment's configuration: read-only by default, editable on demand. */
function LlmSettings() {
  const { t } = useTranslation()
  const [groups, setGroups] = useState<ConfigGroup[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testFailed, setTestFailed] = useState(false)
  const [probe, setProbe] = useState<ConnectionTestResponse | null>(null)

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const [savedKeys, setSavedKeys] = useState<string[]>([])
  const [savingAll, setSavingAll] = useState(false)
  const [resetting, setResetting] = useState(false)

  const load = useCallback((): void => {
    void fetchConfig()
      .then((loaded) => {
        if (loaded === null) {
          setLoadFailed(true)
          return
        }
        setGroups(loaded)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load the configuration:', error)
        setLoadFailed(true)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const runTest = useCallback(async (): Promise<void> => {
    setTesting(true)
    setTestFailed(false)
    try {
      setProbe(await testConnection())
    } catch (error) {
      console.error('Failed to run the connectivity test:', error)
      setTestFailed(true)
    } finally {
      setTesting(false)
    }
  }, [])

  const startEdit = useCallback((): void => {
    if (!groups) return
    const next: Record<string, string> = {}
    for (const group of groups) {
      for (const field of group.fields) next[field.key] = field.value
    }
    setDraft(next)
    setEditing(true)
    setSaved(false)
    setSaveFailed(false)
  }, [groups])

  const cancelEdit = useCallback((): void => {
    setEditing(false)
    setDraft({})
    setSaveFailed(false)
  }, [])

  /** Save through the always-visible form: current .env values are written back
   *  as-is (an atomic merge that leaves untouched keys alone) and the response
   *  echoes restart_required plus the updated keys. */
  const saveAll = useCallback(async (): Promise<void> => {
    if (!groups) return
    const current: Record<string, string> = {}
    for (const group of groups) {
      for (const field of group.fields) current[field.key] = field.value
    }
    setSavingAll(true)
    setSaveFailed(false)
    try {
      const response = await saveConfig(current)
      load()
      setSaved(true)
      setSavedKeys(response.updated_keys)
    } catch (error) {
      console.error('Failed to save the configuration:', error)
      setSaveFailed(true)
    } finally {
      setSavingAll(false)
    }
  }, [groups, load])

  const resetToDefaults = useCallback(async (): Promise<void> => {
    setResetting(true)
    setSaveFailed(false)
    setSaved(false)
    try {
      const response = await resetConfig()
      load()
      setSaved(true)
      setSavedKeys(response.updated_keys)
    } catch (error) {
      console.error('Failed to reset the configuration:', error)
      setSaveFailed(true)
    } finally {
      setResetting(false)
    }
  }, [load])

  /** Only changed keys are written in edit mode: /config/save merges into .env
   *  atomically and never rewrites unrelated lines or comments. */
  const saveEdit = useCallback(async (): Promise<void> => {
    if (!groups) return
    const original: Record<string, string> = {}
    for (const group of groups) {
      for (const field of group.fields) original[field.key] = field.value
    }
    const changed: Record<string, string> = {}
    for (const [key, value] of Object.entries(draft)) {
      if (value !== original[key]) changed[key] = value
    }
    if (Object.keys(changed).length === 0) {
      cancelEdit()
      return
    }
    setSaving(true)
    setSaveFailed(false)
    try {
      const response = await saveConfig(changed)
      cancelEdit()
      setSaved(true)
      setSavedKeys(response.updated_keys)
    } catch (error) {
      console.error('Failed to save the configuration:', error)
      setSaveFailed(true)
    } finally {
      setSaving(false)
    }
  }, [groups, draft, cancelEdit])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.llm.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={load}>
          {t('board.settings.llm.retry')}
        </Button>
      </div>
    )
  }

  if (!groups) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 overflow-auto">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {editing
              ? t('board.settings.llm.editDescription')
              : t('board.settings.llm.configDescription')}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {editing ? (
              <>
                <Button size="sm" variant="outline" onClick={cancelEdit} disabled={saving}>
                  <XIcon className="size-4" aria-hidden="true" />
                  {t('board.settings.llm.cancel')}
                </Button>
                <Button size="sm" onClick={() => void saveEdit()} disabled={saving}>
                  {saving ? (
                    <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <SaveIcon className="size-4" aria-hidden="true" />
                  )}
                  {saving ? t('board.settings.llm.saving') : t('board.settings.llm.save')}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={startEdit}>
                  <PencilIcon className="size-4" aria-hidden="true" />
                  {t('board.settings.llm.edit')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void saveAll()}
                  disabled={savingAll || editing}
                  title={t('board.settings.llm.saveTitle')}
                >
                  {savingAll ? (
                    <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <SaveIcon className="size-4" aria-hidden="true" />
                  )}
                  {savingAll ? t('board.settings.llm.saving') : t('board.settings.llm.saveForm')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void (window.confirm(t('board.settings.reset.confirm'))
                      ? resetToDefaults()
                      : Promise.resolve())
                  }
                  disabled={resetting || editing}
                  title={t('board.settings.reset.title')}
                >
                  {resetting ? (
                    <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCwIcon className="size-4" aria-hidden="true" />
                  )}
                  {resetting ? t('board.settings.llm.saving') : t('board.settings.reset.action')}
                </Button>
              </>
            )}
            <Button size="sm" variant="outline" onClick={() => void runTest()} disabled={testing}>
              {testing ? (
                <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <PlugIcon className="size-4" aria-hidden="true" />
              )}
              {testing ? t('board.settings.test.testing') : t('board.settings.test.run')}
            </Button>
          </div>
        </div>
        {saved ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400" role="status">
            {t('board.settings.llm.saved')}
            {savedKeys.length > 0
              ? ` ${t('board.settings.llm.updatedKeys', { keys: savedKeys.join(', ') })}`
              : ''}
          </p>
        ) : null}
        {saveFailed ? (
          <p className="text-xs text-destructive" role="alert">
            {t('board.settings.llm.saveFailed')}
          </p>
        ) : null}
      </div>

      {probe ? (
        <div className="flex flex-col gap-3">
          {testFailed ? (
            <p className="text-sm text-destructive" role="alert">
              {t('board.settings.test.failed')}
            </p>
          ) : null}
          <ProbeResult title={t('board.settings.test.llm')} result={probe.llm} />
          <ProbeResult
            title={t('board.settings.test.embedding')}
            result={probe.embedding}
            showDimensions
          />
        </div>
      ) : testFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.settings.test.failed')}
        </p>
      ) : null}

      {groups.map((group) => (
        <div key={group.group} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
          <p className="text-sm font-medium">{t(`board.settings.groups.${group.group}`)}</p>
          <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {group.fields.map((field) => (
              <div
                key={field.key}
                className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1.4fr)] sm:gap-2 sm:py-1"
              >
                <dt className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={field.key}>
                  {field.key}
                </dt>
                {editing ? (
                  <dd className="min-w-0">
                    <Input
                      aria-label={field.key}
                      value={draft[field.key] ?? ''}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      className="h-7 font-mono text-xs"
                    />
                  </dd>
                ) : (
                  <dd className="min-w-0 truncate font-mono text-xs">{field.value || '—'}</dd>
                )}
                <dd className="min-w-0 truncate font-mono text-[10px] text-muted-foreground/70">
                  {t('board.settings.llm.default')}: {field.default || '—'}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  )
}
