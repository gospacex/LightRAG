import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  BoxesIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  NetworkIcon,
  ScaleIcon,
  SettingsIcon
} from 'lucide-react'
import ErrorBoundary from '@/components/ErrorBoundary'
import { useAuthStore } from '@/stores/state'
import { getAuthStatus, getCases } from '@/api/lightrag'
import {
  markVersionCheckedFromLogin,
  wasVersionCheckedThisPageLoad
} from '@/lib/versionCheckCache'
import { activateSessionFromAuthStatus } from './authBootstrap'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import WorkspaceSwitcher from '@/components/workspace/WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'
import { archivedCaseKeys } from './caseLaneOverrides'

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
    // The former 检索 module is now the single 分析 entry: the original
    // case-chat module was removed, and the query/filter page took its
    // name, path and copy. /search still redirects here for old bookmarks.
    path: '/analysis',
    labelKey: 'board.nav.analysis',
    titleKey: 'board.title.analysis',
    subtitleKey: 'board.subtitle.analysis',
    icon: MessageSquareIcon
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
  const [archivedCases, setArchivedCases] = useState<ReadonlySet<string>>(new Set())
  const location = useLocation()
  const versionCheckRef = useRef(false)

  // Archived (已结案) cases are not offered by the top-bar switcher. Refetch
  // on every popover open so a lane drag on the board is reflected at once.
  const refreshArchivedCases = useCallback((): void => {
    void getCases()
      .then(({ cases }) => setArchivedCases(archivedCaseKeys(cases)))
      .catch(() => {
        // A /cases registry that is unavailable must not disable case
        // switching: keep the full list rather than an empty one.
      })
  }, [])

  const workspaces = useWorkspaceStore.use.workspaces()
  const currentWorkspace = useWorkspaceStore.use.workspace()
  const fetchWorkspaces = useWorkspaceStore.use.fetchWorkspaces()
  // Bumped by setWorkspace: remount the active page so every module refetches
  // under the newly selected case instead of showing the previous case's data.
  const identityEpoch = useIdentityEpochStore((s) => s.epoch)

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
    refreshArchivedCases()
  }, [fetchWorkspaces, refreshArchivedCases])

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

        {/* Current case: display only. Clicking a card on the board selects
            the case; switching happens through the top-bar dropdown, and
            case creation lives ONLY on the board. */}
        <div className="border-b border-sidebar-border px-4 py-3">
          <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {t('board.currentCase')}
          </p>
          <p
            className="truncate rounded-md bg-sidebar-accent px-2.5 py-1.5 text-sm font-medium text-sidebar-foreground"
            title={currentWorkspace || t('board.shell.defaultCase')}
          >
            {currentWorkspace || t('board.shell.defaultCase')}
          </p>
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
          {/* Every module is scoped to the board's selected case; the header
              badge is a switcher so the case can be changed from any page. */}
          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden text-[10px] uppercase tracking-wider text-muted-foreground lg:inline">
              {t('board.currentCase')}
            </span>
            <WorkspaceSwitcher
              switchOnly
              excludeWorkspaces={archivedCases}
              onOpen={refreshArchivedCases}
              trigger={
                <button
                  type="button"
                  aria-label={t('board.shell.switchCase')}
                  className="max-w-40 truncate rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {currentWorkspace || t('board.shell.defaultCase')}
                </button>
              }
            />
          </div>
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
              <div key={identityEpoch} className="contents">
                <Outlet />
              </div>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  )
}
