import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { openEditorRuntime, type EditorRuntime, type RenderOptions } from '../chart/render.js'

interface EditorConnection {
  project: string
  response: ServerResponse
  runtime?: EditorRuntime
  edits: number
}

/** Each editor's existing file-change stream also owns its Python worker. */
export class EditorConnections {
  private readonly pages = new Map<string, EditorConnection>()
  private closed = false

  constructor(private readonly options: RenderOptions) {}

  open(project: string, runtimeId: string | null, res: ServerResponse) {
    if (this.closed) throw new Error('Chart editor is shutting down.')
    if (res.destroyed) return
    const id = runtimeId ?? randomUUID()
    const previous = this.pages.get(id)
    if (previous && previous.project !== project) throw new Error('This editor belongs to another project.')
    previous?.response.end()

    let timer: ReturnType<typeof setTimeout> | undefined
    const watcher = watch(dirname(project), { recursive: true }, (_, file) => {
      if (file && !/\.(?:chart\.json|svg|csv|json)$/i.test(file)) return
      clearTimeout(timer)
      timer = setTimeout(() => res.write('data: changed\n\n'), 120)
    })
    const page: EditorConnection = { project, response: res, edits: 0 }
    this.pages.set(id, page)
    // Keep the Desktop HTTP proxy's stream alive while the user is reading the chart.
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000)
    heartbeat.unref()
    res.once('close', () => {
      clearInterval(heartbeat)
      clearTimeout(timer)
      watcher.close()
      if (this.pages.get(id) === page) this.pages.delete(id)
      if (!page.edits) void page.runtime?.close()
    })
    watcher.on('error', () => res.end())
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(': connected\n\n')
    if (runtimeId) void this.prepare(page)
  }

  private async prepare(page: EditorConnection) {
    const res = page.response
    const fail = (error: unknown) => {
      if (res.destroyed || res.writableEnded) return
      const message = error instanceof Error ? error.message : String(error)
      res.end(`event: runtime-error\ndata: ${JSON.stringify({ error: message })}\n\n`)
    }
    try {
      const runtime = await openEditorRuntime(this.options, fail)
      page.runtime = runtime
      if (res.destroyed || res.writableEnded) { void runtime.close(); return }
      await runtime.ready
      if (!res.destroyed && !res.writableEnded) res.write('event: runtime-ready\ndata: {}\n\n')
    } catch (error) { fail(error) }
  }

  async render<T>(project: string, id: unknown, edit: (options: RenderOptions) => Promise<T>): Promise<T> {
    if (id === undefined) return edit(this.options)
    const page = typeof id === 'string' && this.pages.get(id)
    if (!page || page.project !== project || !page.runtime || page.response.writableEnded) {
      throw new Error('The chart editor is disconnected. Reopen the project and retry.')
    }
    ++page.edits
    try {
      return await edit({ ...this.options, runtime: page.runtime })
    } finally {
      // Finish accepted saves even if the viewer closes during the staged write.
      if (--page.edits === 0 && (page.response.destroyed || page.response.writableEnded)) void page.runtime.close()
    }
  }

  close() {
    this.closed = true
    for (const { response } of this.pages.values()) response.end()
  }
}
