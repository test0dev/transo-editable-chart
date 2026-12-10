import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import { registerRoutes, type FetchRegistration } from './src/host/routes.ts'
import { ChartRuntimeManager } from './src/host/runtime-manager.ts'
import { ChartWorkspaceManager } from './src/host/workspace.ts'

const root = fileURLToPath(new URL('.', import.meta.url))
const projectRoot = resolve(process.env.CHART_ROOT ?? resolve(root, 'examples'))
const scripts = resolve(root, 'skills/generating-editable-charts/scripts')

function readIncomingBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => { resolveBody(Buffer.concat(chunks)) })
    req.on('error', rejectBody)
  })
}

function attachPanelBackend(server: ViteDevServer | PreviewServer): void {
  const lifetime = new AbortController()
  const workspace = new ChartWorkspaceManager({ projectRoots: [projectRoot] })
  const runtime = new ChartRuntimeManager({
    runner: resolve(scripts, 'run.mjs'),
    renderer: resolve(scripts, 'render.py'),
  })
  const routes = new Map<string, FetchRegistration>()

  // Pre-warm the resident Python runtime as soon as dev server starts.
  void runtime.warmup().catch(() => undefined)

  const disposeRoutes = registerRoutes(
    {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      },
    },
    {
      workspace,
      runtime,
      resolveWorkspaceRoot: async () => projectRoot,
      signal: lifetime.signal,
    },
  )

  server.httpServer?.once('close', () => {
    lifetime.abort()
    disposeRoutes()
    workspace.dispose()
    void runtime.close()
  })

  server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
    const rawUrl = req.url ?? '/'
    const parsed = new URL(rawUrl, 'http://127.0.0.1')
    const route = routes.get(parsed.pathname)
    if (route === undefined) {
      next()
      return
    }

    const method = (req.method ?? 'GET').toUpperCase()
    if (!route.methods.includes(method as 'GET' | 'POST')) {
      res.statusCode = 405
      res.end('Method Not Allowed')
      return
    }

    const requestAbort = new AbortController()
    req.on('close', () => { requestAbort.abort() })

    try {
      const bodyBytes = method === 'POST' ? await readIncomingBody(req) : undefined
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(key, value)
        else if (Array.isArray(value)) headers.set(key, value.join(', '))
      }
      const webRequest = new Request(`http://127.0.0.1${rawUrl}`, {
        method,
        headers,
        ...(bodyBytes === undefined ? {} : { body: new Uint8Array(bodyBytes) }),
        signal: requestAbort.signal,
      })

      const webResponse = await route.fetch(webRequest)
      res.statusCode = webResponse.status
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value)
      })

      if (webResponse.body === null) {
        res.end()
        return
      }

      const contentType = webResponse.headers.get('content-type') ?? ''
      if (contentType.includes('text/event-stream')) {
        res.flushHeaders?.()
        const reader = webResponse.body.getReader()
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            if (value !== undefined) res.write(Buffer.from(value))
          }
        } catch {
          /* client disconnected */
        } finally {
          res.end()
        }
        return
      }

      const payload = Buffer.from(await webResponse.arrayBuffer())
      res.end(payload)
    } catch (error) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          ok: false,
          error: { code: 'internal', message: error instanceof Error ? error.message : String(error) },
        }),
      )
    }
  })
}

const chartPanelApi: Plugin = {
  name: 'transo-editable-chart-dev-backend',
  configureServer(server) {
    attachPanelBackend(server)
  },
  configurePreviewServer(server) {
    attachPanelBackend(server)
  },
}

export default defineConfig({
  base: './',
  plugins: [chartPanelApi],
  server: {
    host: '127.0.0.1',
    port: 6112,
    strictPort: false,
    watch: { ignored: ['**/examples/**', '**/lib/**', '**/dist/**'] },
  },
  preview: { host: '127.0.0.1', port: 6112, strictPort: false },
})
