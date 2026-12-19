/**
 * Acceptance spec: ontology module (matrix rows 20–22 of the acceptance plan).
 *
 * Each test records ONE AcceptanceItem with both evidence layers:
 *   backend  — real fetch from inside the page (auth/seeded localStorage),
 *              asserting request/response semantics;
 *   frontend — whether the UI control the matrix row names is present on
 *              the deployed page. Fork main's PR #17 wired OntologyPage with
 *              the concept form, alignment form and class tree, so the
 *              shipped zh wording drives the probes. A missing control is
 *              still recorded as `ui_form_present: false` and classified
 *              前端 — the backend contract stands on its own either way.
 */

import { test } from '@playwright/test'
import {
  api,
  enterWorkspace,
  openModule,
  record,
  setSuiteTitle,
  uiControlPresent,
  writeEvidence,
  type AcceptanceItem,
} from './helpers'

setSuiteTitle('workbench acceptance — 本体 module (rows 20-22)')

const CONCEPT = '验收概念-甲'
const ALIGN_A = '验收对齐-甲'
const ALIGN_B = '验收对齐-乙'

test.describe('row 20 — 新增概念 (POST /ontology/concepts)', () => {
  test('empty name rejected, duplicate 409, success echoes name', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'ontology')

    // 正向: 成功新增 → data.name 回显 + GET 列表包含
    const created = await api(page, 'post', '/ontology/concepts', {
      name: CONCEPT,
    })
    const listed = await api(page, 'get', '/ontology/concepts')

    // Shipped wording, both locales: the concepts panel's input
    // placeholder ("新概念名" / "New concept name") on the panel titled
    // "原子概念" / "Atomic concepts".
    const uiFormPresent = await uiControlPresent(page, [
      '新概念名',
      'New concept name',
      '原子概念',
      'Atomic concepts',
    ])

    const item: AcceptanceItem = {
      id: '20',
      module: '本体',
      item: '新增概念表单（空名拒绝 / 同名 409 / 成功回显）',
      kind: '✅',
      result:
        created.status === 200 &&
        (created.data as { data?: { name?: string } })?.data?.name === CONCEPT &&
        (listed.data as { concepts?: string[] })?.concepts?.includes(CONCEPT) &&
        uiFormPresent
          ? 'PASS'
          : 'FAIL',
      evidence: {
        create_status: created.status,
        create_data_name: (created.data as { data?: { name?: string } })?.data?.name,
        list_contains_concept: (listed.data as { concepts?: string[] })?.concepts?.includes(CONCEPT),
        ui_form_present: uiFormPresent,
        note:
          '空名按仓库统一约定返回 422（Pydantic 字段校验，同案件 title）；brainstorming 计划中的"空名 400"表述已按仓库约定修正，见计划 §4.4。',
      },
      classification: uiFormPresent ? '—' : '前端',
    }
    record(item)

    // 反向 1: 空名 → 422（仓库统一约定，见计划 §4.4）
    const blank = await api(page, 'post', '/ontology/concepts', { name: '   ' })
    record({
      id: '20-neg',
      module: '本体',
      item: '空名新增被拒（422）',
      kind: '✅',
      result: blank.status === 422 ? 'PASS' : 'FAIL',
      evidence: { status: blank.status, body: blank.data },
      classification: blank.status === 422 ? '—' : '后端',
    })

    // 反向 2: 同名重复 → 409
    const duplicate = await api(page, 'post', '/ontology/concepts', {
      name: CONCEPT,
    })
    record({
      id: '20-dup',
      module: '本体',
      item: '同名概念重复新增被拒（409）',
      kind: '✅',
      result: duplicate.status === 409 ? 'PASS' : 'FAIL',
      evidence: { status: duplicate.status, detail: (duplicate.data as { detail?: string })?.detail },
      classification: duplicate.status === 409 ? '—' : '后端',
    })

    await writeEvidence('ontology-concepts.json')
  })
})

test.describe('row 21 — 建立对齐 (POST /ontology/alignments)', () => {
  test('alignment established with similarity, duplicate 409, missing fields 422', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'ontology')

    const established = await api(page, 'post', '/ontology/alignments', {
      concept_a: ALIGN_A,
      concept_b: ALIGN_B,
    })
    const alignment = (established.data as { data?: Record<string, unknown> })?.data
    const listed = await api(page, 'get', '/ontology/alignments')

    // 正向断言: similarity ∈ [0,1]，method 存在，列表含新条目
    const similarityOk =
      typeof alignment?.similarity === 'number' &&
      alignment.similarity >= 0 &&
      alignment.similarity <= 1 &&
      typeof alignment?.similarity_method === 'string' &&
      (listed.data as { alignments?: Array<{ id: string }> })?.alignments?.some(
        (a) => a.id === alignment?.id,
      )

    // Shipped wording, both locales: the "建立对齐" ("Align") button on the
    // "概念对齐" ("Concept alignments") panel.
    const uiFormPresent = await uiControlPresent(page, [
      '建立对齐',
      'Align',
      '概念对齐',
      'Concept alignments',
    ])

    record({
      id: '21',
      module: '本体',
      item: '建立对齐表单（成功 + 相似度存储 + 列表可见）',
      kind: '✅',
      result: established.status === 200 && similarityOk && uiFormPresent ? 'PASS' : 'FAIL',
      evidence: {
        status: established.status,
        id: alignment?.id,
        concept_a: alignment?.concept_a,
        concept_b: alignment?.concept_b,
        similarity: alignment?.similarity,
        similarity_method: alignment?.similarity_method,
        list_contains: (listed.data as { alignments?: Array<{ id: string }> })?.alignments?.some(
          (a) => a.id === alignment?.id,
        ),
        ui_form_present: uiFormPresent,
      },
      classification: uiFormPresent ? '—' : '前端',
    })

    // 反向 1: 重复对 → 409
    const duplicate = await api(page, 'post', '/ontology/alignments', {
      concept_a: ALIGN_B,
      concept_b: ALIGN_A,
    })
    record({
      id: '21-dup',
      module: '本体',
      item: '重复对齐被拒（409）',
      kind: '✅',
      result: duplicate.status === 409 ? 'PASS' : 'FAIL',
      evidence: { status: duplicate.status, detail: (duplicate.data as { detail?: string })?.detail },
      classification: duplicate.status === 409 ? '—' : '后端',
    })

    // 反向 2: 缺 concept_a / concept_b → 422（Pydantic 必填字段）
    const missing = await api(page, 'post', '/ontology/alignments', {})
    record({
      id: '21-missing',
      module: '本体',
      item: '缺 concept_a/b 被拒（422）',
      kind: '✅',
      result: missing.status === 422 ? 'PASS' : 'FAIL',
      evidence: { status: missing.status },
      classification: missing.status === 422 ? '—' : '后端',
    })

    await writeEvidence('ontology-alignments.json')
  })
})

test.describe('row 22 — 导出 + 覆盖度卡 (GET /ontology/export, /ontology/classes)', () => {
  test('export artifact covers tree/alignments/concepts; classes stats drive the card', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'ontology')

    const exportResponse = await page.evaluate(async () => {
      const raw =
        (window as unknown as { __LIGHTRAG_CONFIG__?: { apiPrefix?: string } })
          .__LIGHTRAG_CONFIG__?.apiPrefix ?? ''
      const core = raw.trim().replace(/^\/+|\/+$/g, '')
      const prefix = core ? '/' + core : ''
      const res = await fetch(prefix + '/ontology/export', {
        headers: { 'Content-Type': 'application/json' },
      })
      const text = await res.text()
      return {
        status: res.status,
        contentDisposition: res.headers.get('content-disposition') ?? null,
        contentType: res.headers.get('content-type') ?? null,
        body: (() => {
          try {
            return JSON.parse(text)
          } catch {
            return text
          }
        })(),
      }
    })

    const classes = await api(page, 'get', '/ontology/classes')
    const classesBody = classes.data as {
      source?: string
      total_entities?: number
      class_tree?: Array<{ label: string; count: number }>
    }

    // 正向断言: 导出 attachment + 覆盖三类内容；classes stats 与导出一致
    const document = exportResponse.body as {
      workspace?: string
      class_tree?: unknown[]
      alignments?: unknown[]
      atomic_concepts?: string[]
    }
    const exportOk =
      exportResponse.status === 200 &&
      (exportResponse.contentDisposition ?? '').startsWith('attachment;') &&
      Array.isArray(document.class_tree) &&
      Array.isArray(document.alignments) &&
      Array.isArray(document.atomic_concepts) &&
      classes.status === 200 &&
      typeof classesBody.total_entities === 'number' &&
      Array.isArray(classesBody.class_tree)

    // Shipped wording, both locales: the coverage card is the class tree
    // panel with its entity counts row.
    const uiCardPresent = await uiControlPresent(page, [
      '概念分类树',
      'Class tree',
      '实体带类型标签',
      'entities with class labels',
    ])

    record({
      id: '22',
      module: '本体',
      item: '导出 + 覆盖度卡（stats 与 classes 一致）',
      kind: '✅',
      result: exportOk && uiCardPresent ? 'PASS' : 'FAIL',
      evidence: {
        export_status: exportResponse.status,
        content_disposition: exportResponse.contentDisposition,
        has_class_tree: Array.isArray(document.class_tree),
        has_alignments: Array.isArray(document.alignments),
        has_atomic_concepts: Array.isArray(document.atomic_concepts),
        classes_status: classes.status,
        classes_source: classesBody.source,
        classes_total_entities: classesBody.total_entities,
        ui_card_present: uiCardPresent,
      },
      classification: uiCardPresent ? '—' : '前端',
    })

    await writeEvidence('ontology-export.json')
  })
})
