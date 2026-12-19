/**
 * Playwright config for the workbench acceptance specs (verify-workbench-
 * acceptance, plan-ready Task 4). The local acceptance server (single
 * worker, workspace task4_verify, built webui served by the server itself)
 * is expected to be running at WORKBENCH_BASE_URL — the config does not
 * start it. Evidence JSON is written by each spec through its harness.
 */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './workbench',
  timeout: 120_000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.WORKBENCH_BASE_URL ?? 'http://localhost:9701/workspace',
    headless: true,
  },
})
