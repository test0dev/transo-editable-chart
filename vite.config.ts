import tailwind from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { defineConfig, type Plugin, type ProxyOptions, type ViteDevServer, type PreviewServer } from 'vite'
import { createChartApi } from './src/web/api.js'

const root = fileURLToPath(new URL('.', import.meta.url))
const projectRoot = resolve(process.env.CHART_ROOT ?? resolve(root, 'examples'))
const target = process.env.CHART_API_TARGET ? new URL(process.env.CHART_API_TARGET) : undefined
if (target && (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash)) {
  throw new Error('CHART_API_TARGET must be an HTTP(S) origin with an optional base path.')
}
const scripts = resolve(root, 'skills/generating-editable-charts/scripts')
const chartApi: Plugin = {
  name: 'editable-chart-api',
  configureServer(server) {
    attach(server)
  },
  configurePreviewServer(server) {
    attach(server)
  },
}

/** Check the browser-facing origin before proxy headers are rewritten for the backend. */
function attach(server: ViteDevServer | PreviewServer): void {
  const api = createChartApi({ roots: [projectRoot], runner: resolve(scripts, 'run.mjs'), renderer: resolve(scripts, 'render.py') })
  server.httpServer?.once('close', api.close)
  server.middlewares.use((req, res, next) => {
    if (!target) { void api(req, res).then(handled => { if (!handled) next() }).catch(next); return }
    if (!req.url?.startsWith('/api/')) { next(); return }
    try {
      if ((req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Cross-origin proxy requests are not allowed.' }))
        return
      }
      next()
    } catch (error) { next(error) }
  })
}

const proxy: Record<string, ProxyOptions> | undefined = target ? {
  '/api/': {
    target: target.href.replace(/\/$/, ''),
    changeOrigin: true,
    configure(proxyServer) {
      proxyServer.on('proxyReq', proxyReq => {
        // The browser origin was checked above. The backend sees its own origin and Host.
        proxyReq.setHeader('origin', target.origin)
      })
    },
  },
} : undefined

export default defineConfig({
  base: './',
  plugins: [tailwind(), chartApi],
  server: { host: '127.0.0.1', port: 6112, strictPort: true, proxy, watch: { ignored: ['**/examples/**', '**/dist/**'] } },
  preview: { host: '127.0.0.1', port: 6112, strictPort: true, proxy },
  build: { outDir: 'dist/web', emptyOutDir: true, target: 'es2022' },
})
