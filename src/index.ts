/** DSH Host routes and bundled Skill registration for portable chart projects. */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { parse } from 'yaml'
import { createChartApi } from './web/api.ts'
import { resolvePluginResources } from './runtime.ts'

const BASE = '/generating-editable-charts'

/** Host configuration for local project access and packaged resources. */
export interface Config {
  projectRoots?: string[]
  /** Physical package directory for renderer and Skill resources outside Electron ASAR. */
  assetRoot?: string
}

/** The Cordis services used by this independently built plugin. */
interface HostContext {
  effect(effect: () => (() => void), label?: string): void
  inject(services: string[], callback: (context: HostContext) => void | Promise<void>): void
  workspaceRegistry: { list(): { path: string; sessionIds: readonly string[] }[] }
  webServer: {
    register(route: { kind: 'prefix'; path: string; handler(req: IncomingMessage, res: ServerResponse): Promise<void> }): () => void
  }
  skills: {
    register(skill: {
      name: string; description: string; content: string; source: string; path: string
      resourceBase: { kind: 'directory'; path: string }
      invocation: { modelInvocable: boolean; userInvocable: boolean }
    }): () => void
  }
}

export const inject = ['webServer', 'workspaceRegistry']

/** Register the shared editor and project API, with effects disposed by Cordis. */
export function apply(ctx: HostContext, config: Config = {}): void {
  const { assetRoot } = resolvePluginResources(config, new URL('../', import.meta.url))
  const api = createChartApi({
    roots: config.projectRoots,
    catalogRoots: [],
    runner: path.join(assetRoot, 'skills/generating-editable-charts/scripts/run.mjs'),
    renderer: path.join(assetRoot, 'skills/generating-editable-charts/scripts/render.py'),
  })
  ctx.effect(() => api.close, 'editable-charts editor connections')
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: BASE,
    async handler(req, res) {
      const original = req.url
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (url.pathname === BASE) {
          res.writeHead(302, { Location: `${BASE}/${url.search}` })
          res.end()
          return
        }
        const route = url.pathname.slice(BASE.length + 1)
        const scoped = /^session\/([^/]+)\/(.*)$/.exec(route)
        const relative = scoped?.[2] ?? route
        if (relative.startsWith('api/')) {
          const sessionId = scoped && decodeURIComponent(scoped[1])
          const workspace = sessionId && ctx.workspaceRegistry.list().find(item => item.sessionIds.includes(sessionId))
          if (!workspace) {
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Open the chart from its workspace.' }))
            return
          }
          req.url = `/${relative}${url.search}`
          if (await api(req, res, workspace.path)) return
          res.writeHead(404).end()
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405).end()
          return
        }
        const webRoot = path.join(assetRoot, 'dist/web')
        const asset = path.resolve(webRoot, decodeURIComponent(relative || 'index.html'))
        if (!asset.startsWith(`${webRoot}${path.sep}`)) {
          res.writeHead(403).end()
          return
        }
        const content = await readFile(asset)
        const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
        res.writeHead(200, {
          'Content-Type': `${types[path.extname(asset)] ?? 'application/octet-stream'}; charset=utf-8`,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : content)
      } catch (error) {
        if (res.headersSent) { res.destroy(); return }
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
      } finally {
        req.url = original
      }
    },
  }), 'editable-charts HTTP routes')

  ctx.inject(['skills'], async scope => {
    const skillDir = path.join(assetRoot, 'skills/generating-editable-charts')
    const skillPath = path.join(skillDir, 'SKILL.md')
    const document = await readFile(skillPath, 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(document)
    if (!match) throw new Error('Bundled chart Skill has no YAML frontmatter')
    const metadata = parse(match[1]) as { name: string; description: string }
    scope.effect(() => scope.skills.register({
      name: metadata.name, description: metadata.description, content: match[2], source: 'bundled',
      path: skillPath, resourceBase: { kind: 'directory', path: skillDir },
      invocation: { modelInvocable: true, userInvocable: true },
    }), 'generating-editable-charts Skill')
  })
}
