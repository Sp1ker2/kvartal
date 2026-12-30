import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: ['kvartal.spec.ts', 'api.spec.ts'], // the browser version has its own config
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 1, // tests share one city and break it in different ways
  forbidOnly: !!process.env.CI,
  use: {
    launchOptions: { args: ['--mute-audio'] },
    baseURL: process.env.BASE_URL ?? 'http://localhost:8095',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
})
