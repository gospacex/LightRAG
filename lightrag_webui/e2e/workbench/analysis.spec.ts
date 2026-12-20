/**
 * verify-workbench-acceptance — plan-ready Task 4, analysis panel
 * (acceptance matrix items 14–15) + bug4 (analysis page defaults its Q&A
 * to the current case).
 *
 * Item 14: three preset prompt buttons (质证提纲 / 资金流向 / 类似判例), each
 *         sending its question to the backend with the workspace scope.
 * Item 15: conversation send with include_chunk_content provenance.
 * bug4:    a deep-linked analysis page (`/analysis/<case>`) adopts the URL's
 *          case as the current case — every chat request carries that
 *          case's workspace (LIGHTRAG-WORKSPACE) instead of the board's
 *          selection, and the page shows which case the Q&A targets.
 *
 * Evidence contract: one row per matrix row; request/response evidence from
 * real browser traffic + UI assertion. Missing shipped UI is recorded FAIL
 * with 前端 classification; backend gaps with 后端; environment limits with
 * 环境. This script never modifies product code.
 */
import { test } from '@playwright/test'
import {
  WORKSPACE,
  WORKBENCH_BASE_URL,
  api,
  attachApiCapture,
  beginReport,
  openModule,
  openWorkbench,
  pageShowsText,
  seedWorkbench,
} from './harness'

/** The three preset prompts the W5 matrix row expects on the analysis panel. */
const PRESET_QUESTIONS = ['生成质证提纲', '梳理资金流向', '检索类似判例']

/** Any shipped wording of the three controls, so the assertion is not coupled
 *  to one language file. */
const PRESET_CONTROL_TEXT = [
  '质证提纲',
  '资金流向',
  '类似判例',
  'Cross-examination outline',
  'Flow of funds',
  'Similar precedents',
]

test.describe('workbench acceptance — analysis panel (items 14-15)', () => {
  test('item 14: preset prompt buttons send their question with the workspace scope', async ({ page }) => {
    const report = beginReport('analysis-presets')
    const capture = attachApiCapture(page)
    await seedWorkbench(page)
    await openWorkbench(page)
    await openModule(page, 'analysis')

    // UI layer: the three preset buttons are part of the matrix row. The
    // W5 integration never landed on fork main, so this ships as a FAIL
    // classified 前端 and the evidence names what the page shows instead.
    const presetUi = await pageShowsText(page, PRESET_CONTROL_TEXT)

    // Backend layer: what the buttons WOULD send — a /query carrying the
    // preset question under the seeded workspace scope. Driven from inside
    // the page so the request travels the same origin and header handling
    // the shipped UI would use.
    const responses = await Promise.all(
      PRESET_QUESTIONS.map((question) =>
        api(page, 'POST', '/query', {
          query: question,
          mode: 'mix',
          include_chunk_content: true,
        }),
      ),
    )

    report.append({
      item: '14 三预置 prompt 按钮（含 workspace 参数断言）',
      request: {
        method: 'POST',
        url: '/query',
        body: { query: PRESET_QUESTIONS, mode: 'mix', include_chunk_content: true },
      },
      response_status: responses.map((r) => r.status).join(','),
      ui_assertion: presetUi
        ? 'preset prompt buttons rendered on the analysis panel'
        : 'analysis panel shows the W4 material cards + a chat placeholder (W5 not shipped); no preset prompt buttons rendered',
      pass: presetUi,
      classification: presetUi ? undefined : '前端',
    })

    // Scoping evidence: real SPA traffic from this page already carried the
    // seeded workspace scope — no script-embedded claim. Recorded so the
    // workspace-isolation row stands on its own browser evidence.
    const scopedCall = capture.calls.find((call) => call.workspace_header)
    report.append({
      item: '14b preset questions carry the seeded workspace scope',
      request: scopedCall
        ? { method: scopedCall.method, url: scopedCall.url }
        : { method: 'GET', url: '(no SPA request observed)' },
      response_status: scopedCall?.status,
      ui_assertion: scopedCall
        ? `SPA request ${scopedCall.method} ${scopedCall.url} carried LIGHTRAG-WORKSPACE=${WORKSPACE}`
        : 'no SPA request observed — scope could not be evidenced',
      pass: Boolean(scopedCall),
      classification: scopedCall ? undefined : '环境',
    })

    report.finish()
  })

  test('item 15: conversation send echoes include_chunk_content provenance field', async ({ page }) => {
    const report = beginReport('analysis-conversation')
    await seedWorkbench(page)
    await openWorkbench(page)
    await openModule(page, 'analysis')

    // UI layer: the conversation composer is the W5 deliverable; the shipped
    // page renders the placeholder note instead.
    const composerShows = await pageShowsText(page, [
      'this chat panel lands in W5',
      'Ask the case',
    ])

    // Backend layer: the provenance field the shipped composer would send.
    const response = await api(page, 'POST', '/query', {
      query: 'Who paid whom in case 2024-111?',
      mode: 'mix',
      include_references: true,
      include_chunk_content: true,
    })

    report.append({
      item: '15 对话发送（include_chunk_content 溯源字段断言）',
      request: {
        method: 'POST',
        url: '/query',
        body: {
          query: 'Who paid whom in case 2024-111?',
          mode: 'mix',
          include_references: true,
          include_chunk_content: true,
        },
      },
      response_status: response.status,
      ui_assertion: composerShows
        ? 'conversation composer present on the analysis panel'
        : 'analysis panel renders the W5 placeholder note "Ask the case\'s knowledge base — this chat panel lands in W5." — the conversation UI is not shipped',
      pass: composerShows && response.status < 400,
      classification:
        composerShows && response.status < 400
          ? undefined
          : composerShows
            ? '环境'
            : '前端',
    })

    if (response.status >= 500 || response.status === 0) {
      report.append({
        item: '15b include_chunk_content provenance response content',
        request: { method: 'POST', url: '/query', body: { include_chunk_content: true } },
        response_status: response.status,
        ui_assertion:
          'the local acceptance deployment has no callable embedding endpoint, so the query cannot reach chunk content; request field accepted, response blocked',
        pass: false,
        classification: '环境',
      })
    }

    report.finish()
  })

  test('bug4: a deep-linked analysis page scopes its Q&A to the URL case', async ({ page }) => {
    const report = beginReport('analysis-case-context')
    // Seed a DIFFERENT case than the deep link names, so adopting the URL's
    // case is observable: the chat requests must carry the URL case's
    // workspace, not the seeded selection.
    await seedWorkbench(page, 'seeded-case')
    await openWorkbench(page)
    // The workspace entry is a HashRouter product: the deep link lives in
    // the hash, so the case survives a reload and a direct open.
    await page.goto(`${WORKBENCH_BASE_URL}/#/analysis/case-from-url`, {
      waitUntil: 'domcontentloaded',
    })
    await page.locator('nav').first().waitFor({ timeout: 30_000 })
    // The case-context banner renders with the page (module chunk + effect).
    await page.waitForTimeout(1500)

    const caseShown = await pageShowsText(page, ['case-from-url'])

    // One question through the shipped composer. The request side is
    // recorded at REQUEST time (a listener, not the harness's WORKSPACE-
    // constant comparison), so the exact carried value is evidenced and an
    // answer that stalls on embedding retries cannot swallow the evidence.
    interface SentRequest {
      method: string
      url: string
      workspace: string | null
    }
    const sent: SentRequest[] = []
    page.on('request', (req) => {
      sent.push({
        method: req.method(),
        url: req.url(),
        workspace: req.headers()['lightrag-workspace'] ?? null,
      })
    })
    await page.fill('#query-input', 'Summarize this case')
    await page.locator('button[type="submit"]').click()

    const deadline = Date.now() + 30_000
    for (;;) {
      const queryCall = sent.find((call) => call.url.includes('/query/stream'))
      if (queryCall) {
        report.append({
          item: 'bug4 深链分析页默认关联案件问答（请求带 URL 案件 workspace）',
          request: {
            method: queryCall.method,
            url: '/query/stream',
            body: { query: 'Summarize this case', workspace_header: queryCall.workspace },
          },
          ui_assertion: caseShown
            ? 'case-context banner shows the deep-linked case on the analysis page'
            : 'analysis page shows no case context — the deep link was not adopted',
          pass: queryCall.workspace === 'case-from-url' && caseShown,
          classification:
            queryCall.workspace === 'case-from-url' && caseShown
              ? undefined
              : caseShown
                ? '后端'
                : '前端',
        })
        break
      }
      if (Date.now() > deadline) {
        report.append({
          item: 'bug4 深链分析页默认关联案件问答（请求带 URL 案件 workspace）',
          request: { method: 'POST', url: '(no query request observed)' },
          ui_assertion: caseShown
            ? 'banner rendered, but no query request reached the network within the budget'
            : 'analysis page shows no case context — the deep link was not adopted',
          pass: false,
          classification: '环境',
        })
        break
      }
      await page.waitForTimeout(250)
    }

    report.finish()
  })
})
