import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/render'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useWorkspaceStore } from '@/stores/workspace'
import { useQuerySettingsStore, defaultQuerySettings } from '@/stores/querySettings'
import { useWorkspaceRetrievalHistoryStore } from '@/stores/workspaceRetrievalHistory'
import SearchPage from './SearchPage'

/**
 * bug4: the analysis page's Q&A defaults to the CURRENT CASE. A deep link
 * (`/analysis/<case>`) adopts that case as the workspace selection, so every
 * question — typed or preset — is answered against that case's evidence with
 * the request layer's LIGHTRAG-WORKSPACE header; without a param the page
 * follows the board's selected case.
 */

const QUESTION = 'Who paid whom in this case?'
const ANSWER = 'Answer scoped to the case'

const workspaceCalls: {
  url: string
  headers: Record<string, string | undefined>
  body: unknown
}[] = []

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>

beforeEach(() => {
  localStorage.clear()
  workspaceCalls.length = 0
  useWorkspaceStore.setState({ workspace: '' })
  useWorkspaceRetrievalHistoryStore.setState({ history: [] })
  // Module singletons outlive localStorage: a sibling test file's snapshot
  // (e.g. stream:false, which would route the query through axios instead of
  // the spied fetch) must not decide which request layer this file exercises.
  useQuerySettingsStore.setState({ querySettings: { ...defaultQuerySettings } })
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const isQueryStream = Boolean(init?.body) && url.includes('/query/stream')
      workspaceCalls.push({
        url,
        headers: (init?.headers as Record<string, string | undefined>) ?? {},
        body: init?.body ? JSON.parse(init.body as string) : undefined
      })
      if (isQueryStream) {
        const body = JSON.stringify([{ response: ANSWER }]) + '\n'
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
      }
      // Every other fetch the page's bootstrap makes (the customization
      // bundle) answers with an empty JSON object — no bundle, defaults.
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
  )
})

afterEach(() => {
  cleanup()
  fetchSpy.mockRestore()
  useWorkspaceStore.setState({ workspace: '' })
  useWorkspaceRetrievalHistoryStore.setState({ history: [] })
  useQuerySettingsStore.setState({ querySettings: { ...defaultQuerySettings } })
})

const renderAt = (path: string) =>
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/analysis" element={<SearchPage />} />
        <Route path="/analysis/:case" element={<SearchPage />} />
      </Routes>
    </MemoryRouter>
  )

/** The shipped composer's question request once it settles (other fetch
 *  calls the page's bootstrap makes — the customization bundle — are not
 *  part of the chat contract this test pins). */
const queryCall = () => workspaceCalls.find((call) => call.url.includes('/query/stream'))

/** Drive one question through the shipped composer (Enter submits the form). */
const ask = async () => {
  const input = document.getElementById('query-input') as HTMLInputElement
  fireEvent.change(input, { target: { value: QUESTION } })
  fireEvent.submit(input.closest('form') as HTMLFormElement)
  await waitFor(() => expect(queryCall()).toBeTruthy())
}

describe('SearchPage case scope (bug4)', () => {
  test('a deep link adopts the case and every chat request carries its workspace', async () => {
    renderAt('/analysis/case-x')

    // The deep link's case becomes the current case: the store selection is
    // what the request layer turns into the LIGHTRAG-WORKSPACE header.
    await waitFor(() => expect(useWorkspaceStore.getState().workspace).toBe('case-x'))
    expect(screen.getByText('case-x')).toBeTruthy()
    expect(screen.getByText(/Q&A and retrieval are scoped to this case's evidence/)).toBeTruthy()

    await ask()

    const call = queryCall()
    expect(call).toBeTruthy()
    expect(call?.url).toContain('/query/stream')
    expect(call?.headers['LIGHTRAG-WORKSPACE']).toBe('case-x')
    expect((call?.body as { query: string } | undefined)?.query).toBe(QUESTION)
  })

  test('without a param the page follows the board-selected case', async () => {
    useWorkspaceStore.setState({ workspace: 'board-case' })
    renderAt('/analysis')

    expect(useWorkspaceStore.getState().workspace).toBe('board-case')
    expect(screen.getByText('board-case')).toBeTruthy()

    await ask()

    expect(queryCall()?.headers['LIGHTRAG-WORKSPACE']).toBe('board-case')
  })

  test('an invalid deep-link case is ignored; the selected case stays the scope', async () => {
    useWorkspaceStore.setState({ workspace: 'board-case' })
    renderAt('/analysis/not%20a%20case')

    // 'not a case' fails the workspace name pattern; adopting it would make
    // every request fail closed with 400, so the board's case stays.
    expect(useWorkspaceStore.getState().workspace).toBe('board-case')
    expect(screen.getByText('board-case')).toBeTruthy()
    expect(screen.queryByText('not a case')).toBeNull()
  })

  test('no case anywhere shows the select-a-case scope note', () => {
    renderAt('/analysis')

    expect(useWorkspaceStore.getState().workspace).toBe('')
    expect(screen.getByText(/Select the current case on the left first/)).toBeTruthy()
  })
})
