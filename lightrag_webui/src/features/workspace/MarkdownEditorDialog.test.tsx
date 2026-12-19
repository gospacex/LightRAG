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

/** Adapter that answers the markdown GET and records the PUT body. */
const stubAdapter = (putStatus = 200) => {
  const calls: { method?: string; url?: string; data?: unknown }[] = []
  apiModule.__setAxiosAdapterForTests(async (config: any) => {
    calls.push({ method: config.method, url: config.url, data: config.data })
    if (config.method === 'put' && putStatus !== 200) {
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
        content: config.method === 'put' ? JSON.parse(String(config.data)).content : '# 原始正文',
        format: 'markdown',
        doc_id: 'doc-1',
        updated_at: config.method === 'put' ? 'token-2' : 'token-1'
      },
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
  test('edits the markdown body and saves it back with the CAS token', async () => {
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
    expect(put?.url).toBe('/documents/doc-1/content')
    expect(JSON.parse(String(put?.data))).toEqual({
      content: '# 清洗后',
      updated_at: 'token-1'
    })
  })

  test('a stale token (409) reports the conflict instead of overwriting', async () => {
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
})
