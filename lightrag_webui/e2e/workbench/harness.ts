/**
 * Workbench E2E harness (verify-workbench-acceptance).
 *
 * Reusable pieces for the law-case-workbench acceptance specs:
 *   - seed localStorage so the workspace entry boots without a login
 *     round-trip (empty API token for an open deployment + an explicit
 *     workspace selection so every request carries LIGHTRAG-WORKSPACE);
 *   - navigation that respects the repo's Playwright guidance:
 *     `wait_until="domcontentloaded"` + selector waits (NO networkidle —
 *     Vite dev's long-lived polling makes it time out);
 *   - network capture to assert request bodies/statuses from real
 *     browser traffic;
 *   - JSON evidence output: one file per spec, one row per interaction,
 *     with the fields the acceptance plan requires
 *     (item / request / response_status / ui_assertion / pass).
 *
 * The harness only records evidence; it never mutates product behaviour.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Page } from '@playwright/test'

export const WORKBENCH_BASE_URL =
  process.env.WORKBENCH_BASE_URL ?? 'http://localhost:9701/workspace'

/** Local storage keys from lib/storageKeys.ts. STORAGE_NS is the empty
 *  string, so the workspace-selection key renders as `lightrag::name`. */
const TOKEN_KEY = 'LIGHTRAG-API-TOKEN'
const WORKSPACE_SELECTION_KEY = 'lightrag::workspace-selection'

/** The workspace every seeded page pins in its requests. */
export const WORKSPACE = process.env.WORKBENCH_WORKSPACE ?? 'task4_verify'

export interface EvidenceItem {
  item: string
  request?: { method?: string; url?: string; body?: unknown }
  response_status?: number | string
  ui_assertion: string
  pass: boolean
  /** Frontend/backend/environment classification, required on FAIL rows. */
  classification?: string
}

export interface EvidenceReport {
  spec: string
  started_at: string
  base_url: string
  items: EvidenceItem[]
}

/**
 * Seed the workspace selection the SPA reads on boot: the selection makes
 * the SPA attach the LIGHTRAG-WORKSPACE header to every request so the
 * workspace-scoped assertions are deterministic. The auth token is NOT
 * seeded here — the acceptance deployment is fully open, and the entry's
 * own boot fetches the guest token from /auth-status (see openWorkbench).
 */
export async function seedWorkbench(
  page: Page,
  workspace: string = WORKSPACE,
): Promise<void> {
  await page.addInitScript(
    ([selectionKey, selection]) => {
      window.localStorage.setItem(
        selectionKey,
        JSON.stringify({ workspace: selection, updatedAt: new Date().toISOString() }),
      )
    },
    [WORKSPACE_SELECTION_KEY, workspace] as const,
  )
}

/**
 * Open the workspace entry the way a real guest boots it: the first
 * navigation lands on the entry's /welcome gate, whose own /auth-status
 * round trip mints the guest token for an open deployment; the entry is
 * then reloaded with that token and the seeded selection in place. Waiting
 * on the app shell's nav keeps the repo's Playwright guidance
 * (domcontentloaded + selector waits, no networkidle).
 */
export async function openWorkbench(page: Page): Promise<void> {
  await seedWorkbench(page)
  await page.goto(WORKBENCH_BASE_URL, { waitUntil: 'domcontentloaded' })
  const token = await page.evaluate(async () => {
    const res = await fetch('/auth-status', { headers: { Accept: 'application/json' } })
    const body = (await res.json()) as { access_token?: string }
    return body.access_token ?? ''
  })
  if (token) {
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [TOKEN_KEY, token] as const,
    )
  }
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('nav').first().waitFor({ timeout: 30_000 })
}

/** Navigate a workspace module through the board's own nav links. */
export async function openModule(page: Page, module: string): Promise<void> {
  const nav = page.locator(`nav a[href*="${module}"]`).first()
  await expectVisible(nav, 30_000)
  await nav.click()
  await page.waitForLoadState('domcontentloaded')
  // Module pages are lazy chunks: domcontentloaded fires before React
  // mounts the page (its filter bar, composer or rail). Without a
  // settle, a pageShowsText check races the mount and records a
  // shipped control as absent.
  await page.waitForTimeout(1500)
}

async function expectVisible(locator: ReturnType<Page['locator']>, timeout: number): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout })
}

/**
 * True when the page shows text matching any of `needles`. Used to record
 * a shipped control's presence without coupling to one i18n string.
 */
export async function pageShowsText(
  page: Page,
  needles: string[],
): Promise<boolean> {
  for (const needle of needles) {
    const found = await page
      .getByText(needle, { exact: false })
      .first()
      .isVisible()
      .catch(() => false)
    if (found) return true
  }
  return false
}

/** Browser-visible API prefix the deployed page itself uses
 *  (`window.__LIGHTRAG_CONFIG__.apiPrefix`). */
export async function runtimeApiPrefix(page: Page): Promise<string> {
  return page.evaluate(() => {
    const raw =
      (window as unknown as { __LIGHTRAG_CONFIG__?: { apiPrefix?: string } })
        .__LIGHTRAG_CONFIG__?.apiPrefix ?? ''
    const core = raw.trim().replace(/^\/+|\/+$/g, '')
    return core ? '/' + core : ''
  })
}

export interface ApiCall {
  method: string
  url: string
  body: unknown
  status: number
  /** True when the browser request carried LIGHTRAG-WORKSPACE (the workspace
   *  selection the SPA attaches to every request). */
  workspace_header: boolean
}

/**
 * Collect backend calls made from the page (real browser network traffic).
 * Entries are pushed at REQUEST time — a caller that only needs the request
 * side of an interaction (method, URL, body, workspace header) does not wait
 * out an embedding-retry-stalled response; the response status patches the
 * entry when it eventually arrives.
 */
export function attachApiCapture(page: Page): { calls: ApiCall[] } {
  const calls: ApiCall[] = []
  const statusByUrl = new Map<string, number>()
  page.on('request', (req) => {
    const headers = req.headers() as Record<string, string | undefined>
    calls.push({
      method: req.method(),
      url: req.url(),
      body: (() => {
        const postData = req.postData()
        return postData === null || postData === undefined ? undefined : safeJson(postData)
      })(),
      status: 0,
      workspace_header: headers['lightrag-workspace'] === WORKSPACE,
    })
  })
  page.on('response', (res) => {
    statusByUrl.set(res.url(), res.status())
    const entry = calls.find((call) => call.url === res.url() && call.status === 0)
    if (entry) entry.status = res.status()
  })
  return { calls }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Wait until a captured call matching `predicate` has arrived. */
export async function waitForApi(
  page: Page,
  calls: ApiCall[],
  predicate: (call: ApiCall) => boolean,
): Promise<ApiCall | null> {
  const deadline = Date.now() + 30_000
  for (;;) {
    const found = calls.find((c) => predicate(c))
    if (found) return found
    if (Date.now() > deadline) return null
    await page.waitForTimeout(250)
  }
}

/**
 * Drive an API call from inside the page context: real browser network,
 * real host, the same origin the SPA itself uses. The LIGHTRAG-WORKSPACE
 * header is attached by reading the seeded selection, so the workspace
 * scope of the assertion is the real client behaviour.
 */
export interface ApiResult {
  status: number
  data: unknown
}

/**
 * Drive an API call from inside the page context: real browser network,
 * real host, the same origin the SPA itself uses. The LIGHTRAG-WORKSPACE
 * header is attached from the seeded selection, so the workspace scope of
 * the assertion is the real client behaviour.
 *
 * `timeoutMs` bounds the server wait: a query against the acceptance
 * deployment spends its embedding retries (no callable embedding
 * endpoint) before answering, which otherwise outruns the test budget.
 * A status of 0 means the answer did not arrive within the budget.
 */
export async function api(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 45_000,
): Promise<ApiResult> {
  const prefix = await runtimeApiPrefix(page)
  const response = await page.evaluate(
    async ([verb, url, workspace, payload, budget]) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), budget)
      try {
        const res = await fetch(url, {
          method: verb,
          headers: {
            'Content-Type': 'application/json',
            'LIGHTRAG-WORKSPACE': workspace,
          },
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: controller.signal,
        })
        const text = await res.text()
        let data: unknown = null
        try {
          data = JSON.parse(text)
        } catch {
          data = text
        }
        return { status: res.status, data }
      } catch {
        return { status: 0, data: `aborted: no response within ${budget}ms` }
      } finally {
        clearTimeout(timer)
      }
    },
    [method, prefix + path, WORKSPACE, body, timeoutMs] as const,
  )
  return { status: response.status, data: response.data }
}

// --- JSON evidence output -------------------------------------------------

const EVIDENCE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'evidence')

export function beginReport(spec: string): {
  append: (item: EvidenceItem) => void
  finish: () => EvidenceReport
} {
  const items: EvidenceItem[] = []
  const startedAt = new Date().toISOString()
  return {
    append: (item) => {
      if (!item.pass && !item.classification) {
        throw new Error(`evidence item "${item.item}" recorded FAIL without classification`)
      }
      items.push(item)
    },
    finish: () => {
      if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
      const report: EvidenceReport = {
        spec,
        started_at: startedAt,
        base_url: WORKBENCH_BASE_URL,
        items,
      }
      writeFileSync(join(EVIDENCE_DIR, `${spec}.json`), JSON.stringify(report, null, 2))
      return report
    },
  }
}
