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
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
