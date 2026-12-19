import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  KeyRoundIcon,
  Loader2Icon,
  ServerCogIcon,
  UserRoundIcon,
  UsersIcon,
  RefreshCwIcon,
  SaveIcon,
  ZapIcon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getConfig,
  saveConfig,
  resetConfig,
  testConnection,
  getUsers,
  createUser,
  getPermissions,
  updatePermissions,
  type ConfigResponse,
  type MemberResponse,
  type PermissionsResponse
} from '@/api/lightrag'

type SettingsTab = 'llm' | 'members' | 'permissions'

/** Module-level fetches so effects never call setState synchronously. */
const fetchConfig = async (): Promise<ConfigResponse> => getConfig()
const fetchUsers = async (): Promise<MemberResponse[]> => getUsers()
const fetchPermissions = async (): Promise<PermissionsResponse> => getPermissions()

export default function SettingsPage() {
  const { t } = useTranslation()
  const [tab, setTab] = useState<SettingsTab>('llm')

  const tabs: { id: SettingsTab; labelKey: string; icon: typeof ServerCogIcon }[] = [
    { id: 'llm', labelKey: 'board.settings.tabs.llm', icon: ServerCogIcon },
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
        {tab === 'members' ? <MembersSettings /> : null}
        {tab === 'permissions' ? <PermissionsSettings /> : null}
      </div>
    </div>
  )
}

/** LLM config: display (GET /config) + test + save (POST /config/save). */
function LlmSettings() {
  const { t } = useTranslation()
  const [config, setConfig] = useState<ConfigResponse | null>(null)
  const [editing, setEditing] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [restartHint, setRestartHint] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<{ llm: Record<string, any>; embedding: Record<string, any> } | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchConfig()
      .then((data) => {
        if (cancelled) return
        setConfig(data)
        const edits: Record<string, string> = {}
        data.groups.forEach((g) => g.fields.forEach((f) => { edits[f.key] = f.value }))
        setEditing(edits)
        setLoadFailed(false)
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('Failed to load config:', error)
          setLoadFailed(true)
        }
      })
    return () => { cancelled = true }
  }, [])

  const reload = useCallback((): void => {
    void fetchConfig()
      .then((data) => {
        setConfig(data)
        const edits: Record<string, string> = {}
        data.groups.forEach((g) => g.fields.forEach((f) => { edits[f.key] = f.value }))
        setEditing(edits)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load config:', error)
        setLoadFailed(true)
      })
  }, [])

  const handleTest = async () => {
    setTesting(true)
    try {
      const result = await testConnection()
      setTestResult(result)
    } catch (error) {
      console.error('Connection test failed:', error)
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await saveConfig(editing)
      if (res.restart_required) setRestartHint(res.message)
    } catch (error) {
      console.error('Config save failed:', error)
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    setResetting(true)
    try {
      const res = await resetConfig()
      // No hot-reload: show the restart hint and re-read .env-backed fields.
      setRestartHint(res.message)
      reload()
    } catch (error) {
      console.error('Config reset failed:', error)
    } finally {
      setResetting(false)
    }
  }

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.llm.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={reload}>
          {t('board.settings.llm.retry')}
        </Button>
      </div>
    )
  }

  if (!config) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{t('board.settings.llm.description')}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void handleTest()} disabled={testing}>
            {testing ? <Loader2Icon className="size-4 animate-spin" /> : <ZapIcon className="size-4" />}
            {t('board.settings.llm.testConnection')}
          </Button>
          <Button size="sm" variant="outline" onClick={reload}>
            <RefreshCwIcon className="size-4" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleReset()} disabled={resetting}>
            {resetting ? <Loader2Icon className="size-4 animate-spin" /> : <RefreshCwIcon className="size-4" />}
            {t('board.settings.llm.reset')}
          </Button>
          <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Loader2Icon className="size-4 animate-spin" /> : <SaveIcon className="size-4" />}
            {t('board.settings.llm.save')}
          </Button>
        </div>
      </div>

      {restartHint && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {restartHint}
        </div>
      )}

      {testResult && (
        <div className="rounded-lg border border-border bg-card p-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">LLM:</span>
            <span className={testResult.llm.connected ? 'text-green-500' : 'text-destructive'}>
              {testResult.llm.connected ? 'OK' : 'FAIL'}
            </span>
            {testResult.llm.connected && (
              <span className="text-xs text-muted-foreground">
                {testResult.llm.latency_ms}ms · {testResult.llm.model}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Embedding:</span>
            <span className={testResult.embedding.connected ? 'text-green-500' : 'text-destructive'}>
              {testResult.embedding.connected ? 'OK' : 'FAIL'}
            </span>
            {testResult.embedding.connected && (
              <span className="text-xs text-muted-foreground">
                {testResult.embedding.latency_ms}ms · {testResult.embedding.model} · dim={testResult.embedding.dimensions}
              </span>
            )}
          </div>
        </div>
      )}

      {config.groups.map((group) => (
        <div key={group.group} className="rounded-xl border border-border bg-card p-3">
          <h3 className="mb-2 text-sm font-medium capitalize">{group.group}</h3>
          <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {group.fields.map((field) => (
              <div key={field.key} className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2 sm:py-1">
                <dt className="text-sm text-muted-foreground">{field.key}</dt>
                <dd className="min-w-0">
                  <input
                    className="w-full rounded border border-border bg-background px-2 py-1 font-mono text-sm"
                    value={editing[field.key] ?? ''}
                    onChange={(e) => setEditing({ ...editing, [field.key]: e.target.value })}
                  />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  )
}

/** Members: user CRUD (GET/POST /users). */
function MembersSettings() {
  const { t } = useTranslation()
  const [members, setMembers] = useState<MemberResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newRole, setNewRole] = useState('主办律师')

  useEffect(() => {
    let cancelled = false
    void fetchUsers()
      .then((data) => { if (!cancelled) setMembers(data) })
      .catch((error) => { if (!cancelled) console.error('Failed to load members:', error) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const reload = useCallback((): void => {
    setLoading(true)
    void fetchUsers()
      .then((data) => setMembers(data))
      .catch((error) => console.error('Failed to load members:', error))
      .finally(() => setLoading(false))
  }, [])

  const handleCreate = async () => {
    if (!newName.trim() || !newEmail.trim()) return
    try {
      await createUser({ name: newName.trim(), email: newEmail.trim(), role: newRole })
      setNewName('')
      setNewEmail('')
      await reload()
    } catch (error) {
      console.error('Failed to create member:', error)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{t('board.settings.members.description')}</p>
        <Button size="sm" variant="outline" onClick={reload}>
          <RefreshCwIcon className="size-4" />
        </Button>
      </div>

      <div className="flex gap-2 rounded-xl border border-border bg-card p-3">
        <input
          className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
          placeholder={t('board.settings.members.name')}
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <input
          className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
          placeholder={t('board.settings.members.email')}
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
        />
        <select
          className="rounded border border-border bg-background px-2 py-1 text-sm"
          value={newRole}
          onChange={(e) => setNewRole(e.target.value)}
        >
          <option value="管理员">管理员</option>
          <option value="主办律师">主办律师</option>
          <option value="协办律师">协办律师</option>
        </select>
        <Button size="sm" onClick={() => void handleCreate()}>{t('board.settings.members.add')}</Button>
      </div>

      <div className="rounded-xl border border-border bg-card p-3">
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('board.settings.members.empty')}</p>
        ) : (
          <div className="space-y-2">
            {members.map((m) => (
              <div key={m.id} className="flex items-center gap-3 text-sm">
                <UserRoundIcon className="size-4 text-muted-foreground" />
                <span className="font-medium">{m.name}</span>
                <span className="text-muted-foreground">{m.email}</span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{m.role}</span>
                <span className="text-xs text-muted-foreground">{m.assigned_cases.length} cases</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Permissions: role × feature matrix (GET/PUT /permissions). */
function PermissionsSettings() {
  const { t } = useTranslation()
  const [perms, setPerms] = useState<PermissionsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchPermissions()
      .then((data) => { if (!cancelled) setPerms(data) })
      .catch((error) => { if (!cancelled) console.error('Failed to load permissions:', error) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const reload = useCallback((): void => {
    setLoading(true)
    void fetchPermissions()
      .then((data) => setPerms(data))
      .catch((error) => console.error('Failed to load permissions:', error))
      .finally(() => setLoading(false))
  }, [])

  const handleSave = async () => {
    if (!perms) return
    setSaving(true)
    try {
      await updatePermissions(perms.permissions)
    } catch (error) {
      console.error('Failed to save permissions:', error)
    } finally {
      setSaving(false)
    }
  }

  const toggle = (role: string, feature: string) => {
    if (!perms) return
    const newPerms = {
      ...perms.permissions,
      [role]: { ...perms.permissions[role], [feature]: !perms.permissions[role][feature] }
    }
    setPerms({ ...perms, permissions: newPerms })
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!perms) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.permissions.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={reload}>
          {t('board.settings.llm.retry')}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{t('board.settings.permissions.description')}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={reload}>
            <RefreshCwIcon className="size-4" />
          </Button>
          <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Loader2Icon className="size-4 animate-spin" /> : <SaveIcon className="size-4" />}
            {t('board.settings.llm.save')}
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card p-3">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="text-left text-muted-foreground">{t('board.settings.permissions.role')}</th>
              {perms.features.map((f) => (
                <th key={f} className="text-center text-xs text-muted-foreground">{f}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {perms.roles.map((role) => (
              <tr key={role} className="border-t border-border">
                <td className="py-2 font-medium">{role}</td>
                {perms.features.map((feature) => (
                  <td key={feature} className="text-center">
                    <input
                      type="checkbox"
                      checked={perms.permissions[role][feature]}
                      onChange={() => toggle(role, feature)}
                      className="size-4"
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
