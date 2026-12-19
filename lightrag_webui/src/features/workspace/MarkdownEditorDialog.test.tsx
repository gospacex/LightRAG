import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/render'
import * as apiModule from '@/api/lightrag'
import MarkdownEditorDialog from './MarkdownEditorDialog'

const DOC: any = {
  id: 'doc-1',
  content_summary: '',
  content_length: 100,
  status: 'processed',
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  file_path: 'inputs/证言.docx',
  chunks_count: 0
}

/** Adapter answering the ext routes (GET markdown / PUT markdown / GET
 *  versions) and recording every call. `putStatus` simulates a save
 *  failure; the version list grows by one entry on every refetch (the
 *  panel re-reads it after a save). */
const stubAdapter = (putStatus = 200) => {
  const calls: { method?: string; url?: string; data?: unknown }[] = []
  apiModule.__setAxiosAdapterForTests(async (config: any) => {
    calls.push({ method: config.method, url: config.url, data: config.data })
    if (config.method === 'put') {
      if (putStatus !== 200) {
        throw {
          response: {
            status: putStatus,
            statusText: 'Conflict',
            data: { detail: 'stale' }
          },
          config: { url: config.url }
        }
      }
      return {
        data: {
          doc_id: 'doc-1',
          version: 2,
          timestamp: '2026-12-20T02:00:00',
          content_summary: '# 清洗后',
          size_bytes: 18
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config
      }
    }
    if (config.url === '/documents/doc-1/versions') {
      const prior = calls.filter((c) => c.url === '/documents/doc-1/versions').length
      const count = prior + 1
      return {
        data: {
          doc_id: 'doc-1',
          versions: Array.from({ length: count }, (_, i) => ({
            version: i + 1,
            timestamp: `2026-12-20T0${i + 1}:00:00`,
            content_summary: `版本 ${i + 1}`,
            size_bytes: 10 + i
          }))
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config
      }
    }
    return {
      data: '# 原始正文',
      status: 200,
      statusText: 'OK',
      headers: {},
      config
    }
  })
  return calls
}

afterEach(() => {
  cleanup()
  apiModule.__setAxiosAdapterForTests(undefined)
})

describe('MarkdownEditorDialog (data cleaning)', () => {
  test('edits the markdown body and saves it through the ext route', async () => {
    const calls = stubAdapter()
    const onSaved = () => expect(true).toBe(true)
    const onClose = () => expect(true).toBe(true)
    renderWithProviders(
      <MarkdownEditorDialog document={DOC} onClose={onClose} onSaved={onSaved} />
    )

    const editor = await waitFor(() => screen.getByRole('textbox'))
    expect((editor as HTMLTextAreaElement).value).toBe('# 原始正文')
    const user = userEvent.setup()
    await user.clear(editor)
    await user.type(editor, '# 清洗后')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'put')).toBe(true))
    const put = calls.find((call) => call.method === 'put')
    expect(put?.url).toBe('/documents/doc-1/markdown')
    expect(JSON.parse(String(put?.data))).toEqual({ markdown: '# 清洗后' })
  })

  test('a stale-token 409 (legacy fallback) reports the conflict instead of overwriting', async () => {
    stubAdapter(409)
    renderWithProviders(<MarkdownEditorDialog document={DOC} onClose={() => {}} />)

    const editor = await waitFor(() => screen.getByRole('textbox'))
    const user = userEvent.setup()
    await user.type(editor, ' 改动')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Content changed elsewhere')
  })

  test('closing with unsaved changes asks for confirmation', async () => {
    stubAdapter()
    let closed = false
    renderWithProviders(<MarkdownEditorDialog document={DOC} onClose={() => { closed = true }} />)

    const editor = await waitFor(() => screen.getByRole('textbox'))
    const user = userEvent.setup()
    await user.type(editor, ' 改动')
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(closed).toBe(false)
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeTruthy()
  })

  test('the version panel lists the history and shows the version a save records', async () => {
    const calls = stubAdapter()
    renderWithProviders(<MarkdownEditorDialog document={DOC} onClose={() => {}} />)

    // The panel reads GET versions on open and lists the placeholder entry.
    await waitFor(() =>
      expect(screen.getAllByText((_, el) => el?.textContent === 'v1').length).toBeGreaterThan(0)
    )
    expect(calls.some((call) => call.url === '/documents/doc-1/versions')).toBe(true)

    const user = userEvent.setup()
    const editor = screen.getByRole('textbox')
    await user.clear(editor)
    await user.type(editor, '# 清洗后')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    // The save re-reads the version list, which now carries the new entry.
    await waitFor(() =>
      expect(screen.getAllByText((_, el) => el?.textContent === 'v2').length).toBeGreaterThan(0)
    )
    const versionCalls = calls.filter((call) => call.url === '/documents/doc-1/versions')
    expect(versionCalls.length).toBe(2)
  })
})
