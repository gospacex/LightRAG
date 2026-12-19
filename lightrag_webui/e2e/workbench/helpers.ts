/**
 * Acceptance-test helpers for the workbench acceptance specs.
 *
 *uben
 * e2e =
 * The evidence contract of the acceptance plan
 * (docs/superpowers/plans/2026-12-19-workbench-acceptance-plan.md §〇.1): every
 * ✅ matrix row must show BOTH layers of evidence —
 *   1. backend layer: a request driven from inside the page context (real
 *      browser network call, real auth flow via seed localStorage), asserting
 *      request/response semantics;
 *   2. frontend layer: the UI control the matrix row names is present and
 *      echoes the response. A control the deployed page never shipped is
 *      recorded as `ui_form_present: false` so the FAIL verdict can be
 *      attributed to the frontend layer instead of the backend.
 *
 * Run under Playwright against the dev server (5173) proxying to the single
 * -worker backend (9621). No networkidle waits: Vite dev's long-lived polling
 * makes networkidle time out (AGENTS.md frontend debugging guidance).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'

export const WORKSPACE_URL = '/workspace.html'

/**
 * The browser-visible API prefix the deployed page itself uses
 * (`window.__LIGHTRAG_CONFIG__.apiPrefix`, injected by the server or by the
 * dev config plugin). Reading it instead of hardcoding keeps the helper
 * faithful under any prefix layout: unprefixed local dev (''), /
 * site-prefixed multi-site dev, or a prefixed production mount.
 */
async function runtimeApiPrefix(page: Page): Promise<string> {
  return page.evaluate(() => {
    const raw =
      (window as unknown as { __LIGHTRAG_CONFIG__?: { apiPrefix?: string } })
        .__LIGHTRAG_CONFIG__?.apiPrefix ?? ''
    const core = raw.trim().replace(/^\/+|\/+$/g, '')
    return core ? '/' + core : ''
  })
}

export type EvidenceKind = '✅' | '🔍'

export interface AcceptanceItem {
  /** Matrix row number (section 一 of the acceptance plan). */
  id: string
  module: string
  item: string
  kind: EvidenceKind
  result: 'PASS' | 'FAIL' | 'SKIP'
  /** curl/script evidence: statuses, bodies, booleans, excerpts. */
  evidence: Record<string, unknown>
  /** Frontend/backend/environment, or '—' for PASS. */
  classification?: '前端' | '后端' | '环境' | '—'
}

const items: AcceptanceItem[] = []
let suiteTitle = ''

export function record(item: AcceptanceItem): void {
  items.push(item)
  if (item.result === 'FAIL' && !item.classification) {
    throw new Error(`acceptance item ${item.id} recorded FAIL without classification`)
  }
}

export function setSuiteTitle(title: string): void {
  suiteTitle = title
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'results')

// Items recorded before the last write: each spec test writes its own file,
// so a file only carries the items recorded since the previous write (the
// two specs run in one process and share this module state).
let writtenCount = 0

export async function writeEvidence(filename: string): Promise<string> {
  if (!existsSync(resultsDir)) mkdirSync(resultsDir, { recursive: true })
  const path = join(resultsDir, filename)
  writeFileSync(
    path,
    JSON.stringify(
      {
        suite: suiteTitle,
        generated_at: new Date().toISOString(),
        items: items.slice(writtenCount),
      },
      null,
      2,
    ),
    'utf8',
  )
  writtenCount = items.length
  return path
}

/**
 * Enter the workspace app with a clean seeded localStorage state.
 *
 * `LIGHTRAG-API-TOKEN` is seeded empty: the local fallback deployment runs
 * without an API key, and the API client only sends Authorization when the
 * token is non-empty. A workspace selection is optional — the workspace
 * entry serves the server's default workspace when none is stored.
 *
 * The workspace entry is a separate HTML product (HashRouter): without a
 * valid token it lands on the public welcome page (#/welcome), and guest
 * activation happens ONLY through the explicit "Enter workspace" click —
 * /auth-status is re-requested and its guest token activated there. Once
 * inside, module navigation clicks nav links in the SAME document (no
 * re-goto: a fresh document re-runs the init script and would wipe the
 * activated token).
 */
export async function enterWorkspace(
  page: Page,
  options: { workspace?: string } = {},
): Promise<void> {
  const selection = options.workspace
    ? JSON.stringify({ workspace: options.workspace, updatedAt: new Date().toISOString() })
    : undefined
  await page.addInitScript(
    ([token, selection]) => {
      localStorage.setItem('LIGHTRAG-API-TOKEN', token)
      if (selection !== undefined) {
        localStorage.setItem('lightrag::workspace-selection', selection)
      }
    },
    (['', selection] as [string, string | undefined]),
  )
  // Two attempts: the dev server occasionally serves a half-compiled chunk
  // right after another test's activity (HMR churn), leaving the board page
  // unmounted; a fresh navigation settles it. Each attempt re-seeds
  // localStorage, so re-running the guest activation is exact.
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(WORKSPACE_URL, { waitUntil: 'domcontentloaded' })

    // Environmental precondition: the entry shows a "WebUI access could not
    // be determined" gate while the backend is dead or still starting.
    // Waiting for /health here keeps that failure classified as an
    // environment issue instead of a UI-layer FAIL.
    const healthDeadline = Date.now() + 60_000
    for (;;) {
      const healthy = await page
        .evaluate(async () => {
          try {
            const res = await fetch('/health')
            return res.ok
          } catch {
            return false
          }
        })
        .then(() => true)
        .catch(() => false)
      if (healthy || Date.now() >= healthDeadline) break
      await page.waitForTimeout(1000)
    }

    await expect(page.locator('body')).toBeVisible({ timeout: 30_000 })

    // Auth-disabled local deployment: the welcome page's primary action
    // activates the guest token and lands on the board (#/). Absent when a
    // valid (seeded) token already authenticated the entry. The body is
    // visible before React mounts, so wait for the button itself.
    const enterButton = page.getByRole('button', { name: /enter workspace/i }).first()
    const welcomeGated = await enterButton
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false)
    if (welcomeGated) {
      await enterButton.click()
      await page.waitForURL(/#\/$/, { timeout: 30_000 })
    }

    // Board shell ready: the module nav lives in the shell (react-router
    // Links rendered as anchors), so waiting for it proves both the board
    // page and the shell landed after guest activation.
    const shellLanded = await expect(
      page.locator('nav a[href*="source"]').first(),
    )
      .toBeVisible({ timeout: 30_000 })
      .then(() => true)
      .catch(() => false)
    if (shellLanded) return
  }
  throw new Error('workspace shell did not land after two attempts')
}

/** Navigate a workspace module (board/source/graph/ontology/analysis/search/settings). */
export async function openModule(page: Page, module: string): Promise<void> {
  const nav = page.locator(`nav a[href*="${module}"]`).first()
  await expect(nav).toBeVisible({ timeout: 30_000 })
  await nav.click()
  await page.waitForLoadState('domcontentloaded')
}

/**
 * Drive an API call from inside the page context: real browser network,
 * real auth header handling, real host. Returns the parsed response so the
 * assertion layer can check status + body together.
 */
export async function api(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const prefix = await runtimeApiPrefix(page)
  const response = await page.evaluate(
    async ([verb, url, payload]) => {
      const res = await fetch(url, {
        method: verb,
        headers: { 'Content-Type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      })
      const text = await res.text()
      const data = (() => {
        try {
          return JSON.parse(text)
        } catch {
          return text
        }
      })()
      return { status: res.status, data, headers: Object.fromEntries(res.headers) }
    },
    ([method, prefix + path, body] as [string, string, unknown]),
  )
  return { status: response.status, data: response.data }
}

/**
 * True when the UI shows the control a matrix row names (form, button, list
 * region). Locator text is the plan's own vocabulary so a shipped change in
 * wording fails loudly rather than silently flipping to "missing". Panels
 * render their headers after an async data fetch, so each probe is given a
 * settle window instead of a single snapshot check.
 */
export async function uiControlPresent(
  page: Page,
  descriptions: string[],
  settleMs = 8_000,
): Promise<boolean> {
  const deadline = Date.now() + settleMs
  for (;;) {
    for (const description of descriptions) {
      const found = await page
        .getByText(description, { exact: false })
        .first()
        .isVisible()
        .catch(() => false)
      if (found) return true
    }
    if (Date.now() >= deadline) return false
    await page.waitForTimeout(250)
  }
}
