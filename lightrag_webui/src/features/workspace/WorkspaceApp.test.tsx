/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ComponentType } from 'react'
import { act, cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/render'
import { MemoryRouter } from 'react-router-dom'
import { resetCustomization, seedCustomization } from '@/test/customization'
import { useAuthStore } from '@/stores/state'
import { useSettingsStore } from '@/stores/settings'
import { useWebuiRetrievalHistoryStore } from '@/stores/webuiRetrievalHistory'
import { useWorkspaceRetrievalHistoryStore } from '@/stores/workspaceRetrievalHistory'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import { useBackendState } from '@/stores/state'
import { useWorkspaceStore } from '@/stores/workspace'
import { resetVersionCheckCache } from '@/lib/versionCheckCache'
import {
  captureProcessState,
  restoreProcessState,
  type ProcessStateSnapshot
} from '@/test/processState'

/**
 * The board shell follows view/index.html: the "律智通" brand lives in the
 * sidebar's top-left logo area, followed by the current-case selector, the
 * module nav and a bottom status line; a h-14 top bar carries the active
 * module's title/subtitle and the current case.
 *
 * The old full-height brand header (deployment title + description tooltip +
 * touch control) is gone — the deployment's title/description must NOT leak
 * back into the shell through any other element.
 */

const TITLE = 'Research Cluster'
const DESCRIPTION = 'Production cluster — read only'

/** Radix's default `delayDuration`; the shell no longer uses tooltips at all. */
const TOOLTIP_OPEN_DELAY_MS = 700

let realApiModule: Record<string, unknown>
let WorkspaceApp: ComponentType
let authStatusFetches = 0
/**
 * Everything a mounted shell writes OUTSIDE React.
 *
 * `activateSessionFromAuthStatus` runs for real here — that is the point of
 * the test — so every render logs a session in: the auth store ends up
 * authenticated with this file's fake title and version, and seven
 * `LIGHTRAG-*` keys land in localStorage, `LIGHTRAG-API-TOKEN` among them.
 * `cleanup()` unmounts the tree and touches none of it.
 */
const sharedStores = [
  useAuthStore,
  useSettingsStore,
  // Reconciling an identity CLEARS both retrieval histories — the whole point
  // of `activateLoginIdentityFromToken` — so a shell mount empties whatever a
  // previous file left in these singletons. Restoring localStorage alone puts
  // the persisted envelopes back and leaves the hydrated stores empty, which
  // is the harder half to notice.
  useWebuiRetrievalHistoryStore,
  useWorkspaceRetrievalHistoryStore,
  // The epoch does NOT move under this file today, and the comment above is
  // why it is captured anyway: the same reconciliation that clears those two
  // histories is one line away from bumping it. Only `handleIdentityStorageEvent`
  // does so now — the CROSS-TAB listener, installed by the entry bootstraps this
  // file never imports — while `applyLoginIdentity`, the same-tab path a shell
  // mount actually runs, leaves it alone. That split is a fact about today's
  // implementation, not about the state's kind: the shell reads the epoch as a
  // remount key, so an advanced one leaking into a later file would remount its
  // query view against a session key nothing in that file set.
  useIdentityEpochStore,
  // The shell can update backend status; preserve it across rendered tests.
  useBackendState,
  // One test selects a current case to check the top bar's right-hand side.
  useWorkspaceStore
]
let processSnapshot: ProcessStateSnapshot
/** As in `queryEntryAlignment`: mount-time reconciliation is async, so a write
 * can land after the test that triggered it was restored. */
let fileSnapshot: ProcessStateSnapshot

beforeAll(async () => {
  realApiModule = { ...(await import('@/api/lightrag')) }
  // Stub discovery and health checks before mounting the shell.
  mock.module('@/api/lightrag', () => ({
    ...realApiModule,
    getAuthStatus: mock(async () => ({
      ...((authStatusFetches += 1), {}),
      auth_configured: false, api_key_configured: false,
      access_token: 'test-token',
      token_type: 'bearer',
      auth_mode: 'disabled',
      core_version: '1.0.0',
      api_version: '1.0.0',
      webui_title: TITLE,
      webui_description: DESCRIPTION
    })),
    // The board shell fetches the case list for its nav badge; the brand
    // assertions below never look at it, so an empty list keeps the mount
    // off the network.
    getWorkspaces: mock(async () => []),
    // The shell probes /cases for the archived-case filter of the top-bar
    // switcher; an empty registry means no case is excluded.
    getCases: mock(async () => ({ cases: [] })),
    checkHealth: mock(async () => ({
      status: 'healthy',
      core_version: '1.0.0',
      api_version: '1.0.0',
      webui_title: TITLE,
      webui_description: DESCRIPTION
    }))
  }))

  WorkspaceApp = (await import('./WorkspaceApp')).default
})

afterAll(() => {
  mock.module('@/api/lightrag', () => realApiModule)
  restoreProcessState(sharedStores, fileSnapshot)
})

const seedDeployment = (title: string | null, description: string | null): void => {
  act(() => {
    useAuthStore.setState({ webuiTitle: title, webuiDescription: description })
  })
}

const renderShell = async (
  title: string | null = TITLE,
  description: string | null = DESCRIPTION
): Promise<void> => {
  seedCustomization()
  // The board shell reads useLocation for module nav, so it renders inside
  // the entry router it lives in; the brand assertions below are about the
  // shell itself, not about routing.
  renderWithProviders(<MemoryRouter><WorkspaceApp /></MemoryRouter>)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  // Asserted on EVERY mount, not once: `versionCheckCache` is module-level, so
  // the shell that reconciles first would otherwise leave the flag set and
  // every later mount — here or in a later file — would take the early-return
  // path and skip reconciliation while still passing. Measured without the
  // reset in `beforeEach`: 1 fetch across the whole file instead of one per
  // test. Placing the check here is what makes that visible, since the first
  // test alone looks correct either way.
  expect(authStatusFetches).toBe(1)

  // After the mount probes settle, so the auth store's own writes cannot
  // overwrite what this test is asserting on.
  seedDeployment(title, description)
  await act(async () => {})
}

const sidebar = (): HTMLElement => screen.getByRole('complementary')
const topBar = (): HTMLElement => screen.getByRole('banner')

beforeEach(() => {
  // Module-level and therefore process-wide: the shell sets it once its
  // `/auth-status` request settles, and every later mount — in this file or a
  // later one — would then take the early-return path and skip the auth
  // reconciliation entirely. A real page load starts a fresh module, which is
  // what this seam stands in for.
  resetVersionCheckCache()
  authStatusFetches = 0
  // First, before anything below mutates a store.
  fileSnapshot ??= captureProcessState(sharedStores)
  processSnapshot = captureProcessState(sharedStores)
  act(() => {
    useAuthStore.setState({ isGuestMode: false, username: null })
  })
})

afterEach(() => {
  cleanup()
  resetCustomization()
  // Again on the way out, for the next test FILE. Nothing in this file can
  // observe that one — no later file mounts a shell today — so it is
  // deliberately defensive rather than pinned.
  resetVersionCheckCache()
  act(() => {
    restoreProcessState(sharedStores, processSnapshot)
  })
})

describe('workspace shell layout (view/index.html)', () => {
  test('the brand sits in the sidebar logo area, not in a full-height header', async () => {
    await renderShell()

    expect(within(sidebar()).getByText('律智通')).toBeVisible()
    // The old brand header showed the deployment title; it must not come back.
    expect(within(sidebar()).queryByText(TITLE)).toBeNull()
    expect(within(topBar()).queryByText(TITLE)).toBeNull()
    // Exactly one landmark of each kind: no extra header column beside the aside.
    expect(screen.queryAllByRole('banner')).toHaveLength(1)
    expect(screen.queryAllByRole('complementary')).toHaveLength(1)
  })

  test('the sidebar shows the current case name, six module links and a status line', async () => {
    act(() => {
      useWorkspaceStore.setState({ workspace: 'case-2024-001' })
    })
    await renderShell()

    const side = sidebar()
    expect(within(side).getByText('Current case')).toBeVisible()
    // The sidebar is display-only now: no "+" / create-case control here.
    expect(within(side).getByText('case-2024-001')).toBeVisible()
    expect(within(side).queryByRole('button', { name: 'Workspace' })).toBeNull()
    expect(within(side).queryByRole('button', { name: 'Create workspace' })).toBeNull()
    // 分析 (the former 检索 module) replaces the removed case-chat module;
    // the board, source, graph, ontology, analysis and settings entries remain.
    expect(within(within(side).getByRole('navigation')).queryAllByRole('link')).toHaveLength(6)
    expect(within(side).getByText('v1.0.0')).toBeVisible()
  })

  test('the top bar shows the active module title and subtitle', async () => {
    await renderShell()

    const bar = topBar()
    expect(within(bar).getByRole('heading', { level: 1 }).textContent).toContain('Board')
    // The board module's top-bar subtitle is a live case/material count,
    // mirroring the prototype's "6 个案件 · 2 审理中 · 1 待立案".
    expect(within(bar).getByText('0 cases · 0 materials')).toBeVisible()
  })

  test('the top bar shows the current case when one is selected', async () => {
    act(() => {
      useWorkspaceStore.setState({ workspace: 'case-2024-001' })
    })
    await renderShell()

    expect(within(topBar()).getByText('case-2024-001')).toBeVisible()
  })
})

describe('removed deployment-description header', () => {
  test('no tooltip or touch control is attached, with or without a description', async () => {
    const user = userEvent.setup()
    await renderShell()

    expect(screen.queryAllByRole('button', { name: 'Deployment information' })).toHaveLength(0)
    await user.hover(topBar())

    // Longer than Radix's open delay on purpose: a shorter wait would report
    // "no tooltip" for every deployment, description or not, and this test
    // would pass against a shell that always renders one.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TOOLTIP_OPEN_DELAY_MS + 300))
    })
    expect(screen.queryAllByRole('tooltip')).toHaveLength(0)
    expect(screen.queryAllByText(DESCRIPTION)).toHaveLength(0)
  })

  test('an empty deployment title changes nothing about the brand', async () => {
    await renderShell('', DESCRIPTION)

    expect(within(sidebar()).getByText('律智通')).toBeVisible()
    expect(screen.queryAllByText('LightRAG')).toHaveLength(0)
  })
})
