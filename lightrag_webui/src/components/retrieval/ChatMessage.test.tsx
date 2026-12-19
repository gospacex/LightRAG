/// <reference types="bun" />
import { afterEach, beforeAll, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'

import { renderWithProviders } from '@/test/render'
import { ChatMessage } from './ChatMessage'

// ChatMessage loads its KaTeX plugins through a dynamic import on mount; warm
// the modules so the act() around the render flushes that state update.
beforeAll(async () => {
  await import('katex/contrib/mhchem')
  await import('katex/contrib/copy-tex')
  await import('rehype-katex')
})

afterEach(cleanup)

/**
 * Models write formulas with the LaTeX delimiters \( ... \) and \[ ... \] as
 * often as with dollars. Markdown alone reads "\(" as an escaped parenthesis
 * and prints the formula's source, so the math plugin must read both forms,
 * and only where Markdown reads prose.
 */
const ANSWER = [
  // A lone price dollar beside a formula must stay text.
  'At $5 each, the cost is \\(T_{\\text{extract}}\\) tokens.',
  '',
  'Dollar formulas keep working: $x^2$ calls.',
  '',
  '\\[',
  'E = mc^2',
  '\\]',
  '',
  '> \\[',
  '> a = b',
  '> + c',
  '> \\]',
  '',
  // Not prose: none of these may become a formula or change.
  'Write `\\(code\\)` or see [Function](https://example.com/Function_\\(mathematics\\)).',
  '',
  '```tex',
  '\\(fenced\\) \\[block\\]',
  '```',
  '',
  // Still streaming: an unclosed delimiter is text, and takes nothing after it.
  'Unclosed \\(T_{ext and the tail.'
].join('\n')

test('formulas in LaTeX delimiters render in the answer and in the reasoning', async () => {
  // Inside act, so the plugin-loaded state update is flushed with the render.
  const { container } = await act(async () =>
    renderWithProviders(
      <ChatMessage
        message={{
          id: 'a1',
          role: 'assistant',
          content: '',
          thinkingContent: 'Check \\(a_1\\) first.',
          displayContent: ANSWER,
          thinkingTime: 1
        }}
      />
    )
  )

  const formulas = (selector: string) =>
    Array.from(container.querySelectorAll(selector), (node) =>
      node.querySelector('annotation')?.textContent?.trim()
    )

  await waitFor(() => expect(formulas('.katex')).toHaveLength(4))
  expect(formulas('.katex')).toEqual(['T_{\\text{extract}}', 'x^2', 'E = mc^2', 'a = b\n+ c'])
  // The \[ ... \] blocks are display formulas, the others inline.
  expect(formulas('.katex-display .katex')).toEqual(['E = mc^2', 'a = b\n+ c'])

  const text = container.textContent ?? ''
  expect(text.includes('At $5 each, the cost is')).toBe(true)
  expect(text.includes('\\(code\\)')).toBe(true)
  expect(text.includes('\\(fenced\\) \\[block\\]')).toBe(true)
  expect(text.includes('Unclosed (T_{ext and the tail.')).toBe(true)
  expect(Array.from(container.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual([
    'https://example.com/Function_(mathematics)'
  ])

  // The reasoning block starts collapsed next to an answer.
  fireEvent.click(container.querySelector<HTMLElement>('.cursor-pointer')!)
  await waitFor(() => expect(formulas('.katex')).toContain('a_1'))
})

test('an answer carrying chunk-level references renders a provenance card', async () => {
  const { container } = await act(async () =>
    renderWithProviders(
      <ChatMessage
        message={{
          id: 'a2',
          role: 'assistant',
          content: '',
          displayContent: '转让对价3000万元。',
          responseTime: 1.2,
          references: [
            {
              reference_id: 'doc-seed#chunk-000',
              file_path: 'seed-deed.md',
              content: ['2024年11月，华甲公司向乙公司收购股权，转让对价3000万元。'],
              chunk_indices: [3]
            }
          ]
        }}
      />
    )
  )

  const text = container.textContent ?? ''
  // The card names the source file and the reference id...
  expect(text.includes('seed-deed.md')).toBe(true)
  expect(text.includes('doc-seed#chunk-000')).toBe(true)
  // ...and shows the chunk text with its position in the answering prompt.
  expect(text.includes('2024年11月，华甲公司向乙公司收购股权，转让对价3000万元。')).toBe(true)
  const chunkBadges = container.querySelectorAll('.font-mono')
  expect(chunkBadges.length).toBe(1)
  expect(chunkBadges[0].textContent?.trim()).toBe('#3')
  // A message without references renders no card.
  const bare = await act(async () =>
    renderWithProviders(
      <ChatMessage
        message={{ id: 'a3', role: 'assistant', content: '', displayContent: 'no refs' }}
      />
    )
  )
  expect(bare.container.textContent?.includes('seed-deed.md')).toBe(false)
})
