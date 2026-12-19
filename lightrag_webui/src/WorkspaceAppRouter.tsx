import '@/bootstrap/workspaceEntry'; // Entry-specific navigation policy — before anything can 401
import { HashRouter as Router, Routes, Route, Navigate, useNavigate } from 'react-router-dom'
import { lazy } from 'react'
import { useEffect } from 'react'
import { useAuthStore } from '@/stores/state'
import { navigationService } from '@/services/navigation'
import {
  getSettingsMigrationError,
  wasHistoryDroppedDuringMigration
} from '@/migrations/splitSettingsStorage'
import { toast, Toaster } from 'sonner'
import i18n from '@/i18n'
import ThemeProvider from '@/components/ThemeProvider'
import MigrationErrorScreen from '@/components/MigrationErrorScreen'
import WebUIAuthBoundary from '@/components/WebUIAuthBoundary'
import LoginPage from '@/features/LoginPage'
import WorkspaceWelcome from '@/features/workspace/WorkspaceWelcome'
import WorkspaceApp from '@/features/workspace/WorkspaceApp'

// Board module pages, split at the route level so none of them (the graph
// page above all) enters this entry's first-load closure. The shell wraps
// the route outlet in its own Suspense fallback.
const KanbanPage = lazy(() => import('@/features/workspace/pages/KanbanPage'))
const SourcePage = lazy(() => import('@/features/workspace/pages/SourcePage'))
const GraphPage = lazy(() => import('@/features/workspace/pages/GraphPage'))
const OntologyPage = lazy(() => import('@/features/workspace/pages/OntologyPage'))
const SearchPage = lazy(() => import('@/features/workspace/pages/SearchPage'))
const SettingsPage = lazy(() => import('@/features/workspace/pages/SettingsPage'))

/**
 * The workspace entry's OWN router — its own route table, not a shared one
 * branched on an entry-mode flag (no such flag exists; entry identity is the
 * loaded HTML product):
 *
 *   #/welcome  public welcome page; the unauthenticated default
 *   #/login    login page; on success navigate('/') lands back in THIS entry
 *   #/         the protected board shell (看板)
 *
 * Unknown hash routes fall back to this entry's own default page — never a
 * cross-entry jump.
 */
const WorkspaceAppContent = () => {
  const { isAuthenticated } = useAuthStore()
  const navigate = useNavigate()

  // Register the navigate function for the (entry-configured) navigation
  // service. Token validity itself was already checked LOCALLY by the auth
  // store's init (expired/broken tokens were cleared before first render).
  useEffect(() => {
    navigationService.setNavigate(navigate)
  }, [navigate])

  // One-time notice: the storage-split migration had to DISCARD the legacy
  // chat history to fit within the browser quota (non-critical test data by
  // product decision — but the drop must not be silent).
  useEffect(() => {
    if (wasHistoryDroppedDuringMigration()) {
      toast.warning(i18n.t('migration.historyDropped'))
    }
  }, [])

  const fallback = isAuthenticated ? '/' : '/welcome'

  return (
    <Routes>
      <Route path="/welcome" element={<WorkspaceWelcome />} />
      {/* Guest activation happens ONLY through the welcome page's explicit
          action — an auth-disabled deployment redirects #/login there. */}
      <Route path="/login" element={<LoginPage autoActivateGuest={false} />} />
      <Route
        path="/"
        element={isAuthenticated ? <WorkspaceApp /> : <Navigate to="/welcome" replace />}
      >
        {/* Board module pages: lazy() keeps every page out of this entry's
            first-load closure (the shell wraps <Outlet/> in its own Suspense). */}
        <Route index element={<KanbanPage />} />
        <Route path="source" element={<SourcePage />} />
        <Route path="graph" element={<GraphPage />} />
        <Route path="ontology" element={<OntologyPage />} />
        {/* 分析: the former 检索 module (query + provenance filters) under the
            original case-analysis name/path. :case keeps kanban card deep
            links landing inside this entry instead of the welcome page. */}
        <Route path="analysis" element={<SearchPage />} />
        <Route path="analysis/:case" element={<SearchPage />} />
        {/* Old 检索 bookmarks stay usable. */}
        <Route path="search" element={<Navigate to="/analysis" replace />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      {/* Unknown hash → this entry's own default page. */}
      <Route path="*" element={<Navigate to={fallback} replace />} />
    </Routes>
  )
}

const WorkspaceAppRouter = () => {
  if (getSettingsMigrationError() != null) {
    // Storage split migration did not complete: dependent stores skipped
    // hydration, so render a retryable error instead of running on defaults.
    return (
      <ThemeProvider defaultTheme="dark">
        <MigrationErrorScreen />
      </ThemeProvider>
    )
  }
  return (
    <ThemeProvider defaultTheme="dark">
      <Router>
        <WebUIAuthBoundary>
          <WorkspaceAppContent />
        </WebUIAuthBoundary>
        <Toaster position="bottom-center" theme="dark" closeButton richColors />
      </Router>
    </ThemeProvider>
  )
}

export default WorkspaceAppRouter
