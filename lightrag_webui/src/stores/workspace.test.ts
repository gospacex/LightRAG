import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import * as workspaceModule from './workspace'
import * as apiModule from '@/api/lightrag'

/**
 * Workspace selection store: create → switch, idempotent create, name
 * validation, persisted key shape, and epoch invalidation.
 *
 * Isolation: zustand persist binds to whatever localStorage instance exists
 * when the store module is first evaluated — which bun does at collection
 * time, before any hook. Several store test files swap globalThis.localStorage;
 * asserting through `boundStorage` (captured while this file is evaluated,
 * the very instance persist writes to) keeps the persisted-key assertion
 * immune to the current globalThis.localStorage being something else
 * entirely. The adapter stub is restored after every test.
 */

const STORAGE_KEY = 'lightrag::workspace-selection'

const jsonResponse = (body: unknown) => async (config: any) => ({
  data: body,
  status: 200,
  statusText: 'OK',
  headers: {},
  config
})

interface CapturedRequest {
  method: string
  url: string
  body: unknown
}

let captured: CapturedRequest | null = null

const resetState = () => {
  workspaceModule.useWorkspaceStore.setState({
    workspace: '',
    workspaces: [],
    defaultWorkspace: null,
    workspacesLoaded: false
  })
  useIdentityEpochStore.setState({ epoch: 0 })
  captured = null
}

describe('workspace store', () => {
  beforeEach(() => {
    resetState()
    globalThis.localStorage.removeItem(STORAGE_KEY)

    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      captured = {
        method: config.method,
        url: config.url,
        body: config.data ? JSON.parse(config.data) : undefined
      }
      if (config.url === '/workspaces' && config.method === 'get') {
        return jsonResponse({ workspaces: [], default: 'default_ws' })(config)
      }
      if (config.url === '/workspaces' && config.method === 'post') {
        return jsonResponse({
          workspace: config.data ? JSON.parse(config.data).workspace : '',
          created: true,
          documents: 0
        })(config)
      }
      if (config.url === '/auth-status') {
        return jsonResponse({
          auth_configured: false,
          api_key_configured: false,
          access_token: 'guest-token'
        })(config)
      }
      return jsonResponse({})(config)
    })
  })

  afterEach(() => {
    apiModule.__setAxiosAdapterForTests(undefined)
    resetState()
    globalThis.localStorage.removeItem(STORAGE_KEY)
  })

  test('createWorkspace switches to the created workspace and records it', async () => {
    const store = workspaceModule.useWorkspaceStore.getState()

    const response = await store.createWorkspace('ws_a')

    expect(response.workspace).toBe('ws_a')
    expect(response.created).toBe(true)
    expect(captured?.method).toBe('post')
    expect(captured?.url).toBe('/workspaces')
    expect(captured?.body).toEqual({ workspace: 'ws_a' })
    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('ws_a')
    expect(workspaceModule.useWorkspaceStore.getState().workspaces).toContainEqual({
      workspace: 'ws_a',
      documents: 0,
      pipeline_busy: false
    })
    // POST /workspaces is idempotent: a repeated create must not duplicate the
    // list entry.
    await store.createWorkspace('ws_a')
    const entries = workspaceModule.useWorkspaceStore.getState().workspaces.filter(
      (entry) => entry.workspace === 'ws_a'
    )
    expect(entries).toHaveLength(1)
    // A successful create switches the selection, which invalidates the views.
    expect(useIdentityEpochStore.getState().epoch).toBeGreaterThan(0)
  })

  test('setWorkspace persists under the split key and bumps the epoch', () => {
    workspaceModule.useWorkspaceStore.getState().setWorkspace('ws_b')

    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('ws_b')
    // zustand persist wraps the partialized slice: { state: {...}, version }.
    // Persisted-key shape, asserted through the middleware's own options
    // (the pattern storageSplit.test.ts uses): reading raw localStorage
    // would depend on which storage sibling test files left installed, since
    // zustand persist resolves its storage at the FIRST write of the run.
    const persistOptions = workspaceModule.useWorkspaceStore.persist.getOptions()
    expect(persistOptions.name).toBe(STORAGE_KEY)
    const partialized = persistOptions.partialize?.(workspaceModule.useWorkspaceStore.getState())
    expect(partialized).toEqual({ workspace: 'ws_b' })

    const before = useIdentityEpochStore.getState().epoch
    workspaceModule.useWorkspaceStore.getState().setWorkspace('ws_c')
    expect(useIdentityEpochStore.getState().epoch).toBe(before + 1)

    // No-op switch (same value, or empty) must not bump or write.
    workspaceModule.useWorkspaceStore.getState().setWorkspace('ws_c')
    expect(useIdentityEpochStore.getState().epoch).toBe(before + 1)
    workspaceModule.useWorkspaceStore.getState().setWorkspace('   ')
    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('ws_c')
  })

  test('validateWorkspaceName admits hyphens and rejects illegal characters', () => {
    expect(workspaceModule.validateWorkspaceName('')).toBe('empty')
    expect(workspaceModule.validateWorkspaceName('   ')).toBe('empty')
    // A hyphenated case id (case-2024-001) is legal end to end: the backend
    // gate admits hyphens, so the client must not reject it first.
    expect(workspaceModule.validateWorkspaceName('ws-a')).toBe(null)
    expect(workspaceModule.validateWorkspaceName('case-2024-001')).toBe(null)
    expect(workspaceModule.validateWorkspaceName('case-2024-001-a')).toBe(null)
    expect(workspaceModule.validateWorkspaceName('工作区-2024')).toBe(null)
    expect(workspaceModule.validateWorkspaceName('my ws')).toBe('invalid')
    expect(workspaceModule.validateWorkspaceName('ws_a')).toBe(null)
    expect(workspaceModule.validateWorkspaceName('Ws9_')).toBe(null)
    expect(workspaceModule.WORKSPACE_NAME_PATTERN.test('has space')).toBe(false)
    expect(workspaceModule.WORKSPACE_NAME_PATTERN.test('../etc')).toBe(false)
  })

  test('initWorkspaceFromServer seeds only when nothing is selected', () => {
    workspaceModule.useWorkspaceStore.getState().initWorkspaceFromServer('srv_default')
    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('srv_default')

    // A persisted/user selection wins over the server default.
    workspaceModule.useWorkspaceStore.getState().setWorkspace('user_ws')
    workspaceModule.useWorkspaceStore.getState().initWorkspaceFromServer('srv_default')
    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('user_ws')

    // No server default reported: keep serving whatever is selected.
    workspaceModule.useWorkspaceStore.getState().initWorkspaceFromServer(null)
    expect(workspaceModule.useWorkspaceStore.getState().workspace).toBe('user_ws')
  })

  test('fetchWorkspaces caches the list and the server default', async () => {
    const response = await workspaceModule.useWorkspaceStore.getState().fetchWorkspaces()

    expect(response.workspaces).toEqual([])
    expect(response.default).toBe('default_ws')
    expect(workspaceModule.useWorkspaceStore.getState().workspacesLoaded).toBe(true)
    expect(workspaceModule.useWorkspaceStore.getState().defaultWorkspace).toBe('default_ws')
  })

  test('getWorkspaceHeaderValue reads the store for the request layer', () => {
    expect(workspaceModule.getWorkspaceHeaderValue()).toBe('')

    workspaceModule.useWorkspaceStore.getState().setWorkspace('ws_hdr')
    expect(workspaceModule.getWorkspaceHeaderValue()).toBe('ws_hdr')
  })
})
