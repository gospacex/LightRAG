import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  BoxesIcon,
  FileTextIcon,
  KanbanSquareIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  SearchIcon,
  SettingsIcon
} from 'lucide-react'
import ErrorBoundary from '@/components/ErrorBoundary'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/Tooltip'
import TouchDescriptionPopover from '@/components/ui/TouchDescriptionPopover'
import { useAuthStore } from '@/stores/state'
import { getAuthStatus } from '@/api/lightrag'
import { fetchUICustomization, type UICustomizationBrand } from '@/api/customization'
import {
  markVersionCheckedFromLogin,
  wasVersionCheckedThisPageLoad
} from '@/lib/versionCheckCache'
import { activateSessionFromAuthStatus } from './authBootstrap'
import { entryHomeHref } from '@/lib/pathPrefix'
import WorkspaceSwitcher from '@/components/workspace/WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'

/** The board shell's own name — the last link of the brand chain (the
 * prototype's product), used only when neither the customization bundle
 * nor the deployment title names one. */
const BOARD_BRAND = '律智通'

interface BoardModule {
  path: string
  labelKey: string
  titleKey: string
  subtitleKey: string
  icon: typeof KanbanSquareIcon
}

const BOARD_MODULES: readonly BoardModule[] = [
  {
    path: '/',
    labelKey: 'board.nav.board',
    titleKey: 'board.title.board',
    subtitleKey: 'board.subtitle.board',
    icon: LayoutDashboardIcon
  },
  {
    path: '/source',
    labelKey: 'board.nav.source',
    titleKey: 'board.title.source',
    subtitleKey: 'board.subtitle.source',
    icon: FileTextIcon
  },
  {
    path: '/graph',
    labelKey: 'board.nav.graph',
    titleKey: 'board.title.graph',
    subtitleKey: 'board.subtitle.graph',
    icon: NetworkIcon
  },
  {
    path: '/ontology',
    labelKey: 'board.nav.ontology',
    titleKey: 'board.title.ontology',
    subtitleKey: 'board.subtitle.ontology',
    icon: BoxesIcon
  },
  {
    // The 分析 (analysis) entry is the query view: case chat + timeline +
    // evidence progress + provenance-filtered /query (law-case-workbench).
    // The former case-detail page's content is folded into this module.
    path: '/analysis',
    labelKey: 'board.nav.analysis',
    titleKey: 'board.title.analysis',
    subtitleKey: 'board.subtitle.analysis',
    icon: SearchIcon
  },
  {
    path: '/settings',
    labelKey: 'board.nav.settings',
    titleKey: 'board.title.settings',
    subtitleKey: 'board.subtitle.settings',
    icon: SettingsIcon
  }
]

/**
 * GET /ui/customization for the board shell's brand row; null when the request
 * fails, so the title chain below falls back to the deployment title from
 * /auth-status. Module level so the effect never reaches a setState
 * synchronously (the react-hooks set-state-in-effect rule).
 */
const fetchCustomizationBrand = async (): Promise<UICustomizationBrand | null> => {
  try {
    return (await fetchUICustomization(null)).brand
  } catch (error) {
    console.error('Failed to load the board brand:', error)
    return null
  }
}

/**
 * The workspace entry's app shell (the legal-tech board layout): a sidebar
 * (brand, current-case selector, module nav, session status) and a top bar
 * (active module title/subtitle) around an <Outlet> of route-level pages.
 *
 * The version-check / session-reconciliation bootstrap is kept from the
 * shell's previous single-page form: it is the entry's one-time server
 * handshake, independent of which page is open.
 */
export default function WorkspaceApp() {
  const { t } = useTranslation()
  const { isGuestMode, username, webuiTitle, webuiDescription } = useAuthStore()
  const [initializing, setInitializing] = useState(true)
  const [brand, setBrand] = useState<UICustomizationBrand | null>(null)
  const location = useLocation()
  const versionCheckRef = useRef(false)

  const workspaces = useWorkspaceStore.use.workspaces()
  const fetchWorkspaces = useWorkspaceStore.use.fetchWorkspaces()

  // Refresh version/title info once, and reconcile the session with what the
  // server reports (mirrors the admin shell, minus the auto-login for
  // UNAUTHENTICATED visitors: on this entry the first way in is always the
  // welcome page's explicit action).
  useEffect(() => {
    const checkVersion = async () => {
      if (versionCheckRef.current) return
      versionCheckRef.current = true

      // Skip only the request the login/welcome page just made in THIS page
      // load. A reload must reconcile again — the server's auth mode can have
      // changed under a still-valid stored token.
      if (wasVersionCheckedThisPageLoad()) {
        setInitializing(false)
        return
      }

      try {
        const token = localStorage.getItem('LIGHTRAG-API-TOKEN')
        const status = await getAuthStatus()
        // Reconciliation (including the stale-token replacement an
        // auth-disabled server requires) lives in authBootstrap.
        activateSessionFromAuthStatus(status, token)
        markVersionCheckedFromLogin()
      } catch (error) {
        console.error('Failed to get version info:', error)
      } finally {
        setInitializing(false)
      }
    }

    checkVersion()
    // The case list backs the board's badge and the sidebar selector; it is
    // not needed to render the shell, so it only feeds the UI.
    void fetchWorkspaces().catch((error) => {
      console.error('Failed to fetch workspaces:', error)
    })
    // The brand row prefers the /ui/customization title; the shell renders
    // the deployment title from /auth-status immediately, so this optional
    // fetch only upgrades the text when it lands (never gates the shell).
    void fetchCustomizationBrand()
      .then((brand) => {
        if (brand) setBrand(brand)
      })
      .catch((error) => {
        console.error('Failed to resolve the board brand:', error)
      })
  }, [fetchWorkspaces])

  const activeModule = useMemo(
    () => BOARD_MODULES.find((module) => module.path === location.pathname) ?? BOARD_MODULES[0],
    [location.pathname]
  )

  if (initializing) {
    return (
      <div className="flex h-dvh w-screen items-center justify-center">
        <div
          className="border-primary size-8 animate-spin rounded-full border-4 border-t-transparent"
          role="status"
          aria-label="Loading"
        />
      </div>
    )
  }

  const ActiveIcon = activeModule.icon

  return (
    <div
      className="flex h-dvh w-screen overflow-hidden"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
        paddingBottom: 'env(safe-area-inset-bottom)'
      }}
    >
      {/* Document-relative brand link: resolves to THIS entry's own root
          under any proxy prefix — never to /webui, and never to the admin
          index.html that the dev server answers `/` with. This header sits
          OUTSIDE the aside so it keeps the banner landmark (a header nested
          in aside is not one). */}
      <header className="flex w-60 shrink-0 items-center gap-2 border-b border-sidebar-border bg-sidebar px-4 py-3 md:w-64">
        {/* One-line brand row (prototype: logo box + single-line title).
            The customization bundle's title outranks the /auth-status
            deployment title, which outranks the board's own name; the
            description is tooltip-only, never a second line. */}
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <a href={entryHomeHref(window.location.pathname)} className="flex min-w-0 shrink-0 items-center gap-2">
                <KanbanSquareIcon className="size-5 text-primary" aria-hidden="true" />
                <span className="truncate text-sm font-bold leading-tight">
                  {brand?.title || webuiTitle || BOARD_BRAND}
                </span>
              </a>
            </TooltipTrigger>
            {webuiDescription && (
              <TooltipContent side="bottom">{webuiDescription}</TooltipContent>
            )}
          </Tooltip>
        </TooltipProvider>
        <TouchDescriptionPopover description={webuiDescription} />
      </header>

      <aside className="flex w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:w-64">
        <div className="border-b border-sidebar-border px-3 py-3">
          <label htmlFor="current-case-select" className="mb-1 block text-xs text-muted-foreground">
            {t('board.currentCase')}
          </label>
          <WorkspaceSwitcher id="current-case-select" />
        </div>

        <nav className="flex grow flex-col gap-0.5 overflow-y-auto p-2" aria-label={t('board.shell.nav')}>
          {BOARD_MODULES.map((module) => {
            const Icon = module.icon
            const isActive = module.path === activeModule.path
            return (
              <Link
                key={module.path}
                to={module.path}
                className={[
                  'flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors',
                  isActive
                    ? 'bg-primary text-primary-foreground'
                    : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                ].join(' ')}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t(module.labelKey)}</span>
                {module.path === '/' && workspaces.length > 0 && (
                  <span
                    className={[
                      'ml-auto rounded-full px-1.5 py-0.5 text-xs',
                      isActive
                        ? 'bg-primary-foreground/20 text-primary-foreground'
                        : 'bg-sidebar-accent text-muted-foreground'
                    ].join(' ')}
                  >
                    {workspaces.length}
                  </span>
                )}
              </Link>
            )
          })}
        </nav>

        <div className="flex items-center gap-2 border-t border-sidebar-border px-3 py-2 text-xs text-muted-foreground">
          {isGuestMode ? (
            <span>{t('login.guestMode', 'Guest Mode')}</span>
          ) : (
            <span className="truncate">{username || t('board.shell.signedIn')}</span>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 w-full shrink-0 items-center border-b border-border bg-card/60 px-4 backdrop-blur">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-sm font-semibold">
              <ActiveIcon className="size-4 text-primary" aria-hidden="true" />
              <span className="truncate">{t(activeModule.titleKey)}</span>
            </h1>
            <p className="truncate text-xs text-muted-foreground">{t(activeModule.subtitleKey)}</p>
          </div>
        </div>

        <main className="min-h-0 grow overflow-auto">
          <ErrorBoundary>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <div
                    className="border-primary size-8 animate-spin rounded-full border-4 border-t-transparent"
                    role="status"
                    aria-label="Loading"
                  />
                </div>
              }
            >
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  )
}
