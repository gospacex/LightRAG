import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/render'
import * as apiModule from '@/api/lightrag'
import EvidenceFileList from './EvidenceFileList'
import type { EvidenceStage } from './evidenceFiles'

/**
 * The three stage lists must differ in what they expose: original evidence is
 * read-only, cleaning alone offers the md editor, OKF alone offers its derived
 * summary. The API is stubbed through the real axios adapter so the request
 * interceptors (including the workspace header) still run.
 */
const DOCS = [
  {
    id: 'doc-pending',
    content_summary: '',
    content_length: 100,
    status: 'pending',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    file_path: 'inputs/合同.pdf'
  },
  {
    id: 'doc-converted',
    content_summary: '',
    content_length: 200,
    status: 'processed',
    created_at: '2026-01-02',
    updated_at: '2026-01-02',
    file_path: 'inputs/证言.docx',
    chunks_count: 0
  },
  {
    id: 'doc-okf',
    content_summary: '',
    content_length: 300,
    status: 'processed',
    created_at: '2026-01-03',
    updated_at: '2026-01-03',
    file_path: 'inputs/笔录.txt',
    chunks_count: 4
  }
]

const stubAdapter = () => {
  apiModule.__setAxiosAdapterForTests(async (config: any) => ({
    data: config.url === '/documents/paginated'
      ? {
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
      : {},
    status: 200,
    statusText: 'OK',
    headers: {},
    config
  }))
}

afterEach(() => {
  cleanup()
  apiModule.__setAxiosAdapterForTests(undefined)
})

const renderList = (stage: EvidenceStage, callbacks: {
  onEdit?: (document: any) => void
  onViewOkf?: (document: any) => void
  onPreview?: (document: any) => void
} = {}) =>
  renderWithProviders(
    <EvidenceFileList
      stage={stage}
      reloadNonce={0}
      onPreview={callbacks.onPreview ?? (() => {})}
      onEdit={callbacks.onEdit ?? (() => {})}
      onViewOkf={callbacks.onViewOkf ?? (() => {})}
    />
  )

const waitForList = () => waitFor(() => expect(screen.getByRole('list')).toBeTruthy())

describe('evidence stage file lists', () => {
  test('源证 lists original filenames, read-only, with no edit action', async () => {
    stubAdapter()
    renderList('raw')
    await waitForList()

    const list = within(screen.getByRole('list'))
    expect(list.getByText('合同.pdf')).toBeTruthy()
    expect(list.getByText('证言.docx')).toBeTruthy()
    expect(list.getAllByText('Read-only')).toHaveLength(3)
    expect(list.getAllByRole('button', { name: /^Preview:/ })).toHaveLength(3)
    expect(list.queryByRole('button', { name: /^Edit \.md:/ })).toBeNull()
    expect(list.queryByRole('button', { name: /^View OKF:/ })).toBeNull()
  })

  test('清洗 lists .md files and clicking one opens the editor', async () => {
    stubAdapter()
    const onEdit = (document: any) => expect(document.id).toBe('doc-converted')
    renderList('cleaning', { onEdit })
    await waitForList()

    const list = within(screen.getByRole('list'))
    expect(list.getByText('证言.md')).toBeTruthy()
    expect(list.getByText('笔录.md')).toBeTruthy()
    expect(list.queryByText('合同.pdf')).toBeNull()

    await userEvent.setup().click(list.getAllByRole('button', { name: 'Edit .md: 证言.md' })[0])
    expect(list.queryByRole('button', { name: /^Preview:/ })).toBeNull()
    expect(list.queryByRole('button', { name: /^Download:/ })).toBeNull()
  })

  test('OKF lists .okf artifacts and offers only the derived summary view', async () => {
    stubAdapter()
    const viewed: string[] = []
    renderList('okf', { onViewOkf: (document: any) => { viewed.push(document.id) } })
    await waitForList()

    const list = within(screen.getByRole('list'))
    expect(list.getByText('笔录.okf')).toBeTruthy()
    expect(list.queryByRole('button', { name: /^Edit \.md:/ })).toBeNull()
    expect(list.queryByRole('button', { name: /^Download:/ })).toBeNull()

    await userEvent.setup().click(list.getByRole('button', { name: 'View OKF: 笔录.okf' }))
    expect(viewed).toEqual(['doc-okf'])
  })
})
