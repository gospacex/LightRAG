import { afterEach, beforeAll, describe, expect, test } from 'bun:test'

type DocumentsRequest = {
  status_filter?: 'pending' | 'processing' | 'preprocessed' | 'processed' | 'failed' | null
  page: number
  page_size: number
  sort_field: 'created_at' | 'updated_at' | 'id' | 'file_path'
  sort_direction: 'asc' | 'desc'
}

type LightragApiModule = typeof import('./lightrag')

const storageMock = () => {
  const data = new Map<string, string>()

  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
    clear: () => {
      data.clear()
    }
  }
}

let apiModule: LightragApiModule

beforeAll(async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: storageMock(),
    configurable: true
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storageMock(),
    configurable: true
  })

  apiModule = await import('./lightrag')
})

afterEach(() => {
  apiModule.__resetPaginatedDocumentRequestsForTests()
})

describe('getDocumentsPaginated', () => {
  test('issues a fresh request after aborting a timed-out in-flight request', async () => {
    const request: DocumentsRequest = {
      status_filter: null,
      page: 1,
      page_size: 20,
      sort_field: 'updated_at',
      sort_direction: 'desc'
    }

    let callCount = 0
    const resolvers: Array<(value: any) => void> = []

    apiModule.__setPaginatedDocumentsPostForTests((_request, controller) => {
      callCount += 1

      return new Promise((resolve, reject) => {
        resolvers.push(resolve)
        controller.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
    })

    const firstRequest = apiModule.getDocumentsPaginated(request)
    const secondRequest = apiModule.getDocumentsPaginated(request)

    expect(callCount).toBe(1)

    apiModule.abortDocumentsPaginated(request)
    const [firstResult, secondResult] = await Promise.allSettled([
      firstRequest,
      secondRequest
    ])
    expect(firstResult.status).toBe('rejected')
    expect(secondResult.status).toBe('rejected')

    const thirdRequest = apiModule.getDocumentsPaginated(request)
    expect(callCount).toBe(2)

    resolvers[1]({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })

    await expect(thirdRequest).resolves.toEqual({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })
  })

  test('times out hanging requests and allows a fresh retry', async () => {
    const request: DocumentsRequest = {
      status_filter: null,
      page: 1,
      page_size: 20,
      sort_field: 'updated_at',
      sort_direction: 'desc'
    }

    let callCount = 0
    const resolvers: Array<(value: any) => void> = []

    apiModule.__setPaginatedDocumentsPostForTests((_request, controller) => {
      callCount += 1

      return new Promise((resolve, reject) => {
        resolvers.push(resolve)
        controller.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
    })

    await expect(
      apiModule.getDocumentsPaginatedWithTimeout(request, 1)
    ).rejects.toThrow('Document fetch timeout')

    expect(callCount).toBe(1)

    const retryRequest = apiModule.getDocumentsPaginated(request)
    expect(callCount).toBe(2)

    resolvers[1]({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })

    await expect(retryRequest).resolves.toEqual({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })
  })

  test('does not abort a shared request when only one timeout subscriber expires', async () => {
    const request: DocumentsRequest = {
      status_filter: null,
      page: 1,
      page_size: 20,
      sort_field: 'updated_at',
      sort_direction: 'desc'
    }

    let callCount = 0
    let resolveSharedRequest: ((value: any) => void) | undefined
    let abortCount = 0

    apiModule.__setPaginatedDocumentsPostForTests((_request, controller) => {
      callCount += 1

      return new Promise((resolve, reject) => {
        resolveSharedRequest = resolve
        controller.signal.addEventListener(
          'abort',
          () => {
            abortCount += 1
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true }
        )
      })
    })

    const shortTimeoutRequest = apiModule.getDocumentsPaginatedWithTimeout(request, 1)
    const longTimeoutRequest = apiModule.getDocumentsPaginatedWithTimeout(request, 100)

    await expect(shortTimeoutRequest).rejects.toThrow('Document fetch timeout')

    expect(callCount).toBe(1)
    expect(abortCount).toBe(0)

    resolveSharedRequest?.({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })

    await expect(longTimeoutRequest).resolves.toEqual({
      documents: [],
      pagination: {
        page: 1,
        page_size: 20,
        total_count: 0,
        total_pages: 0,
        has_next: false,
        has_prev: false
      },
      status_counts: { all: 0 }
    })
  })
})

describe('isUserAbortError', () => {
  // Regression: the Stop button must suppress query cancellation everywhere it
  // surfaces — both the main stream catch and the guest-token retry catch (which
  // otherwise redirects an aborting guest to the login page). Both sites share
  // this predicate, so locking down its behavior guards both fixes.
  test('treats an aborted signal as a user abort regardless of the error', () => {
    const controller = new AbortController()
    controller.abort()
    expect(apiModule.isUserAbortError(controller.signal, new Error('boom'))).toBe(true)
  })

  test('treats an AbortError as a user abort even when the signal is absent', () => {
    const abortError = new DOMException('Aborted', 'AbortError')
    expect(apiModule.isUserAbortError(undefined, abortError)).toBe(true)
  })

  test('does not treat a real failure on a live signal as a user abort', () => {
    const controller = new AbortController()
    expect(apiModule.isUserAbortError(controller.signal, new Error('network down'))).toBe(false)
    expect(apiModule.isUserAbortError(undefined, new Error('network down'))).toBe(false)
  })
})

describe('response interceptor', () => {
  test('an HTTP failure carries its status, not just a formatted message', async () => {
    // The interceptor rewrites every non-401 AxiosError into a plain Error.
    // Without the status as a property, callers that branch on it (the
    // document list treats a 4xx as permanent and must not let it trip the
    // refresh circuit breaker) see only `undefined` and fall back to
    // "unknown, retry".
    apiModule.__setAxiosAdapterForTests(async () => {
      throw {
        response: {
          status: 404,
          statusText: 'Not Found',
          data: { detail: 'no such workspace' }
        },
        config: { url: '/documents/pipeline_status' }
      }
    })

    try {
      const failure = await apiModule
        .getPipelineStatus()
        .then(() => null)
        .catch((error: unknown) => error as Error & { status?: number })

      expect(failure).toBeInstanceOf(Error)
      expect(failure?.status).toBe(404)
      expect(failure?.message).toContain('404 Not Found')
      expect(failure?.message).toContain('no such workspace')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('toHttpRequestError builds the same shape directly', () => {
    const error = apiModule.toHttpRequestError(422, 'Unprocessable Entity', { detail: 'bad' }, '/documents/paginated')

    expect(error.status).toBe(422)
    expect(error.message).toContain('422 Unprocessable Entity')
    expect(error.message).toContain('/documents/paginated')
  })
})

describe('request interceptor workspace header', () => {
  const makeResponse = (data: unknown) => async (config: any) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  })

  afterEach(async () => {
    apiModule.__setAxiosAdapterForTests(undefined)
    const { useWorkspaceStore } = await import('@/stores/workspace')
    useWorkspaceStore.setState({ workspace: '' })
  })

  test('a selected workspace rides on every supported request', async () => {
    const { useWorkspaceStore } = await import('@/stores/workspace')
    useWorkspaceStore.setState({ workspace: 'ws_one' })

    let seenHeaders: any
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      seenHeaders = config.headers.toJSON()
      return makeResponse({ ok: true })(config)
    })

    await apiModule.getPipelineStatus()

    expect(seenHeaders['LIGHTRAG-WORKSPACE']).toBe('ws_one')
  })

  test('no selection means no header, so the backend keeps its default', async () => {
    let seenHeaders: any
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      seenHeaders = config.headers.toJSON()
      return makeResponse({ ok: true })(config)
    })

    await apiModule.getPipelineStatus()

    expect(seenHeaders['LIGHTRAG-WORKSPACE']).toBeUndefined()
  })

  test('skip-interceptor requests carry no workspace despite a selection', async () => {
    const { useWorkspaceStore } = await import('@/stores/workspace')
    useWorkspaceStore.setState({ workspace: 'ws_one' })

    let loginHeaders: any
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      loginHeaders = config.headers.toJSON()
      return makeResponse({ access_token: 'user-token', token_type: 'bearer' })(config)
    })

    await apiModule.loginToServer('user', 'password')

    expect(loginHeaders['LIGHTRAG-WORKSPACE']).toBeUndefined()
    expect(loginHeaders['Authorization']).toBeUndefined()
  })
})

describe('ai content notice flag', () => {
  const makeResponse = (data: unknown) => async (config: any) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    config
  })

  afterEach(() => {
    apiModule.__setAxiosAdapterForTests(undefined)
  })

  test('/auth-status carries the deployment flag into the store', async () => {
    const { useAiContentNoticeStore } = await import('@/stores/aiContentNotice')
    useAiContentNoticeStore.setState({ enabled: false })

    apiModule.__setAxiosAdapterForTests(
      makeResponse({
        auth_configured: false, api_key_configured: false,
        access_token: 'guest-token',
        ai_content_notice_enabled: true
      })
    )

    await apiModule.getAuthStatus()

    expect(useAiContentNoticeStore.getState().enabled).toBe(true)
  })

  test('/login does not send a stale bearer token', async () => {
    localStorage.setItem('LIGHTRAG-API-TOKEN', 'stale-token')
    let loginHeaders: any
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      loginHeaders = config.headers.toJSON()
      return makeResponse({ access_token: 'user-token', token_type: 'bearer' })(config)
    })

    await apiModule.loginToServer('user', 'password')

    expect(loginHeaders.Authorization).toBeUndefined()
    expect(loginHeaders['X-API-Key']).toBeUndefined()
    expect(loginHeaders['X-Skip-Interceptor']).toBeUndefined()
  })

  test('/login carries the deployment flag into the store', async () => {
    const { useAiContentNoticeStore } = await import('@/stores/aiContentNotice')
    useAiContentNoticeStore.setState({ enabled: false })

    apiModule.__setAxiosAdapterForTests(
      makeResponse({
        access_token: 'user-token',
        token_type: 'bearer',
        ai_content_notice_enabled: true
      })
    )

    await apiModule.loginToServer('user', 'password')

    expect(useAiContentNoticeStore.getState().enabled).toBe(true)
  })
})

describe('persistCaseLane (kanban drag persistence)', () => {
  type Call = { method?: string; url?: string; data?: unknown }

  const makeResponse = (data: unknown) => async (config: any) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  })

  test('a registered case is moved with a single PUT of the new status', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url, data: config.data })
      return makeResponse({ workspace: 'case-a', status: '审理中' })(config)
    })
    try {
      await apiModule.persistCaseLane('case-a', '审理中')
      expect(calls).toHaveLength(1)
      expect(calls[0].method).toBe('put')
      expect(calls[0].url).toBe('/cases/case-a')
      expect(JSON.parse(String(calls[0].data))).toEqual({ status: '审理中' })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('an unregistered case is created directly at the target status', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url, data: config.data })
      if (config.method === 'put') {
        // Mirrors the response interceptor: AxiosError becomes HttpRequestError.
        throw {
          response: { status: 404, statusText: 'Not Found', data: { detail: 'not a case' } },
          config: { url: config.url }
        }
      }
      return { data: {}, status: 201, statusText: 'Created', headers: {}, config }
    })
    try {
      await apiModule.persistCaseLane('case-a', '已结案')
      expect(calls.map((call) => call.method)).toEqual(['put', 'post'])
      expect(calls[1].url).toBe('/cases')
      expect(JSON.parse(String(calls[1].data))).toEqual({
        case_id: 'case-a', title: 'case-a', status: '已结案'
      })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a non-404 failure is not swallowed into a create', async () => {
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      throw {
        response: { status: 500, statusText: 'Server Error', data: {} },
        config: { url: config.url }
      }
    })
    try {
      const failure = await apiModule
        .persistCaseLane('case-a', '审理中')
        .then(() => null)
        .catch((error: unknown) => error as Error & { status?: number })
      expect(failure?.status).toBe(500)
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('the server-default case (empty name) issues no request', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ url: config.url })
      return makeResponse({})(config)
    })
    try {
      await apiModule.persistCaseLane('', '调查中')
      expect(calls).toEqual([])
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })
})

describe('patchDocumentStatus (kanban lane mirroring)', () => {
  type Call = { method?: string; url?: string; data?: unknown; headers?: Record<string, string> }

  test('PATCHes the lane into document metadata under the dragged doc workspace', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({
        method: config.method,
        url: config.url,
        data: config.data,
        headers: config.headers.toJSON()
      })
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })
    try {
      await apiModule.patchDocumentStatus(
        'doc-1',
        'case-a',
        { status: 'archived', version: 3, updated_at: '2026-12-01T00:00:00' }
      )
      expect(calls).toHaveLength(1)
      expect(calls[0].method).toBe('patch')
      expect(calls[0].url).toBe('/documents/doc-1/status')
      expect(JSON.parse(String(calls[0].data))).toEqual({
        status: 'archived',
        version: 3,
        updated_at: '2026-12-01T00:00:00'
      })
      expect(calls[0].headers?.['LIGHTRAG-WORKSPACE']).toBe('case-a')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('an archived lane name is part of the mirrored vocabulary', async () => {
    // The backend's KanbanLaneStatus (PR #16) gains ARCHIVED; the client must
    // accept it. A typo here fails compilation, so also exercise it at runtime.
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ url: config.url, data: config.data })
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    })
    try {
      await apiModule.patchDocumentStatus('doc-2', 'case-b', { status: 'archived' })
      expect(calls[0].url).toBe('/documents/doc-2/status')
      expect(JSON.parse(String(calls[0].data))).toEqual({ status: 'archived' })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })
})

describe('markdown read/save + versions (evidence cleaning)', () => {
  type Call = { method?: string; url?: string; params?: unknown; data?: unknown }

  const ok = (data: unknown) => async (config: any) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  })

  test('getDocumentMarkdown reads the text/plain body as a raw string', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url })
      return ok('# 证据\n正文')(config)
    })
    try {
      const markdown = await apiModule.getDocumentMarkdown('doc-1')
      expect(markdown).toBe('# 证据\n正文')
      expect(calls[0].method).toBe('get')
      expect(calls[0].url).toBe('/documents/doc-1/markdown')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a non-string markdown body is rejected rather than used as the editor body', async () => {
    apiModule.__setAxiosAdapterForTests(ok({ content: '# 证据' }))
    try {
      const failure = await apiModule
        .getDocumentMarkdown('doc-1')
        .then(() => null)
        .catch((error: unknown) => error as Error)
      expect(failure?.message).toContain('Unexpected markdown content response')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a server without the ext route falls back to the legacy content envelope', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url, params: config.params })
      if (config.url === '/documents/doc-1/markdown') {
        throw {
          response: { status: 404, statusText: 'Not Found', data: {} },
          config: { url: config.url }
        }
      }
      return ok({
        content: '# 证据\n正文',
        format: 'markdown',
        doc_id: 'doc-1',
        updated_at: '2026-12-20T01:00:00'
      })(config)
    })
    try {
      const markdown = await apiModule.getDocumentMarkdown('doc-1')
      expect(markdown).toBe('# 证据\n正文')
      expect(calls[0].url).toBe('/documents/doc-1/markdown')
      expect(calls[1].url).toBe('/documents/doc-1/content')
      expect(calls[1].params).toEqual({ format: 'markdown' })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('saveDocumentMarkdown PUTs the markdown body to the ext route', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url, data: config.data })
      return ok({
        doc_id: 'doc-1',
        version: 3,
        timestamp: '2026-12-20T02:00:00',
        content_summary: 'cleaned',
        size_bytes: 7
      })(config)
    })
    try {
      const saved = await apiModule.saveDocumentMarkdown('doc-1', 'cleaned')
      expect(saved.version).toBe(3)
      expect(saved.timestamp).toBe('2026-12-20T02:00:00')
      expect(saved.size_bytes).toBe(7)
      expect(calls[0].method).toBe('put')
      expect(calls[0].url).toBe('/documents/doc-1/markdown')
      expect(JSON.parse(String(calls[0].data))).toEqual({ markdown: 'cleaned' })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a server without the ext route falls back to the legacy unconditional PUT', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url, data: config.data })
      if (config.url === '/documents/doc-1/markdown') {
        throw {
          response: { status: 404, statusText: 'Not Found', data: {} },
          config: { url: config.url }
        }
      }
      return ok({
        content: 'cleaned',
        format: 'markdown',
        doc_id: 'doc-1',
        updated_at: '2026-12-20T02:00:00'
      })(config)
    })
    try {
      const saved = await apiModule.saveDocumentMarkdown('doc-1', 'cleaned')
      expect(saved.version).toBe(0)
      expect(calls[0].url).toBe('/documents/doc-1/markdown')
      expect(calls[1].url).toBe('/documents/doc-1/content')
      expect(JSON.parse(String(calls[1].data))).toEqual({ content: 'cleaned' })
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a 409 on the ext route surfaces instead of falling back', async () => {
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      if (config.method === 'put') {
        throw {
          response: { status: 409, statusText: 'Conflict', data: { detail: 'stale' } },
          config: { url: config.url }
        }
      }
      return ok('body')(config)
    })
    try {
      const failure = await apiModule
        .saveDocumentMarkdown('doc-1', 'cleaned')
        .then(() => null)
        .catch((error: unknown) => error as Error & { status?: number })
      expect(failure?.status).toBe(409)
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('getDocumentVersions maps the envelope to the entry array', async () => {
    const calls: Call[] = []
    apiModule.__setAxiosAdapterForTests(async (config: any) => {
      calls.push({ method: config.method, url: config.url })
      return ok({
        doc_id: 'doc-1',
        versions: [
          { version: 1, timestamp: '2026-12-20T01:00:00', content_summary: 'first', size_bytes: 5 },
          { version: 2, timestamp: '2026-12-20T02:00:00', content_summary: 'second', size_bytes: 6 }
        ]
      })(config)
    })
    try {
      const versions = await apiModule.getDocumentVersions('doc-1')
      expect(versions).toHaveLength(2)
      expect(versions[1].version).toBe(2)
      expect(calls[0].method).toBe('get')
      expect(calls[0].url).toBe('/documents/doc-1/versions')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })

  test('a malformed versions envelope is rejected', async () => {
    apiModule.__setAxiosAdapterForTests(ok({ doc_id: 'doc-1' }))
    try {
      const failure = await apiModule
        .getDocumentVersions('doc-1')
        .then(() => null)
        .catch((error: unknown) => error as Error)
      expect(failure?.message).toContain('Unexpected versions response')
    } finally {
      apiModule.__setAxiosAdapterForTests(undefined)
    }
  })
})
