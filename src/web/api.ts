import { readdir, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { EditorConnections } from './editor-connections.js'
import type { RenderOptions } from '../chart/render.js'
import { type Row, type Snapshot, readDataset, selectDataset, updateChart, renderChart } from '../chart/project.js'

export interface ChartApiOptions extends RenderOptions {
  workspaceRoot?: string
  roots?: string[]
  catalogRoots?: string[]
}

function respond(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function contains(root: string, path: string): boolean {
  const remainder = relative(root, path)
  return remainder === '' || (!isAbsolute(remainder) && remainder !== '..' && !remainder.startsWith(`..${sep}`))
}

function checkOrigin(req: IncomingMessage) {
  const origin = req.headers.origin
  if (origin && new URL(origin).host !== req.headers.host) throw new Error('Cross-origin requests are not allowed.')
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new Error('Cross-site requests are not allowed.')
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected application/json.')
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += part.length
    if (size > 8 * 1024 * 1024) throw new Error('Request exceeds the 8 MB limit.')
    parts.push(part)
  }
  const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected a JSON object.')
  return body as Record<string, unknown>
}

/** Creates a shared HTTP adapter with filesystem access restricted to configured roots. */
export function createChartApi(options: ChartApiOptions) {
  const editors = new EditorConnections(options)
  async function allowedPath(input: unknown, workspaceRoot?: string): Promise<string> {
    if (typeof input !== 'string' || !input.endsWith('.chart.json')) throw new Error('Choose a *.chart.json project.')
    const path = await realpath(input)
    if (workspaceRoot && !contains(await realpath(workspaceRoot), path)) {
      throw new Error('Project is outside the current workspace.')
    }
    if (workspaceRoot && options.roots === undefined) return path
    const roots = await Promise.all((options.roots ?? []).map(root => realpath(root)))
    if (!roots.some(root => contains(root, path))) throw new Error('Project is outside the configured project roots.')
    return path
  }

  async function projects(workspaceRoot?: string): Promise<{ name: string; path: string }[]> {
    const result: { name: string; path: string }[] = []
    // Two directory levels cover example collections without scanning a user's home.
    async function walk(directory: string, depth: number): Promise<void> {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const path = resolve(directory, entry.name)
        if (entry.isFile() && entry.name.endsWith('.chart.json')) {
          result.push({ name: basename(entry.name, '.chart.json'), path: await allowedPath(path, workspaceRoot) })
        } else if (entry.isDirectory() && depth > 0) await walk(path, depth - 1)
      }
    }
    for (const root of options.catalogRoots ?? options.roots ?? []) {
      if ((await stat(root)).isFile()) result.push({ name: basename(root, '.chart.json'), path: await allowedPath(root, workspaceRoot) })
      else await walk(root, 1)
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
  }

  async function handle(req: IncomingMessage, res: ServerResponse, workspaceRoot = options.workspaceRoot): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname
    if (!['/api/project', '/api/projects', '/api/events'].includes(route)) return false
    try {
      checkOrigin(req)
      if (route === '/api/events' && req.method === 'GET') {
        const project = await allowedPath(url.searchParams.get('project'), workspaceRoot)
        editors.open(project, url.searchParams.get('runtimeId'), res)
        return true
      }
      if (route === '/api/projects' && req.method === 'GET') {
        respond(res, 200, { projects: await projects(workspaceRoot) })
        return true
      }
      if (route !== '/api/project' || req.method !== 'POST') {
        respond(res, 405, { error: 'Method not allowed.' })
        return true
      }
      const body = await readBody(req)
      const projectPath = await allowedPath(body.projectPath, workspaceRoot)
      let snapshot: Snapshot
      switch (body.action) {
        case 'load': snapshot = await readDataset(projectPath); break
        case 'read': {
          if (typeof body.dataset !== 'string') throw new Error('Dataset name is required.')
          snapshot = await readDataset(projectPath, body.dataset)
          break
        }
        case 'select': {
          if (typeof body.dataset !== 'string') throw new Error('Dataset name is required.')
          snapshot = await selectDataset(projectPath, body.dataset)
          break
        }
        case 'save': {
          if (typeof body.dataset !== 'string') throw new Error('Dataset name is required.')
          if (typeof body.expectedUpdatedAt !== 'string') throw new Error('The chart version is required. Reload the project before saving.')
          if (body.rows !== undefined && (!Array.isArray(body.rows) || body.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))) throw new Error('Rows must be an array of objects.')
          if (body.style !== undefined && (!body.style || typeof body.style !== 'object' || Array.isArray(body.style))) throw new Error('Style must be an object.')
          if (body.expectedDataSha256 !== undefined && typeof body.expectedDataSha256 !== 'string') throw new Error('Invalid dataset revision.')
          const dataset = body.dataset
          const update = {
            expectedUpdatedAt: body.expectedUpdatedAt, expectedDataSha256: body.expectedDataSha256,
            rows: body.rows as Row[] | undefined, style: body.style as Record<string, unknown> | undefined,
          }
          snapshot = await editors.render(projectPath, body.runtimeId, options => updateChart(projectPath, dataset, update, options))
          break
        }
        case 'render': {
          if (typeof body.dataset !== 'string') throw new Error('Dataset name is required.')
          const dataset = body.dataset
          snapshot = await editors.render(projectPath, body.runtimeId, options => renderChart(projectPath, dataset, options))
          break
        }
        default: throw new Error('Unknown chart operation.')
      }
      respond(res, 200, snapshot)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      respond(res, message.includes('Stale chart update') ? 409 : 400, { error: message })
    }
    return true
  }
  return Object.assign(handle, { close: () => editors.close() })
}
