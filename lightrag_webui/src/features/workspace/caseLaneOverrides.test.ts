import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { storageKey } from '@/lib/storageKeys'
import {
  archivedCaseKeys,
  laneOverrideFor,
  readCaseLaneOverrides,
  writeCaseLaneOverride,
  type CaseLaneOverrides
} from './caseLaneOverrides'

const KEY = storageKey('workspace-case-lanes')

/** Minimal localStorage stand-in: bun test has no DOM storage by default. */
const installStorage = (): { data: Map<string, string>; restore: () => void } => {
  const data = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value) },
      removeItem: (key: string) => { data.delete(key) }
    }
  })
  return {
    data,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
      else Reflect.deleteProperty(globalThis, 'localStorage')
    }
  }
}

describe('kanban lane overrides', () => {
  let storage: ReturnType<typeof installStorage>

  beforeEach(() => { storage = installStorage() })
  afterEach(() => { storage.restore() })

  test('a written lane is readable for the same workspace', () => {
    writeCaseLaneOverride('case-2024-001', 'trial')
    expect(laneOverrideFor(readCaseLaneOverrides(), 'case-2024-001')).toBe('trial')
  })

  test('a second move rewrites the same key instead of accumulating lanes', () => {
    writeCaseLaneOverride('case-a', 'investigating')
    const next = writeCaseLaneOverride('case-a', 'closed')
    expect(Object.keys(next)).toEqual(['case-a'])
    expect(laneOverrideFor(next, 'case-a')).toBe('closed')
    expect(laneOverrideFor(readCaseLaneOverrides(), 'case-a')).toBe('closed')
  })

  test('the server-default case (empty name) is a distinct, persistent key', () => {
    writeCaseLaneOverride('', 'closed')
    writeCaseLaneOverride('other', 'pending')
    expect(laneOverrideFor(readCaseLaneOverrides(), '')).toBe('closed')
    expect(laneOverrideFor(readCaseLaneOverrides(), 'other')).toBe('pending')
    expect(laneOverrideFor(readCaseLaneOverrides(), 'unmoved')).toBeNull()
  })

  test('corrupt JSON and invalid lanes are dropped, not trusted', () => {
    storage.data.set(KEY, 'not json')
    expect(readCaseLaneOverrides()).toEqual({})
    storage.data.set(KEY, JSON.stringify({ a: 'trial', b: 'archived', c: 7 }))
    expect(readCaseLaneOverrides()).toEqual({ a: 'trial' })
    storage.data.set(KEY, JSON.stringify(['trial']))
    expect(readCaseLaneOverrides()).toEqual({})
  })

  test('unavailable storage degrades to an empty map without throwing', () => {
    storage.restore() // afterEach's second restore is a harmless deleteProperty
    expect(readCaseLaneOverrides()).toEqual({})
    expect(() => writeCaseLaneOverride('case-a', 'trial')).not.toThrow()
  })
})

describe('archived case keys for the case switcher', () => {
  test('an 已结案 status is archived, other statuses are not', () => {
    const archived = archivedCaseKeys([
      { workspace: 'closed', status: '已结案' },
      { workspace: 'open', status: '审理中' },
      { workspace: 'unregistered', status: '待立案' }
    ])
    expect([...archived]).toEqual(['closed'])
  })

  test('local overrides win over the registry status in both directions', () => {
    // Explicit overrides: a pure logic assertion, independent of whatever
    // localStorage the shared test environment happens to hold.
    const overrides: CaseLaneOverrides = {
      'was-closed': 'trial',
      'now-closed': 'closed',
      '@default_case__': 'closed'
    }
    const archived = archivedCaseKeys([
      { workspace: 'was-closed', status: '已结案' },
      { workspace: 'now-closed', status: '调查中' }
    ], overrides)
    expect(archived.has('was-closed')).toBe(false)
    expect(archived.has('now-closed')).toBe(true)
    // The default case uses its sentinel key internally.
    expect(archived.has('')).toBe(true)
  })

  test('an empty registry and no overrides archives nothing', () => {
    expect([...archivedCaseKeys([], {})]).toEqual([])
  })
})
