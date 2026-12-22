import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/render'
import * as apiModule from '@/api/lightrag'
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
  /** The 案件 dropdown (accessible name "Case") mirrors the store selection. */
  const caseSelect = () => screen.getByRole('combobox', { name: 'Case' }) as HTMLSelectElement

  // A controlled <select> renders '' when its value matches no option, so the
  // dropdown's option list (the created cases) must reach the page.
  beforeEach(() => {
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      if (config.url === '/workspaces') {
        return {
          data: {
            workspaces: [
              { workspace: 'board-case', documents: 0, pipeline_busy: false },
              { workspace: 'case-x', documents: 0, pipeline_busy: false }
            ],
            default: null
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config
        }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })
  })

  afterEach(() => {
    apiModule.__setAxiosAdapterForTests(undefined)
  })

  test('a deep link adopts the case and every chat request carries its workspace', async () => {
    renderAt('/analysis/case-x')

    // The deep link's case becomes the current case: the store selection is
    // what the request layer turns into the LIGHTRAG-WORKSPACE header.
    await waitFor(() => expect(useWorkspaceStore.getState().workspace).toBe('case-x'))
    // the option list lands with the fetched case list
    await waitFor(() => expect(caseSelect().value).toBe('case-x'))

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
    await waitFor(() => expect(caseSelect().value).toBe('board-case'))

    ask()

    expect(queryCall()?.headers['LIGHTRAG-WORKSPACE']).toBe('board-case')
  })

  test('an invalid deep-link case is ignored; the selected case stays the scope', async () => {
    useWorkspaceStore.setState({ workspace: 'board-case' })
    renderAt('/analysis/not%20a%20case')

    // 'not a case' fails the workspace name pattern; adopting it would make
    // every request fail closed with 400, so the board's case stays.
    expect(useWorkspaceStore.getState().workspace).toBe('board-case')
    await waitFor(() => expect(caseSelect().value).toBe('board-case'))
    expect(caseSelect().querySelector('option[value="not a case"]')).toBeNull()
  })

  test('the 全部 option drops the case scope: requests carry no workspace header', async () => {
    useWorkspaceStore.setState({ workspace: 'board-case' })
    renderAt('/analysis')

    expect(useWorkspaceStore.getState().workspace).toBe('board-case')

    fireEvent.change(caseSelect(), { target: { value: '' } })
    expect(useWorkspaceStore.getState().workspace).toBe('')

    await ask()

    // '' selects the server's default workspace: no header is injected, so
    // there is nothing case-scoped left to leak.
    const call = queryCall()
    expect(call?.headers['LIGHTRAG-WORKSPACE']).toBeUndefined()
  })
})

/**
 * 类案参考: the dual-source similar-case panel embedded above the query
 * session. Dual channels into the form (manual typing, pull-from-case), one
 * backend call POST /analysis/similar-cases rendered as two segments whose
 * per-source status is always visible, and cited cases written through the
 * native /documents/text + /documents/scan chain.
 */
describe('SearchPage similar-case panel', () => {
  /** The shared en locale (renderWithProviders) keeps these strings English. */
  const SECTION_LABEL = 'Similar Case Reference'

  const SIMILAR_PAYLOAD = {
    cases: [
      {
        title: '合同纠纷案',
        court: '北京一中院',
        date: '2023-06-15',
        url: 'https://x/1'
      }
    ],
    updates: [{ title: '新解释出台', source: '人民法院报', published: '2026-12-01', url: 'https://x/2' }],
    meta: { devnors: { status: 'ok', n: 1 }, anysearch: { status: 'ok', n: 1 } },
    elapsed_ms: 12
  }

  const aboxPayload = (facts: { entity: string; class: string }[]) => ({
    facts,
    coverage: {
      total_entities: facts.length,
      classed_entities: facts.length,
      fact_assertions: 0,
      ratio: 1
    },
    distribution: []
  })

  const similarSection = () => document.querySelector(`section[aria-label="${SECTION_LABEL}"]`) as HTMLElement

  /** axios transforms the request body (JSON.stringify) before the adapter
   *  runs, so a recorded body is a string a test re-reads. */
  const readJsonBody = (call: { body: unknown } | undefined): Record<string, unknown> => {
    if (typeof call?.body === 'string') return JSON.parse(call.body)
    return (call?.body ?? {}) as Record<string, unknown>
  }

  /** Drive one similar-case lookup through the shipped panel: fill the form,
   *  submit, and wait until the request has reached the API layer. */
  const submitSimilarQuery = async (inputValue: string, requests: { url: string }[]) => {
    const section = similarSection()
    const input = section.querySelector('input') as HTMLInputElement
    fireEvent.change(input, { target: { value: inputValue } })
    const submit = [...section.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Search')
    ) as HTMLButtonElement
    fireEvent.click(submit)
    await waitFor(() => expect(requests.some((r) => r.url === '/analysis/similar-cases')).toBe(true))
  }

  afterEach(() => {
    apiModule.__setAxiosAdapterForTests(undefined)
  })

  test('a manual query renders both segments with per-source status', async () => {
    const requests: { url: string; body: unknown }[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      requests.push({ url: config.url, body: config.data })
      if (config.url === '/analysis/similar-cases') {
        return { data: SIMILAR_PAYLOAD, status: 200, statusText: 'OK', headers: {}, config }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })

    renderAt('/analysis/case-a') // deep link adopts the workspace like bug4 does
    await submitSimilarQuery('买卖合同 违约责任', requests)

    // The manual channel reaches the backend as the whole query body.
    // axios serializes the body before the adapter runs, so re-read it.
    const body = readJsonBody(requests.find((r) => r.url === '/analysis/similar-cases'))
    expect(body).toBeTruthy()
    expect(body.query).toBe('买卖合同 违约责任')
    expect(body.auto_from_case).toBe(false)

    // Both segments render their entries: one case + one update.
    await waitFor(() => expect(similarSection().querySelectorAll('article').length).toBe(2))
    expect(similarSection().textContent).toContain('合同纠纷案')
    expect(similarSection().textContent).toContain('北京一中院')
    expect(similarSection().textContent).toContain('新解释出台')

    // Per-source meta status is visible in the section.
    expect(similarSection().textContent).toContain('ok')

    // The devnors case entry carries the cite button (native documents chain).
    const citeButton = similarSection().querySelector('article button') as HTMLButtonElement
    expect(citeButton?.textContent).toContain('Cite as Evidence')
  })

  test('pull from the current case fills the form before the lookup', async () => {
    const requests: { url: string; body: unknown }[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      requests.push({ url: config.url, body: config.data })
      if (config.url?.includes('/ontology/abox')) {
        return {
          data: aboxPayload([
            { entity: '违约责任', class: '违约责任' },
            { entity: '违约金', class: '违约责任' },
            { entity: '担保', class: '担保合同' }
          ]),
          status: 200,
          statusText: 'OK',
          headers: {},
          config
        }
      }
      if (config.url === '/analysis/similar-cases') {
        return { data: SIMILAR_PAYLOAD, status: 200, statusText: 'OK', headers: {}, config }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })

    renderAt('/analysis/case-a')
    const section = similarSection()
    const input = section.querySelector('input') as HTMLInputElement

    const pullButton = [...section.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Pull from current case')
    ) as HTMLButtonElement
    fireEvent.click(pullButton)

    // The derived top-frequency concept fills the form (manual entry stays a
    // channel: the earlier manual value would win only if it existed).
    await waitFor(() => expect(input.value).toBe('违约责任'))
    await submitSimilarQuery(input.value, requests)

    const body = readJsonBody(requests.find((r) => r.url === '/analysis/similar-cases'))
    expect(body.query).toBe('违约责任')
  })

  test('an unconfigured source is shown per segment without failing the panel', async () => {
    const requests: { url: string }[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      requests.push({ url: config.url })
      if (config.url === '/analysis/similar-cases') {
        return {
          data: {
            cases: [],
            updates: [],
            meta: { devnors: { status: 'unconfigured', n: 0 }, anysearch: { status: 'ok', n: 1 } },
            elapsed_ms: 5
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config
        }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })

    renderAt('/analysis/case-a')
    await submitSimilarQuery('买卖合同', requests)

    // The unconfigured segment shows its grayed-out hint; the ok segment
    // still reports status — no crash, no error text.
    const section = similarSection()
    expect(section.textContent).toContain('Not configured — see settings')
    expect(section.textContent).toContain('ok')
  })

  test('citing a case writes it through the native documents chain', async () => {
    const requests: { url: string; body: unknown }[] = []
    let pipelineStatusCalls = 0
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      requests.push({ url: config.url, body: config.data })
      if (config.url === '/analysis/similar-cases') {
        return { data: SIMILAR_PAYLOAD, status: 200, statusText: 'OK', headers: {}, config }
      }
      // waitForPipelineIdle: busy once so the start window breaks, then idle
      // so the wait resolves instead of polling for its full timeout.
      if (config.url === '/documents/pipeline_status') {
        pipelineStatusCalls += 1
        return { data: { busy: pipelineStatusCalls === 1 }, status: 200, statusText: 'OK', headers: {}, config }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })

    renderAt('/analysis/case-a')
    await submitSimilarQuery('买卖合同 违约责任', requests)
    await waitFor(() => expect(similarSection().querySelectorAll('article').length).toBe(2))

    const citeButton = similarSection().querySelector('article button') as HTMLButtonElement
    fireEvent.click(citeButton)

    // The case card reaches the KB as /documents/text, then enters the
    // pipeline through /documents/scan with the workspace header.
    await waitFor(() => expect(requests.some((r) => r.url === '/documents/text')).toBe(true))
    // axios serializes the body before the adapter runs, so re-read it.
    const textBody = requests.find((r) => r.url === '/documents/text')?.body
    const text =
      typeof textBody === 'string'
        ? (JSON.parse(textBody) as { text?: string }).text
        : (textBody as { text?: string } | undefined)?.text
    expect(text).toContain('合同纠纷案')
    expect(requests.some((r) => r.url === '/documents/scan')).toBe(true)
  })
})
