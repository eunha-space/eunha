import { execSync } from 'node:child_process'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Short hash of the eunha commit this SPA was built from. Frontend and backend
// live in the same repo, so this identifies the running server build.
function commitHash() {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'unknown'
  }
}

// The server answers `/remote_interaction_helper` with the helper page; the
// dev server does the same, so the interaction dialog works under `vite dev`
// and `vite preview`.
function remoteInteractionHelper(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url?.split('?')[0] === '/remote_interaction_helper') {
      req.url = '/remote_interaction_helper.html'
    }
    next()
  }
  return {
    name: 'eunha-remote-interaction-helper',
    configureServer(server) {
      server.middlewares.use(rewrite)
    },
    // `vite preview` too, which the browser tests run against.
    configurePreviewServer(server) {
      server.middlewares.use(rewrite)
    },
  }
}

// The Rust server (axum) serves the built SPA from `frontend/dist`. In dev we
// proxy the C2S API and OAuth endpoints to the running eunha server on :3000.
export default defineConfig({
  define: {
    __COMMIT_HASH__: JSON.stringify(commitHash()),
  },
  plugins: [react(), tailwindcss(), remoteInteractionHelper()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      // The web app, and the page its interaction dialog frames to look up a
      // visitor's own server (`/remote_interaction_helper`).
      input: {
        main: path.resolve(__dirname, 'index.html'),
        remote_interaction_helper: path.resolve(__dirname, 'remote_interaction_helper.html'),
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/oauth': 'http://localhost:3000',
      '/.well-known': 'http://localhost:3000',
    },
  },
})
