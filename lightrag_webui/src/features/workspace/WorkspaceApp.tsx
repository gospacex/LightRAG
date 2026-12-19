import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  BoxesIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  NetworkIcon,
  ScaleIcon,
  SearchIcon,
  SettingsIcon
} from 'lucide-react'
import ErrorBoundary from '@/components/ErrorBoundary'
import { useAuthStore } from '@/stores/state'
import { getAuthStatus } from '@/api/lightrag'
import {
  markVersionCheckedFromLogin,
  wasVersionCheckedThisPageLoad
} from '@/lib/versionCheckCache'
import { activateSessionFromAuthStatus } from './authBootstrap'
import WorkspaceSwitcher from '@/components/workspace/WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'

/** Fixed product brand, matching the prototype's sidebar logo area. */
const BRAND_NAME = '律智通'

interface BoardModule {
  path: string
  labelKey: string
  titleKey: string
  subtitleKey: string
  icon: typeof LayoutDashboardIcon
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
    path: '/analysis',
    labelKey: 'board.nav.analysis',
    titleKey: 'board.title.analysis',
    subtitleKey: 'board.subtitle.analysis',
    icon: MessageSquareIcon
  },
  {
    path: '/search',
    labelKey: 'board.nav.search',
    titleKey: 'board.title.search',
    subtitleKey: 'board.subtitle.search',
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
 * The workspace entry's app shell (the legal-tech board layout, mirroring
 * view/index.html): a sidebar (brand, current-case selector, module nav,
 * bottom status) and a top bar (active module title/subtitle plus the current
 * case) around an <Outlet> of route-level pages.
 *
 * The version-check / session-reconciliation bootstrap is kept from the
 * shell's previous single-page form: it is the entry's one-time server
 * handshake, independent of which page is open.
 */
export default function WorkspaceApp() {
  const { t } = useTranslation()
  const { isGuestMode, username, coreVersion } = useAuthStore()
  const [initializing, setInitializing] = useState(true)
  const location = useLocation()
  const versionCheckRef = useRef(false)

  const workspaces = useWorkspaceStore.use.workspaces()
  const currentWorkspace = useWorkspaceStore.use.workspace()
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
  const totalDocuments = workspaces.reduce((sum, workspace) => sum + (workspace.documents ?? 0), 0)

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
      <aside className="flex w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:w-64">
        {/* Brand / logo area — top-left of the page, as in the prototype. */}
        <div className="flex items-center gap-2.5 border-b border-sidebar-border px-5 py-4">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <ScaleIcon className="size-[18px]" aria-hidden="true" />
          </div>
          <span className="text-lg font-semibold">{BRAND_NAME}</span>
        </div>

        {/* Current-case selector */}
        <div className="border-b border-sidebar-border px-4 py-3">
          <label
            htmlFor="current-case-select"
            className="mb-1.5 block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
          >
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

        {/* Bottom status */}
        <div className="flex items-center gap-2 border-t border-sidebar-border px-4 py-4 text-xs text-muted-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
          {isGuestMode ? (
            <span className="truncate">{t('login.guestMode', 'Guest Mode')}</span>
          ) : (
            <span className="truncate">{username || t('board.shell.signedIn')}</span>
          )}
          {coreVersion && <span className="ml-auto shrink-0">v{coreVersion}</span>}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar: module title on the left, current case / actions on the right */}
        <header className="flex h-14 w-full shrink-0 items-center justify-between gap-4 border-b border-border bg-card/60 px-6 backdrop-blur">
          <div className="flex min-w-0 items-center gap-3">
            <ActiveIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <h1 className="truncate text-base font-semibold">{t(activeModule.titleKey)}</h1>
            <span className="hidden truncate text-xs text-muted-foreground md:inline">
              {activeModule.path === '/'
                ? `${t('board.kanban.totalCases', { count: workspaces.length })} · ${t('board.kanban.totalDocuments', { count: totalDocuments })}`
                : t(activeModule.subtitleKey)}
            </span>
          </div>
          {currentWorkspace && (
            <div className="flex shrink-0 items-center gap-3">
              <span className="max-w-40 truncate rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">
                {currentWorkspace}
              </span>
            </div>
          )}
        </header>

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
