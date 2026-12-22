import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createSelectors } from '@/lib/utils'
import { AI_RECORDS_STORAGE_KEY } from '@/lib/storageKeys'

/**
 * Saved AI Q&A records (the 资料 page's AI记录 tab).
 *
 * A record is one saved question+answer pair with the case it was answered
 * against and the save time. The 分析 page's message list offers a save
 * action on each question and each completed answer; the pair is stored as
 * ONE record whatever side the action was taken from (see
 * WorkspaceQueryView's save handler).
 *
 * Persistence follows the other small local stores' pattern (zustand
 * persist, localStorage, partialize keeps the wire shape minimal). Records
 * are newest-first in the array order so the list renders them in order.
 *
 * Persist is write-through: every mutation rewrites storage, so records
 * survive a browser reload (the store rehydrates from storage on creation).
 * A store reset does NOT resurrect data — a `setState` update rewrites the
 * same storage — so losing data this way is not a persistence scenario.
 *
 * Dedupe rule (owner): an identical question+answer pair is saved once — a
 * second save of the same pair is a no-op with a toast, so re-answering the
 * same question never doubles the list. The CASE is not part of the key
 * (a pair asked under two cases is still "the same pair" by the owner's
 * rule; the record keeps the case it was first saved under).
 */
export interface AiRecord {
  id: string
  question: string
  answer: string
  /** The case the pair was answered under; empty = the server's default
   *  workspace (no case selected anywhere). */
  case: string
  savedAt: string
}

export interface AiRecordsState {
  records: AiRecord[]
  /** Save one pair; false when an identical question+answer pair already
   *  exists (the caller toasts the no-op instead of failing). */
  saveRecord: (record: Omit<AiRecord, 'id' | 'savedAt'>) => boolean
  removeRecord: (id: string) => void
}

/** Identical by the owner's rule: the pair's question and answer, nothing
 * else. Compared trimmed so a re-saved pair with stray whitespace does not
 * slip past the dedupe. */
const samePair = (a: AiRecord, question: string, answer: string): boolean =>
  a.question.trim() === question.trim() && a.answer.trim() === answer.trim()

export const useAiRecordsStore = createSelectors(
  create<AiRecordsState>()(
    persist(
      (set, get) => ({
        records: [],
        saveRecord: (record) => {
          const exists = get().records.some((entry) =>
            samePair(entry, record.question, record.answer)
          )
          if (exists) return false
          set({
            records: [
              {
                ...record,
                id: crypto.randomUUID(),
                savedAt: new Date().toISOString()
              },
              ...get().records
            ]
          })
          return true
        },
        removeRecord: (id) =>
          set((state) => ({ records: state.records.filter((entry) => entry.id !== id) }))
      }),
      {
        name: AI_RECORDS_STORAGE_KEY,
        partialize: (state) => ({ records: state.records })
      }
    )
  )
)
