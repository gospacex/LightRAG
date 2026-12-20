import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EyeIcon, EyeOffIcon, Loader2Icon, PlugIcon, SaveIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  getConfig,
  saveConfig,
  testConnection,
  type ConnectionTestResponse
} from '@/api/lightrag'

/** The /config group this tab owns (config_routes.GROUP_INTEGRATIONS). */
const INTEGRATIONS_GROUP = 'integrations'

/** Fields whose value is a secret: shown masked until the user reveals it. */
const isSecret = (key: string): boolean => /API_KEY$/.test(key)

type Probe = NonNullable<ConnectionTestResponse['devnors']>

/**
 * 数据源 (integrations): the external services the workbench calls for the
 * analysis module. The fields are ordinary env keys listed in env.example, so
 * they are read through the native GET /config and written through
 * POST /config/save exactly like the LLM settings — no other endpoint.
 *
 * Two properties differ from the LLM settings and the page says so:
 * - the values are secrets: they are masked until revealed;
 * - these keys are read at call time, so a saved key takes effect without the
 *   server restart the LLM/embedding bindings need, and the connection test
 *   below therefore reflects the saved value.
 */
export function DataSourcesTab() {
  const { t } = useTranslation()
  const [fields, setFields] = useState<Record<string, string> | null>(null)
  const [order, setOrder] = useState<string[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [probe, setProbe] = useState<Probe | null | 'unconfigured'>(null)
  const [testFailed, setTestFailed] = useState(false)

  const load = useCallback((): void => {
    void getConfig()
      .then(({ groups }) => {
        const group = groups.find((item) => item.group === INTEGRATIONS_GROUP)
        const next: Record<string, string> = {}
        for (const field of group?.fields ?? []) next[field.key] = field.value
        setFields(next)
        setOrder((group?.fields ?? []).map((field) => field.key))
        setDraft(next)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load the data source configuration:', error)
        setLoadFailed(true)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** Only changed keys are written, so an untouched secret is never re-sent. */
  const save = useCallback(async (): Promise<void> => {
    if (!fields) return
    const changed: Record<string, string> = {}
    for (const key of order) {
      if ((draft[key] ?? '') !== (fields[key] ?? '')) changed[key] = draft[key] ?? ''
    }
    if (Object.keys(changed).length === 0) {
      setSaved(true)
      return
    }
    setSaving(true)
    setSaveFailed(null)
    setSaved(false)
    try {
      await saveConfig(changed)
      setSaved(true)
      setProbe(null)
      load()
    } catch (error) {
      console.error('Failed to save the data source configuration:', error)
      setSaveFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }, [draft, fields, load, order])

  const runTest = useCallback(async (): Promise<void> => {
    setTesting(true)
    setTestFailed(false)
    try {
      // Unsaved edits are not what the server can see: probe the saved state.
      const response = await testConnection()
      setProbe(response.devnors ?? 'unconfigured')
    } catch (error) {
      console.error('Failed to run the connectivity test:', error)
      setTestFailed(true)
    } finally {
      setTesting(false)
    }
  }, [])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.sources.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={load}>
          {t('board.settings.llm.retry')}
        </Button>
      </div>
    )
  }

  if (!fields) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const dirty = order.some((key) => (draft[key] ?? '') !== (fields[key] ?? ''))

  return (
    <div className="flex flex-col gap-4 overflow-auto">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
        <p className="text-xs text-muted-foreground">{t('board.settings.sources.description')}</p>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void save()} disabled={saving || !dirty}>
            {saving ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <SaveIcon className="size-4" aria-hidden="true" />
            )}
            {saving ? t('board.settings.llm.saving') : t('board.settings.llm.save')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void runTest()} disabled={testing}>
            {testing ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <PlugIcon className="size-4" aria-hidden="true" />
            )}
            {testing ? t('board.settings.test.testing') : t('board.settings.test.run')}
          </Button>
        </div>
        {saved && !dirty ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400" role="status">
            {t('board.settings.sources.saved')}
          </p>
        ) : null}
        {saveFailed && (
          <p className="text-xs text-destructive" role="alert">
            {t('board.settings.llm.saveFailed')} {saveFailed}
          </p>
        )}
        {dirty && (
          <p className="text-xs text-muted-foreground">{t('board.settings.sources.unsavedNote')}</p>
        )}
      </div>

      {probe !== null && (
        <div
          className="flex flex-col gap-1 rounded-lg border border-border bg-secondary/40 p-3"
          role="status"
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{t('board.settings.sources.devnors')}</span>
            <span
              className={[
                'rounded-full border px-2 py-0.5 text-xs',
                probe !== 'unconfigured' && probe.connected
                  ? 'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-destructive/40 bg-destructive/10 text-destructive'
              ].join(' ')}
            >
              {probe === 'unconfigured'
                ? t('board.settings.sources.probe.unconfigured')
                : probe.connected
                  ? t('board.settings.test.connected')
                  : t('board.settings.test.notConnected')}
            </span>
            {probe !== 'unconfigured' && probe.connected ? (
              <span className="text-xs text-muted-foreground">{probe.latency_ms} ms</span>
            ) : null}
          </div>
          {probe !== 'unconfigured' && !probe.connected && probe.error ? (
            <p className="font-mono text-xs text-muted-foreground">{probe.error}</p>
          ) : null}
          {probe !== 'unconfigured' && probe.connected ? (
            <p className="text-xs text-muted-foreground">{t('board.settings.sources.probe.noCharge')}</p>
          ) : null}
        </div>
      )}
      {testFailed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('board.settings.test.failed')}
        </p>
      ) : null}

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
        {order.map((key) => {
          const secret = isSecret(key)
          const show = revealed[key] ?? false
          return (
            <div key={key} className="grid gap-1">
              <label className="text-sm font-medium" htmlFor={`source-${key}`}>
                {t(`board.settings.sources.fields.${key}.label`)}
              </label>
              <p className="text-xs text-muted-foreground">
                {t(`board.settings.sources.fields.${key}.description`)}
              </p>
              <div className="flex items-center gap-2">
                <Input
                  id={`source-${key}`}
                  type={secret && !show ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  className="h-8 font-mono text-xs"
                  value={draft[key] ?? ''}
                  placeholder={secret ? '••••••••' : ''}
                  onChange={(event) => {
                    setSaved(false)
                    setDraft((prev) => ({ ...prev, [key]: event.target.value }))
                  }}
                />
                {secret && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 shrink-0 px-2"
                    aria-label={show ? t('board.settings.sources.hide') : t('board.settings.sources.reveal')}
                    aria-pressed={show}
                    onClick={() => setRevealed((prev) => ({ ...prev, [key]: !show }))}
                  >
                    {show ? (
                      <EyeOffIcon className="size-4" aria-hidden="true" />
                    ) : (
                      <EyeIcon className="size-4" aria-hidden="true" />
                    )}
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
