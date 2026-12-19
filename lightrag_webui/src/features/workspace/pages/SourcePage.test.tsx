import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/render'
import * as apiModule from '@/api/lightrag'
import SourcePage from './SourcePage'

/** Three stages, three different artifact lists — the 证据 page contract. */
const DOCS = [
  {
    id: 'doc-original',
    content_summary: '',
    content_length: 100,
    status: 'pending',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    file_path: 'inputs/合同.pdf'
  },
  {
    id: 'doc-md',
    content_summary: '',
    content_length: 200,
    status: 'processed',
    created_at: '2026-01-02',
    updated_at: '2026-01-02',
    file_path: 'inputs/证言.docx',
    chunks_count: 2
  }
]

const stubAdapter = () => {
  apiModule.__setAxiosAdapterForTests(async (config: any) => {
    let data: unknown = {}
    if (config.url === '/documents/stats') {
      data = {
        total: 2,
        markdown_converted: 1,
        okf_ready: 1,
        storage_usage: { documents: 2, media: 0 }
      }
    } else if (config.url === '/documents/paginated') {
      data = {
        documents: DOCS,
        pagination: {
          page: 1,
          page_size: 50,
          total_count: DOCS.length,
          total_pages: 1,
          has_next: false,
          has_prev: false
        }
      }
    } else if (config.url?.includes('/content')) {
      data = {
        content: '# 证言正文',
        format: 'markdown',
        doc_id: 'doc-md',
        updated_at: 'token-1'
      }
    } else if (config.url === '/documents/doc-md/markdown') {
      data = '# 证言正文'
    } else if (config.url === '/documents/doc-md/versions') {
      data = {
        doc_id: 'doc-md',
        versions: [
          { version: 1, timestamp: '2026-01-02T00:00:00', content_summary: '# 证言正文', size_bytes: 15 }
        ]
      }
    }
    return { data, status: 200, statusText: 'OK', headers: {}, config }
  })
}

afterEach(() => {
  cleanup()
  apiModule.__setAxiosAdapterForTests(undefined)
})

describe('SourcePage (证据) three-stage tabs', () => {
  test('shows the three stage tabs with the raw list active by default', async () => {
    stubAdapter()
    renderWithProviders(<SourcePage />)

    expect(screen.getByRole('tab', { name: 'Source evidence' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Cleaning' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'OKF' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Source evidence' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Original evidence files - read-only, cannot be edited')).toBeTruthy()
    expect(await screen.findByRole('list')).toBeTruthy()
    expect(screen.getByText('合同.pdf')).toBeTruthy()
    // Upload evidence belongs only to the 源证 stage.
    expect(screen.getByText('Drag in or pick material files; the batch uploads one by one.')).toBeTruthy()
  })

  test('switching to 清洗 hides upload and lets an md file open the editor', async () => {
    stubAdapter()
    const user = userEvent.setup()
    renderWithProviders(<SourcePage />)
    await screen.findByRole('list')

    await user.click(screen.getByRole('tab', { name: 'Cleaning' }))
    expect(screen.getByText('Converted to Markdown - click an .md file to edit (data cleaning)')).toBeTruthy()
    expect(screen.queryByText('Drag in or pick material files; the batch uploads one by one.')).toBeNull()

    const editButtons = await screen.findAllByRole('button', { name: 'Edit .md: 证言.md' })
    await user.click(editButtons[0])
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.getByRole('textbox')).toBeTruthy()
  })

  test('OKF tab shows derived artifacts and no edit path', async () => {
    stubAdapter()
    const user = userEvent.setup()
    renderWithProviders(<SourcePage />)
    await screen.findByRole('list')

    await user.click(screen.getByRole('tab', { name: 'OKF' }))
    expect(screen.getByText('OKF artifacts converted from Markdown - read-only')).toBeTruthy()
    const list = await screen.findByRole('list')
    expect(list.textContent).toContain('证言.okf')
    expect(screen.queryByRole('button', { name: /^Edit \.md:/ })).toBeNull()
  })
})
