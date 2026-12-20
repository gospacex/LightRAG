import type { ReferenceItem } from '@/api/lightrag'
import type { MessageWithError } from '@/types/retrieval'

/**
 * 溯源 (provenance) for the analysis module's generated data — pure functions,
 * no I/O.
 *
 * What this module may claim, and nothing more:
 *
 * - An answer's `references` are the evidence chunks LightRAG retrieved and put
 *   in front of the answering model (POST /query, `include_references` +
 *   `include_chunk_content`). They are the ONLY ground truth available; a
 *   sentence is never presented as "verified" — only as "a related evidence
 *   chunk was found" or "none was found".
 * - Paragraph → chunk association is a keyword localiser (character bigrams and
 *   word tokens, weighted towards rare terms). It helps a lawyer click through
 *   to the passage; it is NOT a semantic or fact-checking judgement, and the
 *   UI words it that way.
 * - An answer without references, or one the answering LLM never wrote, is
 *   reported as having no evidence basis. It is never assigned a source.
 */

export type AnswerProvenanceStatus = 'traced' | 'partly_traced' | 'no_evidence' | 'not_generated'

export interface ParagraphTrace {
  index: number
  text: string
  /** Index into `references` of the best-matching chunk, or null. */
  refIndex: number | null
  /** Localiser score; 0 when nothing matched. */
  score: number
  /**
   * Amounts, dates and other numbers in the paragraph that appear in NO
   * evidence chunk (after normalising thousands separators and 万/亿
   * units). Empty = every number was found in the evidence.
   */
  missingNumbers: string[]
}

export interface AnswerProvenance {
  id: string
  question: string
  answer: string
  status: AnswerProvenanceStatus
  references: ReferenceItem[]
  paragraphs: ParagraphTrace[]
  tracedCount: number
}

/** Minimum weighted overlap for a paragraph to be associated with a chunk. */
export const MIN_LOCATE_SCORE = 2.5

/** One source file with the entities that were extracted from it. */
export interface FileProvenance {
  file: string
  entities: string[]
}

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const WORD = /[A-Za-z0-9][A-Za-z0-9._%-]*/
/** A number worth auditing: a decimal or at least three digits. */
const SPECIFIC_NUMBER = /^(?:\d+\.\d+|\d{3,})$/
/** Weight of a specific number (amount, date, case number) in the localiser. */
const NUMBER_WEIGHT = 3

/**
 * Normalise how numbers are spelled on both sides: drop thousands separators
 * (2,311,945.88 → 2311945.88) and spell out 万/亿 units next to the original
 * (212.7万 → "212.7万 2127000"), so an answer and its evidence compare equal
 * when they only differ in notation.
 */
function normalizeNumbers(text: string): string {
  return text
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/(\d+(?:\.\d+)?)([万亿])/g, (_match, value: string, unit: string) => {
      const expanded = Number(value) * (unit === '万' ? 1e4 : 1e8)
      return Number.isFinite(expanded) ? `${value}${unit} ${Math.round(expanded * 100) / 100}` : _match
    })
}

/**
 * Specific numbers in a text (an amount, a date, a case number). A number
 * written with a 万/亿 unit is audited as a group: it is found in the evidence
 * when either spelling is.
 */
export function specificNumberGroups(text: string): string[][] {
  const groups: string[][] = []
  for (const match of normalizeNumbers(text).matchAll(/(\d+(?:\.\d+)?)([万亿])?/g)) {
    const value = match[1]
    const group = [value]
    if (match[2]) {
      const expanded = Number(value) * (match[2] === '万' ? 1e4 : 1e8)
      if (Number.isFinite(expanded)) group.push(String(Math.round(expanded * 100) / 100))
    }
    if (group.some((spelling) => SPECIFIC_NUMBER.test(spelling))) groups.push(group)
  }
  return groups
}

/** The numbers of a paragraph that no evidence chunk contains. */
export function missingNumbers(paragraph: string, references: ReferenceItem[]): string[] {
  const evidence = references.map((ref) => normalizeNumbers((ref.content ?? []).join('\n')))
  return specificNumberGroups(paragraph)
    .filter((group) => !evidence.some((text) => group.some((value) => text.includes(value))))
    .map((group) => group[0])
    .filter((value, index, all) => all.indexOf(value) === index)
}

/** Character bigrams for CJK runs plus word tokens for everything else. */
export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>()
  for (const run of normalizeNumbers(text).match(new RegExp(`${CJK.source}+|${WORD.source}`, 'g')) ?? []) {
    if (CJK.test(run[0])) {
      for (let i = 0; i + 1 < run.length; i++) tokens.add(run.slice(i, i + 2))
    } else {
      tokens.add(run.toLowerCase())
    }
  }
  return tokens
}

/**
 * Strip list/heading markup so the localiser sees only the sentence text, and
 * drop the citation block a model may append to its answer ("References" /
 * "[1] file"): those lines name sources, they make no claim.
 */
export function splitParagraphs(answer: string): string[] {
  const lines: string[] = []
  for (const raw of answer.split(/\r?\n/)) {
    const line = raw
      .replace(/\*\*/g, '')
      .replace(/^\s*(?:[#>*-]+|\d+[.、)])\s*/, '')
      .trim()
    if (/^(?:references?|sources?|参考(?:来源|资料|文献))\s*[:：]?$/i.test(line)) break
    if (/^\[\d+\]\s/.test(line)) {
      // A bare "[n] file" entry is the citation list; a "[n] sentence…" is a
      // numbered claim whose marker is dropped.
      if (!/[，。；：！？]/.test(line)) continue
      lines.push(line.replace(/^\[\d+\]\s*/, ''))
      continue
    }
    if (line.length > 0) lines.push(line)
  }
  return lines
}

/**
 * Associate each paragraph of an answer with the reference chunk it overlaps
 * most. A token shared by many chunks carries little evidence, so overlaps are
 * weighted by inverse document frequency across the chunks; specific numbers
 * count extra because an amount or date is the most discriminating thing a
 * legal sentence contains.
 */
export function locateParagraphs(answer: string, references: ReferenceItem[]): ParagraphTrace[] {
  const chunkTokens = references.map((ref) => tokenize((ref.content ?? []).join('\n')))
  const df = new Map<string, number>()
  for (const tokens of chunkTokens) {
    for (const token of tokens) df.set(token, (df.get(token) ?? 0) + 1)
  }
  const weight = (token: string): number =>
    SPECIFIC_NUMBER.test(token) ? NUMBER_WEIGHT : 1 / (1 + (df.get(token) ?? 0))
  return splitParagraphs(answer).map((text, index) => {
    const tokens = tokenize(text)
    let best = { refIndex: null as number | null, score: 0 }
    chunkTokens.forEach((chunk, refIndex) => {
      let score = 0
      for (const token of tokens) {
        if (chunk.has(token)) score += weight(token)
      }
      if (score > best.score) best = { refIndex, score }
    })
    return {
      index,
      text,
      refIndex: best.score >= MIN_LOCATE_SCORE ? best.refIndex : null,
      score: best.score,
      missingNumbers: missingNumbers(text, references)
    }
  })
}

function isErrorMessage(message: MessageWithError): boolean {
  return Boolean(message.isError)
}

/** Classify one answered question. */
export function answerProvenance(
  question: MessageWithError,
  answer: MessageWithError
): AnswerProvenance {
  const references = answer.references ?? []
  if (isErrorMessage(answer)) {
    return {
      id: answer.id,
      question: question.content,
      answer: answer.content,
      status: 'not_generated',
      references: [],
      paragraphs: [],
      tracedCount: 0
    }
  }
  if (references.length === 0) {
    return {
      id: answer.id,
      question: question.content,
      answer: answer.content,
      status: 'no_evidence',
      references: [],
      paragraphs: [],
      tracedCount: 0
    }
  }
  const paragraphs = locateParagraphs(answer.content, references)
  const tracedCount = paragraphs.filter((p) => p.refIndex !== null).length
  return {
    id: answer.id,
    question: question.content,
    answer: answer.content,
    status: tracedCount === 0 ? 'no_evidence' : tracedCount === paragraphs.length ? 'traced' : 'partly_traced',
    references,
    paragraphs,
    tracedCount
  }
}

/** Every user → assistant pair of a conversation, oldest first. */
export function provenanceFromMessages(messages: MessageWithError[]): AnswerProvenance[] {
  const result: AnswerProvenance[] = []
  let pendingQuestion: MessageWithError | null = null
  for (const message of messages) {
    if (message.role === 'user') {
      pendingQuestion = message
    } else if (message.role === 'assistant' && pendingQuestion) {
      result.push(answerProvenance(pendingQuestion, message))
      pendingQuestion = null
    }
  }
  return result
}

/** Last path segment of a file path, tolerating Windows separators. */
export function basename(path: string | null | undefined): string {
  if (!path) return ''
  return path.split(/[\\/]/).filter(Boolean).pop() ?? ''
}

/**
 * `file_path` is a string of one or more paths — separated by `<SEP>` or
 * whitespace — or an array of paths.
 */
function sourceFiles(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => sourceFiles(item))
  if (typeof value !== 'string') return []
  return value.split(/<SEP>|\s+/).filter(Boolean)
}

/**
 * Reverse the graph's entity → source-file links into file → entities. The
 * graph nodes carry `properties.file_path` (written at extraction), so this is
 * the record of which evidence each extracted entity came from.
 */
export function fileEntityIndex(
  nodes: ReadonlyArray<{ labels: string[]; properties: Record<string, unknown> }>
): FileProvenance[] {
  const index = new Map<string, Set<string>>()
  for (const node of nodes) {
    const entity = String(node.properties['entity_id'] ?? node.labels[0] ?? '')
    if (!entity) continue
    for (const file of sourceFiles(node.properties['file_path'])) {
      const key = basename(file)
      const set = index.get(key) ?? new Set<string>()
      set.add(entity)
      index.set(key, set)
    }
  }
  return [...index.entries()]
    .map(([file, entities]) => ({ file, entities: [...entities].sort((a, b) => a.localeCompare(b, 'zh')) }))
    .sort((a, b) => a.file.localeCompare(b.file, 'zh'))
}
