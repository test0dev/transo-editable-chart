import type { Snapshot } from '../chart/project'
import { EditConflict } from './style-autosave'
import { chartTypes, type ChartData, type ChartEdit, type ChartMeta, type StyleChange, type StyleValue } from './types'

export interface ProjectLink { name: string; path: string }

const api = new URL('api/', new URL('.', location.href))
const palettes = ['viridis', 'magma', 'cividis', 'Blues', 'RdBu_r', 'RdYlBu_r', 'YlGn', 'plasma', 'inferno']

export async function projects(): Promise<ProjectLink[]> {
  const response = await fetch(new URL('projects', api))
  if (!response.ok) throw Error('无法读取项目列表')
  return (await response.json()).projects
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

// Old manifests without a script always use the installed bundled renderer. Their
// previously saved SVGs may predate the renderer's settings metadata.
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
  if (kind === 'bar' || kind === 'barh') fields['bar.width'] = kind === 'bar' ? .58 : .8
  if (kind === 'scatter') fields['line.marker'] = 'o'
  if (kind === 'hist' || kind === 'histogram') fields.bins = 'auto'
  if (kind === 'heatmap' || kind === 'imshow') Object.assign(fields, { 'heatmap.min': null, 'heatmap.max': null })
  return fields
}

function applyStyle(style: Record<string, unknown>, change: StyleChange) {
  const { path, previous, value } = change
  if (!path.length || path.some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) throw Error('无效的样式字段')
  let node = style
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(node, key) || node[key] == null) node[key] = {}
    if (typeof node[key] !== 'object') throw Error('无效的样式字段')
    node = node[key] as Record<string, unknown>
  }
  const key = path.at(-1)!
  if ((node[key] ?? null) !== previous && node[key] !== value) throw new EditConflict('样式已更新，请重新编辑。')
  node[key] = value
}

export class ChartApi {
  private pending: Promise<unknown> = Promise.resolve()
  private runtimeId?: string
  constructor(readonly path: string) {}

  setRuntime(runtimeId: string | undefined) {
    this.runtimeId = runtimeId
  }

  private async post(action: string, fields: Record<string, unknown> = {}): Promise<Snapshot> {
    const rendering = action === 'save' || action === 'render'
    if (rendering && !this.runtimeId) throw Error('绘图环境尚未就绪，请稍候。')
    const response = await fetch(new URL('project', api), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: this.path, action, ...fields,
        ...(rendering ? { runtimeId: this.runtimeId } : {}),
      }),
    })
    const result = await response.json()
    if (response.status === 409) throw new EditConflict('图表已更新，请重新编辑。')
    if (!response.ok) throw Error(result.error || '无法读取项目')
    return result
  }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation)
    this.pending = next.catch(() => {})
    return next
  }

  async catalog() {
    const { project } = await this.post('load')
    const items: ChartMeta[] = Object.entries(project.chart).map(([id, item]) => {
      const kind = String(item.style.type ?? (id === 'kinetics' ? 'line' : id === 'waterfall' ? 'bar' : id))
      const type = Object.hasOwn(chartTypes, kind) ? kind as keyof typeof chartTypes : 'custom'
      const name = typeof item.style.name === 'string' ? item.style.name : id
      const source = typeof item.style.source === 'string' ? item.style.source : undefined
      return { id, name, type, source, path: item.path }
    })
    return { items, selected: project.currentDataset }
  }

  read(id: string, select = false): Promise<ChartData> {
    return this.queue(async () => {
      const { project, dataset, svg } = await this.post(select ? 'select' : 'read', { dataset: id })
      const { style, scripts, updatedAt } = project.chart[id]
      const fields = { x: style.x, y: style.y, ...style.mapping as object }
      const mapping = Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      return {
        headers: dataset.columns,
        rows: dataset.rows.map(row => dataset.columns.map(key => display(row[key]))),
        style: { ...style, mapping },
        revision: dataset.sha256,
        signature: dataset.sha256,
        palettes: [...new Set([...palettes, String(style.colormap ?? style.palette ?? 'viridis')])],
        version: updatedAt,
        svg,
        error: '',
        builtin: !scripts,
        settingsDefaults: scripts ? undefined : legacyBuiltinSettings(style, dataset.columns),
      }
    })
  }

  redraw(id: string) {
    return this.queue(() => this.post('render', { dataset: id }))
  }

  edit(id: string, edit: ChartEdit) {
    return this.queue(async () => {
      const { project, dataset } = await this.post('read', { dataset: id })
      const item = project.chart[id]
      const fields: Record<string, unknown> = {
        dataset: id, expectedUpdatedAt: item.updatedAt, expectedDataSha256: dataset.sha256,
      }
      if (edit.kind === 'cell') {
        const row = dataset.rows[edit.row]
        if (edit.revision !== dataset.sha256 || !row || !dataset.columns.includes(edit.column) || display(row[edit.column]) !== edit.previous) {
          throw new EditConflict('数据已更新，请重新编辑。')
        }
        row[edit.column] = cellValue(row[edit.column], edit.value)
        fields.rows = dataset.rows
      } else {
        for (const change of edit.changes) applyStyle(item.style, change)
        fields.style = edit.changes.every(({ path }) => path.length === 2 && path[0] === 'export' && path[1] === 'dpi')
          ? { export: item.style.export } : item.style
      }
      const saved = await this.post('save', fields)
      return { revision: saved.dataset.sha256 }
    })
  }
}
