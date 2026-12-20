import { describe, expect, test } from 'bun:test'
import {
  basename,
  fileEntityIndex,
  locateParagraphs,
  missingNumbers,
  provenanceFromMessages,
  splitParagraphs,
  answerProvenance
} from './provenance'
import type { ReferenceItem } from '@/api/lightrag'
import type { MessageWithError } from '@/types/retrieval'

const REF: ReferenceItem[] = [
  {
    reference_id: 'chunk-1',
    file_path: 'inputs/abc1/案件关键阶段梳理.pdf',
    content: ['债务现状 10家贷款本金: 2127000 已转沈建忠的金额: 2117000 贷款加息后负债：2706210.88']
  },
  {
    reference_id: 'chunk-2',
    file_path: 'inputs/abc1/债务梳理.docx',
    content: ['沈建忠剩余债务：2311945.88 剩余本金: 1722735']
  }
]

const chunk = (content: string): ReferenceItem => ({ reference_id: content, file_path: 'a.pdf', content: [content] })

describe('splitParagraphs', () => {
  test('drops list markup and the citation block a model appends', () => {
    const answer = [
      '**贷款本金：** 涉及10家机构的贷款本金。',
      '- 第二条',
      'References',
      '[1] 案件关键阶段梳理.pdf',
      '[2] 债务梳理.docx',
      '这段在引用块之后，不应出现'
    ].join('\n')
    expect(splitParagraphs(answer)).toEqual(['贷款本金： 涉及10家机构的贷款本金。', '第二条'])
  })

  test('keeps a numbered argument that merely starts with a bracket', () => {
    expect(splitParagraphs('[1] 当事人主张，依据合同第三条，应当承担违约责任。')).toEqual([
      '当事人主张，依据合同第三条，应当承担违约责任。'
    ])
  })
})

describe('locateParagraphs', () => {
  test('associates an amount with the chunk that contains it', () => {
    const [trace] = locateParagraphs('贷款加息后，双方的总债务额达到了2706210.88元。', REF)
    expect(trace.refIndex).toBe(0)
    expect(trace.missingNumbers).toEqual([])
  })

  test('accepts thousands separators and 万 units the evidence spells differently', () => {
    const comma = locateParagraphs('黄亚雄已经归还了部分债务，金额为2,706,210.88元。', REF)[0]
    expect(comma.refIndex).toBe(0)
    expect(comma.missingNumbers).toEqual([])

    const wan = locateParagraphs('贷款本金为212.7万元。', REF)[0]
    expect(wan.refIndex).toBe(0)
    expect(wan.missingNumbers).toEqual([])
  })

  test('does not associate a fabricated sentence with any chunk', () => {
    const fake = '张三于2021年5月3日在北京市朝阳区人民法院提起诉讼，要求被告赔偿人民币50万元整。'
    const [trace] = locateParagraphs(fake, REF)
    expect(trace.refIndex).toBeNull()
    expect(trace.missingNumbers).toContain('2021')
  })

  test('reports the numbers no evidence chunk contains', () => {
    expect(missingNumbers('利息按年利率24%计算。', REF)).toEqual([])
    expect(missingNumbers('案号为(2021)京0105民初1234号。', REF)).toEqual(['2021', '0105', '1234'])
  })
})

describe('answerProvenance', () => {
  const question: MessageWithError = { id: 'q1', role: 'user', content: '债务总额是多少？' }

  test('an answer with evidence is traced or partly traced — never "verified"', () => {
    const answer: MessageWithError = {
      id: 'a1',
      role: 'assistant',
      content: '贷款加息后负债：2706210.88元。',
      references: REF,
      aiGenerated: true
    }
    const result = answerProvenance(question, answer)
    expect(result.status).toBe('traced')
    expect(result.tracedCount).toBe(1)
    expect(result.references).toHaveLength(2)
  })

  test('an answer that retrieved no chunks has no evidence basis', () => {
    const answer: MessageWithError = {
      id: 'a2',
      role: 'assistant',
      content: '根据案件材料，被告欠款一百万元。',
      references: [],
      aiGenerated: false
    }
    const result = answerProvenance(question, answer)
    expect(result.status).toBe('no_evidence')
    expect(result.references).toEqual([])
  })

  test('a server notice or an error is never given a source', () => {
    // The canned no-context reply was not retrieved from anything: it has no
    // evidence basis, and is labelled so rather than traced.

    const notice: MessageWithError = { id: 'a3', role: 'assistant', content: 'No context', aiGenerated: false }
    const error: MessageWithError = {
      id: 'a4',
      role: 'assistant',
      content: 'Retrieval failed',
      references: REF,
      isError: true,
      aiGenerated: true
    }
    expect(answerProvenance(question, notice).status).toBe('no_evidence')
    expect(answerProvenance(question, error).status).toBe('not_generated')
    // An error bubble carries whatever references the aborted request had;
    // they are not a source for an error message.
    expect(answerProvenance(question, error).references).toEqual([])
  })

  test('pairs each question with its answer and ignores stray messages', () => {
    const messages: MessageWithError[] = [
      question,
      { id: 'a1', role: 'assistant', content: 'x', references: [] },
      { id: 's', role: 'system', content: 'notice' },
      { id: 'q2', role: 'user', content: '第二个问题' }
    ]
    const result = provenanceFromMessages(messages)
    expect(result).toHaveLength(1)
    expect(result[0].question).toBe('债务总额是多少？')
  })
})

describe('fileEntityIndex', () => {
  test('reverses entity → file into file → entities', () => {
    const nodes = [
      { labels: ['沈建忠'], properties: { entity_id: '沈建忠', file_path: 'inputs/abc1/债务梳理.docx' } },
      {
        labels: ['贷款'],
        properties: { entity_id: '贷款', file_path: 'inputs/abc1/债务梳理.docx<SEP>inputs/abc1/阶段梳理.pdf' }
      },
      { labels: ['房产'], properties: { entity_id: '房产', file_path: ['inputs/abc1/阶段梳理.pdf'] } },
      { labels: ['无来源'], properties: { entity_id: '无来源' } }
    ]
    expect(fileEntityIndex(nodes)).toEqual([
      { file: '阶段梳理.pdf', entities: ['贷款', '房产'] },
      { file: '债务梳理.docx', entities: ['贷款', '沈建忠'] }
    ])
  })

  test('basename handles both separators', () => {
    expect(basename('inputs/abc1/a.docx')).toBe('a.docx')
    expect(basename('C:\\data\\a.pdf')).toBe('a.pdf')
    expect(basename(null)).toBe('')
  })
})

describe('localiser robustness', () => {
  test('an empty reference list yields no association and no crash', () => {
    const [trace] = locateParagraphs('任意内容。', [])
    expect(trace.refIndex).toBeNull()
    expect(trace.missingNumbers).toEqual([])
  })

  test('a short common phrase alone is not enough to associate', () => {
    const refs = [chunk('债务'), chunk('债务')]
    const [trace] = locateParagraphs('债务。', refs)
    expect(trace.refIndex).toBeNull()
  })
})
