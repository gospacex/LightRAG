import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createSelectors } from '@/lib/utils'
import { WORKSPACE_SELECTION_STORAGE_KEY } from '@/lib/storageKeys'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import {
  createWorkspace as apiCreateWorkspace,
  getWorkspaces as apiGetWorkspaces,
  getAuthStatus,
  type WorkspaceInfo,
  type WorkspacesResponse,
  type CreateWorkspaceResponse
} from '@/api/lightrag'

export type { WorkspaceInfo, WorkspacesResponse, CreateWorkspaceResponse }

/**
 * Multi-workspace selection for the admin entry.
 *
 * The selected workspace travels on every request (LIGHTRAG-WORKSPACE header,
 * see api/lightrag.ts) and is the ONLY persisted field: the list cache and the
 * server-reported default are re-fetched per session, a stale list must never
 * be load-bearing. `workspace` empty means "no selection" — no header is
 * injected and the backend falls back to its own default.
 *
 * Switching invalidates view data: bumping the identity epoch remounts the
 * retrieval view (its live session state must not leak across workspaces)
 * and, in the admin shell, the documents/graph views too (App.tsx keys them
 * on the same epoch and resets the graph store on the bump). The graph
 * store reset lives in the admin shell because this store is reachable
 * from the shared API module — the /workspace entry's first load must not
 * pull it in.
 */
export interface WorkspaceState {
  /** Selected workspace name; empty = server default. */
  workspace: string
  /** Server-listed workspaces (GET /workspaces). Cache, not source of truth. */
  workspaces: WorkspaceInfo[]
  /** The backend's own default workspace (GET /workspaces `default`). */
  defaultWorkspace: string | null
  workspacesLoaded: boolean
  setWorkspace: (workspace: string) => void
  fetchWorkspaces: () => Promise<WorkspacesResponse>
  createWorkspace: (workspace: string) => Promise<CreateWorkspaceResponse>
  /** Seed the selection from the server's health default when nothing was
   * chosen yet (store persisted value wins over the server, never vice versa). */
  initWorkspaceFromServer: (serverWorkspace: string | null | undefined) => void
}

/** Names the backend accepts verbatim; anything else it would sanitize with
 * `_` — which silently turns "my workspace" into "my_workspace" next to the
 * created one, so the client rejects it up front instead (same rule as
 * lightrag_server.py's header sanitization). Owner-required Chinese support
 * (owner, 2026-12-19): Unicode letters (incl. CJK), digits and underscores.
 * NOTE (offshore dependency): the merged backend gate
 * (validate_workspace_name) still only admits [A-Za-z0-9_]; until python-3's
 * item 17 relaxes it, a Chinese name passes this client check but 400s at
 * the server — flagged, not silently broken. */
export const WORKSPACE_NAME_PATTERN = /^[\p{L}\p{N}_]+$/u

/** Why a name is rejected, translated by the UI. */
export type WorkspaceNameError = 'empty' | 'invalid'

export const validateWorkspaceName = (name: string): WorkspaceNameError | null => {
  if (!name.trim()) return 'empty'
  if (!WORKSPACE_NAME_PATTERN.test(name)) return 'invalid'
  return null
}

/** Value the request layer injects as LIGHTRAG-WORKSPACE; empty means inject
 * nothing and let the backend apply its default. Runs outside components, so
 * it reads the store directly rather than through a hook. */
export const getWorkspaceHeaderValue = (): string => {
  return useWorkspaceStore.getState().workspace
}

export const useWorkspaceStore = createSelectors(
  create<WorkspaceState>()(
    persist(
      (set, get) => ({
        workspace: '',
        workspaces: [],
        defaultWorkspace: null,
        workspacesLoaded: false,

        setWorkspace: (workspace: string) => {
          // An explicit empty string is a real selection: it means the
          // server's default case. Whitespace-only input is ignored instead
          // (never a deliberate selection), so the original guard semantics
          // hold for everything except the empty string.
          const trimmed = workspace.trim()
          if (trimmed !== workspace || trimmed === get().workspace) return
          set({ workspace: trimmed })
          // The views key on this epoch: documents/graph remount and refetch
          // (admin shell), retrieval drops its live session (see App.tsx and
          // WorkspaceApp).
          useIdentityEpochStore.setState((state) => ({ epoch: state.epoch + 1 }))
        },

        fetchWorkspaces: async () => {
          const response = await apiGetWorkspaces()
          set({
            workspaces: response.workspaces ?? [],
            defaultWorkspace: response.default || null,
            workspacesLoaded: true
          })
          return response
        },

        createWorkspace: async (workspace: string) => {
          const response = await apiCreateWorkspace(workspace)
          // Merge the server's view into the cache without duplicating.
          const existing = get().workspaces.some(
            (entry) => entry.workspace === response.workspace
          )
          const workspaces = existing
            ? get().workspaces
            : [
              ...get().workspaces,
              {
                workspace: response.workspace,
                documents: response.documents,
                pipeline_busy: false
              }
            ]
          set({ workspaces })
          // The create succeeded (name existed or not): switch to it and
          // reconcile session metadata against the server's fresh answer.
          get().setWorkspace(response.workspace)
          void getAuthStatus().catch((error) => {
            console.error('Failed to refresh auth status after workspace create:', error)
          })
          return response
        },

        initWorkspaceFromServer: (serverWorkspace: string | null | undefined) => {
          if (serverWorkspace && get().workspace === '') {
            get().setWorkspace(serverWorkspace)
          }
        }
      }),
      {
        name: WORKSPACE_SELECTION_STORAGE_KEY,
        partialize: (state) => ({ workspace: state.workspace })
      }
    )
  )
)
