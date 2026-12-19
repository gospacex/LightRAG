/**
 * Playwright config for the workbench acceptance specs.
 *
 * Runs against the dev server (5173) proxying to the single-worker backend
 * (9621); both servers are started manually (see the acceptance plan §〇),
 * not via webServer, because they need the Vite proxy env vars and a
 * single-worker uvicorn that this config cannot express.
 *
 * The JSON reporter writes the runner-level evidence; the specs also write
 * per-item evidence files via helpers.writeEvidence.
 */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e/workbench',
  timeout: 150_000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'e2e/results/playwright-report.json' }]],
  use: {
    baseURL: 'http://localhost:5173',
    headless: true,
  },
})
