import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  KeyRoundIcon,
  Loader2Icon,
  ServerCogIcon,
  UserRoundIcon,
  UsersIcon
} from 'lucide-react'
import Button from '@/components/ui/Button'
import { fetchUICustomization, type UICustomization } from '@/api/customization'

type SettingsTab = 'llm' | 'members' | 'permissions'

/**
 * The deployment's UI customization (GET /ui/customization); null when the
 * request fails. Module level so the effect below never reaches a setState
 * synchronously (the react-hooks set-state-in-effect rule).
 */
const fetchCustomization = async (): Promise<UICustomization | null> => {
  try {
    return await fetchUICustomization(null)
  } catch (error) {
    console.error('Failed to load the UI customization:', error)
    return null
  }
}

/**
 * 设置 (W3): three sub-pages under one shell (the 案件 option tab was removed
 * per owner's 2026-12-19 instruction; case management lives on the board's
 * header switcher + 新建案件 button already).
 *
 * - LLM: the deployment's UI customization (GET /ui/customization) — customized
 *   flag, brand identity (title / description / logo), locale. Read-only by
 *   design: the WebUI never writes deployment branding.
 * - Members / permissions: explicit read-only shells — the backend does not
 *   model per-workspace membership or roles yet, so writing here would be a
 *   fiction; the badge says so instead of a form that pretends to work.
 */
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
        {tab === 'members' ? <ReadOnlyShell icon={UserRoundIcon} /> : null}
        {tab === 'permissions' ? <ReadOnlyShell icon={KeyRoundIcon} /> : null}
      </div>
    </div>
  )
}

/** The deployment's UI customization (GET /ui/customization), fetched once. */
function LlmSettings() {
  const { t } = useTranslation()
  const [customization, setCustomization] = useState<UICustomization | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchCustomization()
      .then((customization) => {
        if (!cancelled) {
          setCustomization(customization)
          setLoadFailed(customization === null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    await fetchCustomization()
      .then((customization) => {
        setCustomization(customization)
        setLoadFailed(customization === null)
      })
  }, [])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.llm.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('board.settings.llm.retry')}
        </Button>
      </div>
    )
  }

  if (!customization) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const { brand } = customization
  const rows: { labelKey: string; value: string }[] = [
    { labelKey: 'board.settings.llm.customized', value: String(customization.customized) },
    { labelKey: 'board.settings.llm.brandTitle', value: brand.title ?? '' },
    { labelKey: 'board.settings.llm.brandDescription', value: brand.description ?? '' },
    { labelKey: 'board.settings.llm.logoUrl', value: brand.logo_url ?? '' },
    { labelKey: 'board.settings.llm.locale', value: customization.locale ?? '' },
    { labelKey: 'board.settings.llm.requestedLocale', value: customization.requested_locale ?? '' },
    { labelKey: 'board.settings.llm.direction', value: customization.direction ?? '' }
  ]

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{t('board.settings.llm.description')}</p>
      {brand.logo_url && (
        <img
          src={brand.logo_url}
          alt={brand.logo_alt || brand.title || 'logo'}
          className="h-12 w-auto self-start"
        />
      )}
      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {rows.map((row) => (
          <div key={row.labelKey} className="contents sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:gap-2 sm:py-1">
            <dt className="text-sm text-muted-foreground">{t(row.labelKey)}</dt>
            <dd className="min-w-0 truncate font-mono text-sm">{row.value || '—'}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** Members / permissions shells: no backend model yet, so the page says so. */
function ReadOnlyShell({ icon: Icon }: { icon: typeof UserRoundIcon }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
      <Icon className="size-8 text-muted-foreground/40" aria-hidden="true" />
      <div className="flex items-center gap-2">
        <span
          className="rounded-full border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground"
          role="status"
        >
          {t('board.settings.readOnly')}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{t('board.settings.readOnlyDescription')}</p>
    </div>
  )
}
