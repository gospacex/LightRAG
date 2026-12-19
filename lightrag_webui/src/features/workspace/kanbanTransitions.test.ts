import { describe, expect, test } from 'bun:test'
import {
  resolveLaneTransition,
  isDestructiveTransition,
  type KanbanAction
} from './kanbanTransitions'

describe('lane transition resolution', () => {
  test('pending → investigating resolves to scan', () => {
    const action = resolveLaneTransition('pending', 'investigating')
    expect(action.kind).toBe('scan')
    if (action.kind === 'scan') {
      expect(typeof action.run).toBe('function')
    }
  })

  test('trial → investigating resolves to reprocess', () => {
    const action = resolveLaneTransition('trial', 'investigating')
    expect(action.kind).toBe('reprocess')
  })

  test('closed → pending resolves to clear (destructive)', () => {
    const action = resolveLaneTransition('closed', 'pending')
    expect(action.kind).toBe('clear')
    expect(isDestructiveTransition(action)).toBe(true)
  })

  test('investigating → pending resolves to clear (destructive)', () => {
    const action = resolveLaneTransition('investigating', 'pending')
    expect(action.kind).toBe('clear')
    expect(isDestructiveTransition(action)).toBe(true)
  })

  test('trial → pending resolves to clear (destructive)', () => {
    const action = resolveLaneTransition('trial', 'pending')
    expect(action.kind).toBe('clear')
    expect(isDestructiveTransition(action)).toBe(true)
  })

  test('investigating → closed resolves to none (processing completes naturally)', () => {
    const action = resolveLaneTransition('investigating', 'closed')
    expect(action.kind).toBe('none')
    if (action.kind === 'none') {
      expect(action.reason).toBe('noAction')
    }
  })

  test('investigating → trial resolves to none (failure happens during processing)', () => {
    const action = resolveLaneTransition('investigating', 'trial')
    expect(action.kind).toBe('none')
  })

  test('pending → trial resolves to none (no documents to fail)', () => {
    const action = resolveLaneTransition('pending', 'trial')
    expect(action.kind).toBe('none')
  })

  test('pending → closed resolves to none (no documents to process)', () => {
    const action = resolveLaneTransition('pending', 'closed')
    expect(action.kind).toBe('none')
  })

  test('trial → closed resolves to none (reprocess failed docs first)', () => {
    const action = resolveLaneTransition('trial', 'closed')
    expect(action.kind).toBe('none')
  })

  test('closed → investigating resolves to none (documents are gone)', () => {
    const action = resolveLaneTransition('closed', 'investigating')
    expect(action.kind).toBe('none')
  })

  test('closed → trial resolves to none (documents are gone)', () => {
    const action = resolveLaneTransition('closed', 'trial')
    expect(action.kind).toBe('none')
  })

  test('same-lane drag is not a transition (pending → pending)', () => {
    const action = resolveLaneTransition('pending', 'pending')
    expect(action.kind).toBe('none')
  })
})

describe('destructive transition detection', () => {
  test('scan is not destructive', () => {
    const action: KanbanAction = { kind: 'scan', run: async () => ({ status: 'scanning_started' } as any) }
    expect(isDestructiveTransition(action)).toBe(false)
  })

  test('reprocess is not destructive', () => {
    const action: KanbanAction = { kind: 'reprocess', run: async () => ({ status: 'reprocessing_started' } as any) }
    expect(isDestructiveTransition(action)).toBe(false)
  })

  test('none is not destructive', () => {
    const action: KanbanAction = { kind: 'none', reason: 'noAction' }
    expect(isDestructiveTransition(action)).toBe(false)
  })
})
