import { defineConfig } from '@playwright/test'

// SCREEN_URL tests a deployed page. Without it, the current code is built with the real database settings
// (.env.development.local) into a folder that is never committed.
const deployed = process.env.SCREEN_URL
const outDir = 'node_modules/.screen-test'

export default defineConfig({
  testDir: 'tests/screen',
  testMatch: 'dashboard.spec.ts',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: deployed ?? 'http://localhost:4320',
    channel: 'chrome',
    viewport: { width: 1536, height: 864 },
    screenshot: 'only-on-failure',
  },
  webServer: deployed ? undefined : {
    command: `npx vite build --mode development --outDir ${outDir} && npx vite preview --outDir ${outDir} --port 4320 --strictPort`,
    url: 'http://localhost:4320',
    timeout: 90_000,
  },
})
