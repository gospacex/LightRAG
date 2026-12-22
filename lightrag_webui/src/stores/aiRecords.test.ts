import { beforeEach, describe, expect, test } from 'bun:test'

import { useAiRecordsStore, type AiRecord } from './aiRecords'
import { AI_RECORDS_STORAGE_KEY } from '@/lib/storageKeys'

describe('useAiRecordsStore', () => {
  beforeEach(() => {
    localStorage.clear()
    useAiRecordsStore.setState({ records: [] })
  })

  test('saveRecord stores one pair newest first and removes it again', () => {
    const saved = useAiRecordsStore.getState().saveRecord({
      question: '谁付了钱？',
      answer: '原告付款。',
      case: '案件A'
    })
    expect(saved).toBe(true)

    const records = useAiRecordsStore.getState().records
    expect(records).toHaveLength(1)
    expect(records[0].question).toBe('谁付了钱？')
    expect(records[0].answer).toBe('原告付款。')
    expect(records[0].case).toBe('案件A')
    // newest first: the array order IS the display order
    useAiRecordsStore.getState().saveRecord({ question: '第二个问题', answer: '第二个回答', case: '案件A' })
    expect(useAiRecordsStore.getState().records[0].question).toBe('第二个问题')

    useAiRecordsStore.getState().removeRecord(records[0].id)
    expect(useAiRecordsStore.getState().records).toHaveLength(1)
    expect(useAiRecordsStore.getState().records[0].question).toBe('第二个问题')
  })

  test('an identical question+answer pair is saved once', () => {
    const pair = { question: '谁付了钱？', answer: '原告付款。', case: '案件A' }
    expect(useAiRecordsStore.getState().saveRecord(pair)).toBe(true)
    // the CASE is not part of the dedupe key: a pair asked under two cases is
    // still one pair by the owner's rule
    expect(useAiRecordsStore.getState().saveRecord({ ...pair, case: '案件B' })).toBe(false)
    expect(useAiRecordsStore.getState().records).toHaveLength(1)

    // a different answer is a different pair
    expect(
      useAiRecordsStore.getState().saveRecord({ ...pair, answer: '被告付款。' })
    ).toBe(true)
    expect(useAiRecordsStore.getState().records).toHaveLength(2)

    // trailing whitespace does not slip past the dedupe
    expect(
      useAiRecordsStore
        .getState()
        .saveRecord({ ...pair, question: '  谁付了钱？  ', answer: '原告付款。' })
    ).toBe(false)
  })

  test('records persist write-through under the boundary storage key', () => {
    useAiRecordsStore.getState().saveRecord({
      question: '谁付了钱？',
      answer: '原告付款。',
      case: '案件A'
    })
    useAiRecordsStore.getState().saveRecord({
      question: '谁签的字？',
      answer: '被告签字。',
      case: '案件B'
    })

    // The saved state is written straight into storage: the wire shape is
    // minimal (partialize keeps only records) and the boundary key holds it.
    const persisted = JSON.parse(
      localStorage.getItem(AI_RECORDS_STORAGE_KEY) as string
    ) as { state: { records: AiRecord[] } }
    expect(persisted.state.records).toHaveLength(2)
    expect(persisted.state.records[0].question).toBe('谁签的字？')
    expect(persisted.state.records[1].question).toBe('谁付了钱？')

    // Deletions persist too: the next load (a reload) sees the removal.
    useAiRecordsStore.getState().removeRecord(persisted.state.records[0].id)
    const afterRemove = JSON.parse(
      localStorage.getItem(AI_RECORDS_STORAGE_KEY) as string
    ) as { state: { records: AiRecord[] } }
    expect(afterRemove.state.records).toHaveLength(1)
    expect(afterRemove.state.records[0].question).toBe('谁付了钱？')
  })
})
