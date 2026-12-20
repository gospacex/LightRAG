import { describe, expect, it } from 'bun:test'
import {
  analysisCaseSelection,
  resolveAnalysisCase
} from './caseContext'

describe('resolveAnalysisCase (bug4: analysis page case scope)', () => {
  it('a valid :case param is the scope', () => {
    expect(resolveAnalysisCase('case-2024-001', 'other-case')).toBe('case-2024-001')
  })

  it('no param falls back to the board-selected case', () => {
    expect(resolveAnalysisCase(undefined, 'case-2024-001')).toBe('case-2024-001')
  })

  it('no param and no selection scopes to the server default', () => {
    expect(resolveAnalysisCase(undefined, '')).toBe('')
  })

  it('a param equal to the selection keeps that case as the scope', () => {
    expect(resolveAnalysisCase('case-2024-001', 'case-2024-001')).toBe('case-2024-001')
  })

  it('an invalid param is ignored, keeping the selected case', () => {
    expect(resolveAnalysisCase('not a case!', 'case-2024-001')).toBe('case-2024-001')
  })

  it('an empty param is ignored, keeping the selected case', () => {
    expect(resolveAnalysisCase('', 'case-2024-001')).toBe('case-2024-001')
  })
})

describe('analysisCaseSelection (what the page applies on mount)', () => {
  it('a valid param different from the selection produces a switch', () => {
    expect(analysisCaseSelection('case-2024-001', 'other-case')).toBe('case-2024-001')
  })

  it('no param produces no switch', () => {
    expect(analysisCaseSelection(undefined, 'case-2024-001')).toBeNull()
  })

  it('a param equal to the selection produces no switch', () => {
    expect(analysisCaseSelection('case-2024-001', 'case-2024-001')).toBeNull()
  })

  it('an invalid param produces no switch (the backend would reject it)', () => {
    expect(analysisCaseSelection('not a case!', 'case-2024-001')).toBeNull()
  })

  it('an empty param produces no switch', () => {
    expect(analysisCaseSelection('', '')).toBeNull()
  })
})
