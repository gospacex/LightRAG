import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/render'
import WorkspaceSwitcher, { filterSwitchableWorkspaces } from './WorkspaceSwitcher'
import { useWorkspaceStore } from '@/stores/workspace'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import * as apiModule from '@/api/lightrag'

/**
 * WorkspaceSwitcher: the create dialog's client-side validation and the
 * submit lock. The switch itself (select → setWorkspace → epoch bump) is
 * pinned at the store level; here the component under test is the dialog.
 *
 * Isolation: the real API module's axios adapter is swapped (the pattern
 * lightrag.test.ts uses) so createWorkspace hits a stub, never a server.
 */

const resetStores = () => {
  localStorage.removeItem('lightrag::workspace-selection')
  useWorkspaceStore.setState({
    workspace: '',
    workspaces: [],
    defaultWorkspace: null,
    workspacesLoaded: false
  })
  useIdentityEpochStore.setState({ epoch: 0 })
}

const stubAdapter = (respond: (config: any) => unknown) => {
  apiModule.__setAxiosAdapterForTests(async (config: any) => ({
    data: respond(config),
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  }))
}

const restoreAdapter = () => {
  apiModule.__setAxiosAdapterForTests(undefined)
}

afterEach(() => {
  cleanup()
  restoreAdapter()
  resetStores()
})

describe('WorkspaceSwitcher create dialog', () => {
  test('rejects an illegal name and an empty name before any request', async () => {
    let calls = 0
    stubAdapter((config) => {
      // Only create POSTs count: opening the popover fetches the list once.
      if (config.method === 'post') calls += 1
      return { workspace: 'x', created: false, documents: 0 }
    })

    const user = userEvent.setup()
    renderWithProviders(<WorkspaceSwitcher />)

    await user.click(screen.getByRole('button', { name: 'Workspace' }))
    await user.click(screen.getByRole('button', { name: 'Create workspace' }))

    // Empty name: client-side rejection, no server round trip.
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText('Please enter a workspace name')).toBeTruthy()
    expect(calls).toBe(0)

    // Illegal characters: same pre-rejection, pinned to the exact rule the
    // backend sanitizes with `_` (which would silently create a different name).
    await user.clear(screen.getByLabelText('Workspace name'))
    await user.type(screen.getByLabelText('Workspace name'), 'my ws')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText('Only letters, digits and underscores are allowed')).toBeTruthy()
    expect(calls).toBe(0)
  })

  test('submits a valid name and locks the button until the store settles', async () => {
    stubAdapter((config) => {
      if (config.method === 'get') {
        return { workspaces: [], default: 'default_ws' }
      }
      return {
        workspace: JSON.parse(config.data).workspace,
        created: true,
        documents: 0
      }
    })

    const user = userEvent.setup()
    renderWithProviders(<WorkspaceSwitcher />)

    await user.click(screen.getByRole('button', { name: 'Workspace' }))
    await user.click(screen.getByRole('button', { name: 'Create workspace' }))
    await user.type(screen.getByLabelText('Workspace name'), 'ok_ws')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))

    // The dialog closes and the selection switched (store level), which is
    // what invalidates the documents/graph/retrieval views.
    await waitFor(() => {
      expect(useWorkspaceStore.getState().workspace).toBe('ok_ws')
      expect(useIdentityEpochStore.getState().epoch).toBeGreaterThan(0)
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('a hung create keeps the confirm button disabled, blocking double submit', async () => {
    let resolveCreate: ((value: unknown) => void) | null = null
    stubAdapter(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        })
    )

    const user = userEvent.setup()
    renderWithProviders(<WorkspaceSwitcher />)

    await user.click(screen.getByRole('button', { name: 'Workspace' }))
    await user.click(screen.getByRole('button', { name: 'Create workspace' }))
    await user.type(screen.getByLabelText('Workspace name'), 'ok_ws')
    const confirm = screen.getByRole('button', { name: 'Confirm' })
    await user.click(confirm)

    // Loading state: disabled until the create promise settles.
    const disabledWhileInFlight = confirm.hasAttribute('disabled')
    expect(disabledWhileInFlight).toBe(true)

    // Releasing the create settles the store; the lock is only for the flight.
    const release = resolveCreate as ((value: unknown) => void) | null
    release?.({ workspace: 'ok_ws', created: true, documents: 0 })
    await waitFor(() => {
      expect(useWorkspaceStore.getState().workspace).toBe('ok_ws')
    })
  })
})

describe('switch-only case switcher (top bar)', () => {
  test('hides the create-case action and never mounts the create dialog', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <WorkspaceSwitcher switchOnly trigger={<button type="button">Switch case</button>} />
    )

    await user.click(screen.getByRole('button', { name: 'Switch case' }))
    expect(screen.queryByRole('button', { name: 'Create workspace' })).toBeNull()
    // Radix Popover.Content itself has role=dialog; assert the create FORM
    // is absent instead of asserting no dialog at all.
    expect(screen.queryByLabelText('Workspace name')).toBeNull()
  })

  test('excludes archived cases from the switch list', () => {
    const cases = [
      { workspace: '', documents: 0, pipeline_busy: false },
      { workspace: 'open-case', documents: 0, pipeline_busy: false },
      { workspace: 'archived-case', documents: 0, pipeline_busy: false }
    ]
    expect(
      filterSwitchableWorkspaces(cases, new Set(['archived-case'])).map((c) => c.workspace)
    ).toEqual(['', 'open-case'])
    expect(filterSwitchableWorkspaces(cases).map((c) => c.workspace)).toEqual([
      '', 'open-case', 'archived-case'
    ])
  })
})
