import { readDataset, renderChart, selectDataset, updateChart, type Row, type Snapshot } from '../chart/project.ts'
import { ROUTES, type ChartSseEvent, type RuntimeStatusData } from '../shared/protocol.ts'
import { ChartRuntimeManager } from './runtime-manager.ts'
import { ChartWorkspaceManager, WorkspaceError } from './workspace.ts'

export interface FetchRegistration {
  path: string
  methods: readonly ('GET' | 'POST')[]
  requestBody: 'buffered'
  fetch: (request: Request) => Promise<Response>
}

export interface HostConnectionLike {
  fetch: { register(route: FetchRegistration): () => unknown }
}

export interface RouteDeps {
  readonly workspace: ChartWorkspaceManager
  readonly runtime: ChartRuntimeManager
  readonly resolveWorkspaceRoot: (sessionId: string) => Promise<string | undefined>
  readonly signal: AbortSignal
}

const SSE_HEARTBEAT_MS = 15_000
const encoder = new TextEncoder()

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
}

function errorResponse(error: unknown): Response {
  if (error instanceof WorkspaceError) {
    return json(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.status,
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('Stale chart update')) {
    return json({ ok: false, error: { code: 'conflict', message } }, 409)
  }
  return json({ ok: false, error: { code: 'chart-error', message } }, 400)
}

function queryParam(request: Request, name: string): string {
  const url = new URL(request.url, 'http://localhost')
  return url.searchParams.get(name)?.trim() ?? ''
}

function sseResponse(
  requestSignal: AbortSignal,
  pluginSignal: AbortSignal,
  initialEvent: ChartSseEvent,
  subscribe: (send: (event: ChartSseEvent) => void) => () => void,
): Response {
  const combined = AbortSignal.any([requestSignal, pluginSignal])
  let cleanup: (() => void) | undefined
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      let heartbeat: ReturnType<typeof setInterval> | undefined
      const close = (): void => {
        if (closed) return
        closed = true
        if (heartbeat !== undefined) clearInterval(heartbeat)
        cleanup?.()
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      }
      const send = (event: ChartSseEvent): void => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        } catch {
          close()
        }
      }
      if (combined.aborted) {
        close()
        return
      }
      combined.addEventListener('abort', close, { once: true })
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'))
        } catch {
          close()
        }
      }, SSE_HEARTBEAT_MS)
      heartbeat.unref()
      send(initialEvent)
      cleanup = subscribe(send)
    },
    cancel() {
      cleanup?.()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
}

export function registerRoutes(connection: HostConnectionLike, deps: RouteDeps): () => void {
  const disposers: (() => unknown)[] = []

  const requireWorkspace = async (sessionId: string): Promise<string> => {
    if (sessionId === '') {
      throw new WorkspaceError('missing-session', 'sessionId is required.', 400)
    }
    const root = await deps.resolveWorkspaceRoot(sessionId)
    if (root === undefined || root.trim() === '') {
      throw new WorkspaceError('no-workspace', 'No workspace directory is bound to this session.', 404)
    }
    return root
  }

  const mount = (
    routePath: string,
    methods: readonly ('GET' | 'POST')[],
    handler: (request: Request) => Promise<Response>,
  ): void => {
    disposers.push(
      connection.fetch.register({
        path: routePath,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            return await handler(request)
          } catch (error) {
            return errorResponse(error)
          }
        },
      }),
    )
  }

  mount(ROUTES.projects, ['GET'], async (request) => {
    const workspaceRoot = await requireWorkspace(queryParam(request, 'sessionId'))
    const data = await deps.workspace.listProjects(workspaceRoot)
    return json({ ok: true, data })
  })

  mount(ROUTES.runtime, ['GET'], async () => {
    return json({ ok: true, data: deps.runtime.status() })
  })

  mount(ROUTES.warmup, ['POST'], async (request) => {
    let body: { restart?: boolean; wait?: boolean } = {}
    try {
      const text = await request.text()
      if (text.trim() !== '') {
        body = JSON.parse(text) as { restart?: boolean; wait?: boolean }
      }
    } catch {
      throw new WorkspaceError('invalid-json', 'Request body must be valid JSON.', 400)
    }
    let status: RuntimeStatusData
    if (body.restart === true) {
      if (body.wait === true) {
        status = await deps.runtime.restart()
      } else {
        void deps.runtime.restart().catch(() => undefined)
        status = deps.runtime.status()
      }
    } else if (body.wait === true) {
      await deps.runtime.warmup()
      status = deps.runtime.status()
    } else {
      void deps.runtime.warmup().catch(() => undefined)
      status = deps.runtime.status()
    }
    return json({ ok: true, data: status })
  })

  mount(ROUTES.project, ['POST'], async (request) => {
    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected a JSON object.')
      }
      body = parsed as Record<string, unknown>
    } catch {
      throw new WorkspaceError('invalid-json', 'Request body must be valid JSON.', 400)
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const rawProjectPath = typeof body.projectPath === 'string' ? body.projectPath.trim() : ''
    const workspaceRoot = await requireWorkspace(sessionId)
    const { absReal, relPosix } = await deps.workspace.resolveProjectPath(workspaceRoot, rawProjectPath)

    let snapshot: Snapshot
    switch (body.action) {
      case 'load':
        snapshot = await readDataset(absReal)
        break
      case 'read': {
        if (typeof body.dataset !== 'string' || body.dataset.trim() === '') {
          throw new WorkspaceError('invalid-body', 'Dataset name is required.', 400)
        }
        snapshot = await readDataset(absReal, body.dataset)
        break
      }
      case 'select': {
        if (typeof body.dataset !== 'string' || body.dataset.trim() === '') {
          throw new WorkspaceError('invalid-body', 'Dataset name is required.', 400)
        }
        deps.workspace.recordSelfWrite(absReal)
        snapshot = await selectDataset(absReal, body.dataset)
        deps.workspace.recordSelfWrite(absReal)
        break
      }
      case 'save': {
        if (typeof body.dataset !== 'string' || body.dataset.trim() === '') {
          throw new WorkspaceError('invalid-body', 'Dataset name is required.', 400)
        }
        if (typeof body.expectedUpdatedAt !== 'string') {
          throw new WorkspaceError('invalid-body', 'The chart version is required. Reload the project before saving.', 400)
        }
        if (body.rows !== undefined && (!Array.isArray(body.rows) || body.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))) {
          throw new WorkspaceError('invalid-body', 'Rows must be an array of objects.', 400)
        }
        if (body.style !== undefined && (!body.style || typeof body.style !== 'object' || Array.isArray(body.style))) {
          throw new WorkspaceError('invalid-body', 'Style must be an object.', 400)
        }
        if (body.expectedDataSha256 !== undefined && typeof body.expectedDataSha256 !== 'string') {
          throw new WorkspaceError('invalid-body', 'Invalid dataset revision.', 400)
        }
        const dataset = body.dataset
        const update = {
          expectedUpdatedAt: body.expectedUpdatedAt,
          expectedDataSha256: body.expectedDataSha256,
          rows: body.rows as Row[] | undefined,
          style: body.style as Record<string, unknown> | undefined,
        }
        deps.workspace.recordSelfWrite(absReal)
        snapshot = await deps.runtime.runWithRuntime(
          options => updateChart(absReal, dataset, update, options),
          { useCache: true },
        )
        deps.workspace.recordSelfWrite(absReal)
        break
      }
      case 'render': {
        if (typeof body.dataset !== 'string' || body.dataset.trim() === '') {
          throw new WorkspaceError('invalid-body', 'Dataset name is required.', 400)
        }
        const dataset = body.dataset
        deps.workspace.recordSelfWrite(absReal)
        snapshot = await deps.runtime.runWithRuntime(
          options => renderChart(absReal, dataset, options),
          { useCache: false },
        )
        deps.workspace.recordSelfWrite(absReal)
        break
      }
      default:
        throw new WorkspaceError('invalid-action', 'Unknown chart operation.', 400)
    }

    return json({
      ok: true,
      data: {
        ...snapshot,
        relativePath: relPosix,
        runtime: deps.runtime.status(),
      },
    })
  })

  mount(ROUTES.events, ['GET'], async (request) => {
    const workspaceRoot = await requireWorkspace(queryParam(request, 'sessionId'))
    const listeners = new Set<(event: ChartSseEvent) => void>()

    const workspaceSub = await deps.workspace.subscribe(workspaceRoot, (event) => {
      for (const listener of listeners) listener(event)
    })
    const runtimeUnsub = deps.runtime.subscribe((runtime) => {
      const event: ChartSseEvent = { type: 'runtime-status', runtime }
      for (const listener of listeners) listener(event)
    })

    // Ensure resident Python runtime is warming/ready when a panel connects.
    if (deps.runtime.status().state === 'idle') {
      void deps.runtime.warmup().catch(() => undefined)
    }

    return sseResponse(
      request.signal,
      deps.signal,
      { type: 'hello', workspaceRoot: workspaceSub.workspaceRoot, runtime: deps.runtime.status() },
      (send) => {
        listeners.add(send)
        return () => {
          listeners.delete(send)
          workspaceSub.unsubscribe()
          runtimeUnsub()
        }
      },
    )
  })

  return () => {
    for (const dispose of disposers) {
      void Promise.resolve(dispose()).catch(() => undefined)
    }
  }
}
