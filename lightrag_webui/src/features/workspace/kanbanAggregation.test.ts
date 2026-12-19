import { describe, expect, test } from 'bun:test'
import {
  buildCaseCard,
  buildKanbanBoard,
  laneFromCounts,
  KANBAN_LANES
} from './kanbanAggregation'
import type { WorkspaceInfo } from '@/api/lightrag'

const caseFixture = (name: string, documents: number): WorkspaceInfo => ({
  workspace: name,
  documents,
  pipeline_busy: false
})

describe('kanban lane rules', () => {
  test('a case with no documents lands in the pending lane', () => {
    expect(laneFromCounts({}, 0)).toBe('pending')
  })

  test('in-flight documents put the case under investigation', () => {
    expect(laneFromCounts({ parsing: 1 }, 1)).toBe('investigating')
    expect(laneFromCounts({ analyzing: 2 }, 2)).toBe('investigating')
    expect(laneFromCounts({ processing: 1, preprocessed: 1 }, 2)).toBe('investigating')
  })

  test('a failed document keeps the case in trial even when others finished', () => {
    expect(laneFromCounts({ processed: 5, failed: 1 }, 6)).toBe('trial')
    expect(laneFromCounts({ deleting: 1 }, 1)).toBe('trial')
  })

  test('documents all processed close the case', () => {
    expect(laneFromCounts({ processed: 4 }, 4)).toBe('closed')
  })

  test('absent counts never claim a case is closed', () => {
    expect(laneFromCounts(undefined, 3)).toBe('pending')
  })

  test('in-flight outranks processed (a case mid-re-ingest stays open)', () => {
    expect(laneFromCounts({ processed: 2, analyzing: 1 }, 3)).toBe('investigating')
  })
})

describe('case cards and board grouping', () => {
  test('analysis percent is processed over total, zero without documents', () => {
    expect(buildCaseCard(caseFixture('a', 4), { processed: 1 }).analysisPercent).toBe(25)
    expect(buildCaseCard(caseFixture('b', 0), {}).analysisPercent).toBe(0)
  })

  test('cards group into lanes in display order and count every case once', () => {
    const board = buildKanbanBoard([
      buildCaseCard(caseFixture('closed-case', 2), { processed: 2 }),
      buildCaseCard(caseFixture('new-case', 0), {}),
      buildCaseCard(caseFixture('busy-case', 1), { parsing: 1 })
    ])
    expect(board.lanes.map((lane) => lane.lane)).toEqual([...KANBAN_LANES])
    expect(board.lanes[0].cards.map((card) => card.workspace)).toEqual(['new-case'])
    expect(board.lanes[1].cards.map((card) => card.workspace)).toEqual(['busy-case'])
    expect(board.lanes[2].cards).toEqual([])
    expect(board.lanes[3].cards.map((card) => card.workspace)).toEqual(['closed-case'])
    expect(board.totalCases).toBe(3)
  })
})
