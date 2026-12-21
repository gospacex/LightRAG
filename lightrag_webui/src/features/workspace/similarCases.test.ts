import { describe, expect, test } from 'bun:test'
import { deriveSimilarCaseQuery } from './similarCases'

describe('deriveSimilarCaseQuery', () => {
  test('empty graph degrades to null (manual input only)', () => {
    expect(deriveSimilarCaseQuery({ facts: [], total: 0 })).toBeNull()
  })

  test('top-frequency concept fills the query', () => {
    const query = deriveSimilarCaseQuery({
      facts: [
        { entity: 'a', class: '违约责任' },
        { entity: 'b', class: '违约责任' },
        { entity: 'c', class: '合同解除' },
      ],
      total: 3,
    })
    expect(query).toBe('违约责任')
  })

  test('ties break toward the first-seen concept', () => {
    const query = deriveSimilarCaseQuery({
      facts: [
        { entity: 'a', class: '合同纠纷' },
        { entity: 'b', class: '违约责任' },
      ],
      total: 2,
    })
    expect(query).toBe('合同纠纷')
  })

  test('entity names join the query when the concept is too thin', () => {
    const query = deriveSimilarCaseQuery({
      facts: [{ entity: '买卖合同付款义务', class: '其他' }],
      total: 1,
    })
    expect(query).toBe('买卖合同付款义务')
  })
})
