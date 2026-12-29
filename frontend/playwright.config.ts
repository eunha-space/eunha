import { createHash } from 'node:crypto'
import { defineConfig, devices } from '@playwright/test'

// Client-only smoke tests. They run against the Vite dev server; API calls fail
// without a backend, but the surfaces under test (theme switcher, header) are
// purely client-side.
//
// The server gets a port of this checkout's own, not Vite's 5173: a dev server
// already running there may serve another checkout, and reusing it would test
// that checkout's code. `E2E_PORT` picks one by hand.
const port = Number(process.env.E2E_PORT) || 5200 + (createHash('sha256').update(import.meta.dirname).digest().readUInt16BE(0) % 700)
const url = `http://localhost:${port}`
// Where the production build for the tests goes, apart from `dist`, which the
// server serves.
const out = 'node_modules/.cache/e2e-dist'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  use: {
    baseURL: url,
    trace: 'on-first-retry',
    // The tests find things by their English names; the interface follows the
    // browser's language when nothing else picks one (see src/i18n.tsx).
    locale: 'en-US',
  },
  projects: [
    // Not what only iPhone and iPad do, but for the tests marked `@chromium`.
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      grepInvert: /ios-(app-tabs|profile-swipe|swipe)\.spec\.ts(?!.*@chromium)/,
    },
    // What only iPhone and iPad do, in the engine they do it in.
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: 'ios-*.spec.ts', grepInvert: /@chromium/ },
  ],
  // A production build, served by `vite preview`: each page is a few bundled
  // files, where the dev server sends hundreds of modules for every test's
  // first load. `E2E_DEV=1` tests against the dev server instead, which
  // reuses one already running and needs no build.
  webServer: {
    command: process.env.E2E_DEV
      ? `npx vite --port ${port} --strictPort`
      : `npx vite build --outDir ${out} --emptyOutDir --logLevel warn && npx vite preview --outDir ${out} --port ${port} --strictPort`,
    url,
    // A server already on the port may be serving an older build.
    reuseExistingServer: !process.env.CI && !!process.env.E2E_DEV,
    timeout: 120_000,
  },
})
