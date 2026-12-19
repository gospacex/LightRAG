import { describe, expect, test } from 'bun:test'
import {
  buildCaseCard,
  buildKanbanBoard,
  groupByLane,
  laneFromCounts,
  laneFromCaseStatus,
  CASE_STATUS_BY_LANE,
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

  test('registry fields ride the card alongside the document counts', () => {
    const card = buildCaseCard(
      caseFixture('case-a', 8),
      { processed: 5 },
      {
        caseNumber: '2024-018',
        title: '建设工程合同纠纷',
        leadLawyer: '张律师',
        amount: '¥860万',
        deadline: '2025-01-15',
        closedAt: '2024-12-20',
        uploadedCount: 4
      }
    )
    expect(card.caseNumber).toBe('2024-018')
    expect(card.title).toBe('建设工程合同纠纷')
    expect(card.leadLawyer).toBe('张律师')
    expect(card.amount).toBe('¥860万')
    expect(card.deadline).toBe('2025-01-15')
    expect(card.closedAt).toBe('2024-12-20')
    expect(card.uploadedCount).toBe(4)
    expect(card.documents).toBe(8)
    expect(card.analysisPercent).toBe(63)
    // Without a registry record the card keeps only what the counts give.
    expect(buildCaseCard(caseFixture('case-b', 3), {}, {}).caseNumber).toBeUndefined()
  })
})

describe('grouping cases by their case status', () => {
  const caseEntry = (workspace: string, status: string) => ({ workspace, status })

  test('each case status lands in its lane', () => {
    const buckets = groupByLane([
      caseEntry('a', '待立案'),
      caseEntry('b', '调查中'),
      caseEntry('c', '审理中'),
      caseEntry('d', '已结案'),
      caseEntry('e', '已归档')
    ])
    expect(buckets.map((bucket) => bucket.lane)).toEqual([...KANBAN_LANES])
    expect(buckets[0].cases.map((c) => c.workspace)).toEqual(['a'])
    expect(buckets[1].cases.map((c) => c.workspace)).toEqual(['b'])
    expect(buckets[2].cases.map((c) => c.workspace)).toEqual(['c'])
    expect(buckets[3].cases.map((c) => c.workspace)).toEqual(['d'])
    expect(buckets[4].cases.map((c) => c.workspace)).toEqual(['e'])
  })

  test('an unknown or missing status lands in pending, never closed', () => {
    const buckets = groupByLane([
      caseEntry('unknown', 'archived'),
      caseEntry('missing-status', undefined as unknown as string)
    ])
    expect(buckets[0].cases.map((c) => c.workspace)).toEqual(['unknown', 'missing-status'])
    expect(buckets[3].cases).toEqual([])
    expect(buckets[4].cases).toEqual([])
  })

  test('an empty list yields five empty buckets in lane order', () => {
    expect(groupByLane([])).toEqual([
      { lane: 'pending', cases: [] },
      { lane: 'investigating', cases: [] },
      { lane: 'trial', cases: [] },
      { lane: 'closed', cases: [] },
      { lane: 'archived', cases: [] }
    ])
  })

  test('a mixed list keeps every case in exactly one bucket', () => {
    const cases = [
      caseEntry('one', '待立案'),
      caseEntry('two', '已结案'),
      caseEntry('three', '调查中'),
      caseEntry('four', '待立案'),
      caseEntry('five', '审理中'),
      caseEntry('six', '已归档')
    ]
    const buckets = groupByLane(cases)
    expect(buckets.flatMap((bucket) => bucket.cases).map((c) => c.workspace).sort()).toEqual(
      cases.map((c) => c.workspace).sort()
    )
    expect(buckets.map((bucket) => bucket.cases.length)).toEqual([2, 1, 1, 1, 1])
  })
})

describe('case status as the lane authority', () => {
  test('every lane maps to a distinct, registered case status', () => {
    expect(KANBAN_LANES.map((lane) => CASE_STATUS_BY_LANE[lane])).toEqual([
      '待立案', '调查中', '审理中', '已结案', '已归档'
    ])
    expect(new Set(Object.values(CASE_STATUS_BY_LANE)).size).toBe(KANBAN_LANES.length)
  })

  test('the status-to-lane and lane-to-status maps are inverses', () => {
    for (const lane of KANBAN_LANES) {
      expect(laneFromCaseStatus(CASE_STATUS_BY_LANE[lane])).toBe(lane)
    }
  })

  test('unknown or missing statuses fall back to null, never to a lane', () => {
    expect(laneFromCaseStatus('archived')).toBeNull()
    expect(laneFromCaseStatus('')).toBeNull()
    expect(laneFromCaseStatus(undefined)).toBeNull()
    expect(laneFromCaseStatus(null)).toBeNull()
  })

  test('the ARCHIVED case lane mirrors the registry, the doc vocabulary stays out', () => {
    // The case board mirrors the registry's five CASE_STATUSES, 已归档 the
    // terminal one (backend archive/unarchive transitions). The document
    // swimlane's fifth member (KanbanLaneStatus ARCHIVED, PR #16) is a
    // separate vocabulary in api/lightrag.ts for PATCH /documents/{id}/status
    // and never appears as a case lane.
    expect(KANBAN_LANES).toContain('archived')
    expect(KANBAN_LANES).toHaveLength(5)
    expect(CASE_STATUS_BY_LANE.archived).toBe('已归档')
    // A document-level 'archived' count must not become a case lane: only the
    // case's own status decides that.
    expect(laneFromCounts({ archived: 2 }, 2)).toBe('pending')
  })
})
