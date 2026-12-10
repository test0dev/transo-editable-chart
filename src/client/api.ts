import type { Snapshot } from '../chart/project.ts'
import {
  ROUTES,
  type ApiEnvelope,
  type ApiError,
  type ChartSseEvent,
  type ProjectListData,
  type RuntimeStatusData,
} from '../shared/protocol.ts'
import { EditConflict } from '../web/style-autosave.ts'
import { chartTypes, type ChartData, type ChartEdit, type ChartMeta, type StyleChange, type StyleValue } from '../web/types.ts'

export type ApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiError }

export interface ProjectActionSnapshot extends Snapshot {
  readonly relativePath: string
  readonly runtime: RuntimeStatusData
}

const PALETTES = ['viridis', 'magma', 'cividis', 'Blues', 'RdBu_r', 'RdYlBu_r', 'YlGn', 'plasma', 'inferno']

async function parseEnvelope<T>(response: Response): Promise<ApiResult<T>> {
  const text = await response.text()
  let envelope: ApiEnvelope<T> | undefined
  try {
    envelope = JSON.parse(text) as ApiEnvelope<T>
  } catch {
    envelope = undefined
  }
  if (envelope === undefined) {
    return { ok: false, error: { code: 'io', message: `HTTP ${String(response.status)}` } }
  }
  if (envelope.ok) {
    return { ok: true, data: envelope.data }
  }
  return { ok: false, error: envelope.error }
}

export async function listWorkspaceChartProjects(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProjectListData>> {
  try {
    const url = `${ROUTES.projects}?sessionId=${encodeURIComponent(sessionId)}`
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: signal ?? null,
    })
    return await parseEnvelope<ProjectListData>(response)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { ok: false, error: { code: 'aborted', message: 'aborted' } }
    }
    return { ok: false, error: { code: 'io', message: error instanceof Error ? error.message : String(error) } }
  }
}

export async function getRuntimeStatus(signal?: AbortSignal): Promise<ApiResult<RuntimeStatusData>> {
  try {
    const response = await fetch(ROUTES.runtime, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: signal ?? null,
    })
    return await parseEnvelope<RuntimeStatusData>(response)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { ok: false, error: { code: 'aborted', message: 'aborted' } }
    }
    return { ok: false, error: { code: 'io', message: error instanceof Error ? error.message : String(error) } }
  }
}

export async function triggerRuntimeWarmup(
  options: { restart?: boolean; wait?: boolean } = {},
  signal?: AbortSignal,
): Promise<ApiResult<RuntimeStatusData>> {
  try {
    const response = await fetch(ROUTES.warmup, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(options),
      signal: signal ?? null,
    })
    return await parseEnvelope<RuntimeStatusData>(response)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { ok: false, error: { code: 'aborted', message: 'aborted' } }
    }
    return { ok: false, error: { code: 'io', message: error instanceof Error ? error.message : String(error) } }
  }
}

export async function consumeChartEvents(
  sessionId: string,
  signal: AbortSignal,
  onEvent: (event: ChartSseEvent) => void,
): Promise<void> {
  const url = `${ROUTES.events}?sessionId=${encodeURIComponent(sessionId)}`
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: { accept: 'text/event-stream' },
    signal,
  })
  if (!response.ok || response.body === null) {
    throw new Error(`events HTTP ${String(response.status)}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = frame
          .split(/\r?\n/u)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n')
        if (data !== '') {
          try {
            onEvent(JSON.parse(data) as ChartSseEvent)
          } catch {
            /* ignore malformed SSE frames */
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function display(value: unknown): string {
  if (value == null) return ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function cellValue(previous: unknown, value: string): unknown {
  if (typeof previous === 'number') {
    if (!value || !Number.isFinite(Number(value))) throw Error('请输入有效数字')
    return Number(value)
  }
  if (typeof previous === 'boolean' || (previous !== null && typeof previous === 'object')) return JSON.parse(value)
  return value
}

function legacyBuiltinSettings(style: Record<string, unknown>, columns: string[]): Record<string, StyleValue> {
  const kind = String(style.type ?? 'line')
  const fields: Record<string, StyleValue> = {
    'figure.width': 7.8, 'figure.height': 4.1, 'figure.fontFamily': 'DejaVu Sans',
    'figure.fontSize': 10, 'grid.visible': kind === 'bar',
  }
  if (['line', 'plot', 'step'].includes(kind)) {
    Object.assign(fields, { 'line.width': 1.5, 'line.style': '-', 'line.marker': kind === 'step' ? 'none' : 'o' })
  }
  const multipleSeries = Array.isArray(style.y) ? style.y.length > 1 : style.y === undefined && columns.length > 2
  if (['line', 'plot', 'step', 'hist', 'histogram', 'scatter', 'bar', 'barh', 'area'].includes(kind) || (kind === 'stem' && multipleSeries)) {
    fields['legend.visible'] = true
  }
  if (kind === 'bar' || kind === 'barh') fields['bar.width'] = kind === 'bar' ? 0.58 : 0.8
  if (kind === 'scatter') fields['line.marker'] = 'o'
  if (kind === 'hist' || kind === 'histogram') fields.bins = 'auto'
  if (kind === 'heatmap' || kind === 'imshow') Object.assign(fields, { 'heatmap.min': null, 'heatmap.max': null })
  return fields
}

function applyStyle(style: Record<string, unknown>, change: StyleChange): void {
  const { path, previous, value } = change
  if (!path.length || path.some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) {
    throw Error('无效的样式字段')
  }
  let node = style
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(node, key) || node[key] == null) node[key] = {}
    if (typeof node[key] !== 'object') throw Error('无效的样式字段')
    node = node[key] as Record<string, unknown>
  }
  const key = path.at(-1)!
  if ((node[key] ?? null) !== previous && node[key] !== value) {
    throw new EditConflict('样式已更新，请重新编辑。')
  }
  node[key] = value
}

export class PanelChartApi {
  private pending: Promise<unknown> = Promise.resolve()

  constructor(
    readonly sessionId: string,
    readonly projectPath: string,
    private readonly onRuntimeStatus?: (runtime: RuntimeStatusData) => void,
  ) {}

  private async post(action: string, fields: Record<string, unknown> = {}): Promise<ProjectActionSnapshot> {
    const response = await fetch(ROUTES.project, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sessionId: this.sessionId,
        projectPath: this.projectPath,
        action,
        ...fields,
      }),
    })
    const result = await parseEnvelope<ProjectActionSnapshot>(response)
    if (!result.ok) {
      if (response.status === 409 || result.error.code === 'conflict') {
        throw new EditConflict(result.error.message || '图表已更新，请重新编辑。')
      }
      throw new Error(result.error.message || '无法读取项目')
    }
    if (result.data.runtime !== undefined) {
      this.onRuntimeStatus?.(result.data.runtime)
    }
    return result.data
  }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation)
    this.pending = next.catch(() => undefined)
    return next
  }

  async catalog(): Promise<{ items: ChartMeta[]; selected: string; relativePath: string }> {
    const { project, relativePath } = await this.post('load')
    const items: ChartMeta[] = Object.entries(project.chart).map(([id, item]) => {
      const kind = String(item.style.type ?? (id === 'kinetics' ? 'line' : id === 'waterfall' ? 'bar' : id))
      const type = Object.hasOwn(chartTypes, kind) ? (kind as keyof typeof chartTypes) : 'custom'
      const name = typeof item.style.name === 'string' ? item.style.name : id
      const source = typeof item.style.source === 'string' ? item.style.source : undefined
      return { id, name, type, source, path: item.path }
    })
    return { items, selected: project.currentDataset, relativePath }
  }

  read(id: string, select = false): Promise<ChartData> {
    return this.queue(async () => {
      const { project, dataset, svg } = await this.post(select ? 'select' : 'read', { dataset: id })
      const { style, scripts, updatedAt } = project.chart[id]!
      const fields = { x: style.x, y: style.y, ...(style.mapping as object) }
      const mapping = Object.fromEntries(
        Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
      return {
        headers: dataset.columns,
        rows: dataset.rows.map(row => dataset.columns.map(key => display(row[key]))),
        style: { ...style, mapping },
        revision: dataset.sha256,
        signature: dataset.sha256,
        palettes: [...new Set([...PALETTES, String(style.colormap ?? style.palette ?? 'viridis')])],
        version: updatedAt,
        svg,
        error: '',
        builtin: !scripts,
        settingsDefaults: scripts ? undefined : legacyBuiltinSettings(style, dataset.columns),
      }
    })
  }

  redraw(id: string): Promise<ProjectActionSnapshot> {
    return this.queue(() => this.post('render', { dataset: id }))
  }

  edit(id: string, edit: ChartEdit): Promise<{ revision: string }> {
    return this.queue(async () => {
      const { project, dataset } = await this.post('read', { dataset: id })
      const item = project.chart[id]!
      const fields: Record<string, unknown> = {
        dataset: id,
        expectedUpdatedAt: item.updatedAt,
        expectedDataSha256: dataset.sha256,
      }
      if (edit.kind === 'cell') {
        const row = dataset.rows[edit.row]
        if (
          edit.revision !== dataset.sha256
          || !row
          || !dataset.columns.includes(edit.column)
          || display(row[edit.column]) !== edit.previous
        ) {
          throw new EditConflict('数据已更新，请重新编辑。')
        }
        row[edit.column] = cellValue(row[edit.column], edit.value)
        fields.rows = dataset.rows
      } else {
        for (const change of edit.changes) applyStyle(item.style, change)
        fields.style = edit.changes.every(({ path }) => path.length === 2 && path[0] === 'export' && path[1] === 'dpi')
          ? { export: item.style.export }
          : item.style
      }
      const saved = await this.post('save', fields)
      return { revision: saved.dataset.sha256 }
    })
  }
}
