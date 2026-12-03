import type { ChartStyle, StyleChange, StyleValue } from './types'

export interface SettingField {
  key: string
  path: string[]
  label: string
  group: string
  kind: 'number' | 'text' | 'select' | 'checkbox' | 'color'
  fallback: StyleValue
  min?: number
  max?: number
  step?: number | 'any'
  options?: [string, string][]
}

interface Definition extends Omit<SettingField, 'key' | 'path' | 'fallback'> {}
const definitions: Record<string, Definition> = {
  'figure.width': { label: '宽度（英寸）', group: '画布与导出', kind: 'number', min: 1, max: 40, step: 0.1 },
  'figure.height': { label: '高度（英寸）', group: '画布与导出', kind: 'number', min: 1, max: 40, step: 0.1 },
  'export.dpi': { label: '图片分辨率', group: '画布与导出', kind: 'number', min: 1, max: 2400, step: 1 },
  'figure.fontFamily': { label: '字体', group: '文字', kind: 'select', options: [['DejaVu Sans', 'DejaVu Sans'], ['DejaVu Serif', 'DejaVu Serif'], ['DejaVu Sans Mono', 'DejaVu Sans Mono']] },
  'figure.fontSize': { label: '字号（pt）', group: '文字', kind: 'number', min: 4, max: 72, step: 1 },
  'line.width': { label: '线宽（pt）', group: '线条与点', kind: 'number', min: 0.1, max: 20, step: 0.1 },
  'line.style': { label: '线型', group: '线条与点', kind: 'select', options: [['-', '实线'], ['--', '虚线'], [':', '点线'], ['-.', '点划线']] },
  'line.marker': { label: '点形', group: '线条与点', kind: 'select', options: [['none', '无'], ['o', '圆形'], ['s', '方形'], ['^', '三角形'], ['x', '叉号'], ['.', '圆点']] },
  'grid.visible': { label: '显示网格', group: '网格与图例', kind: 'checkbox' },
  'legend.visible': { label: '显示图例', group: '网格与图例', kind: 'checkbox' },
  'bar.width': { label: '柱宽', group: '图型参数', kind: 'number', min: 0.05, max: 1, step: 0.01 },
  bins: { label: '分箱数（留空为自动）', group: '图型参数', kind: 'number', min: 1, max: 1000, step: 1 },
  'heatmap.min': { label: '色域下限（留空为自动）', group: '图型参数', kind: 'number', step: 'any' },
  'heatmap.max': { label: '色域上限（留空为自动）', group: '图型参数', kind: 'number', step: 'any' },
  'view.elev': { label: '俯仰角（°）', group: '三维视角', kind: 'number', min: -180, max: 180, step: 1 },
  'view.azim': { label: '方位角（°）', group: '三维视角', kind: 'number', min: -360, max: 360, step: 1 },
}
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
export interface SettingsMetadata {
  settings?: Record<string, unknown>
  targets?: Record<string, { editor?: string; label?: string; path?: string[]; fallback?: unknown; axis?: string }>
  seriesColors?: { key: string; label: string; color: string }[]
}

function scalar(value: unknown): value is StyleValue {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
}

export function savedSetting(style: ChartStyle, path: string[]): StyleValue {
  let value: unknown = style
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return null
    value = (value as Record<string, unknown>)[key]
  }
  return scalar(value) ? value : null
}

/** Renderer capabilities limit the drawer to settings that affect this chart. */
export function settingFields(defaults: Record<string, unknown> = {}, metadata: SettingsMetadata = {}): SettingField[] {
  const fields: SettingField[] = []
  const supported: Record<string, unknown> = { ...(metadata.settings ?? defaults), 'export.dpi': 150 }
  for (const [key, definition] of Object.entries(definitions)) {
    if (Object.hasOwn(supported, key) && scalar(supported[key]) && (definition.kind !== 'number' || supported[key] === null || typeof supported[key] === 'number' || key === 'bins' && supported[key] === 'auto')) {
      fields.push({ key, path: key.split('.'), ...definition, fallback: supported[key] })
    }
  }
  const seen = new Set(fields.map(field => field.key))
  // Artist order and actual colors take precedence over individual SVG editing handles.
  for (const series of Array.isArray(metadata.seriesColors) ? metadata.seriesColors : []) {
    if (!series || typeof series.key !== 'string' || !series.key || forbidden.has(series.key) || typeof series.color !== 'string') continue
    const path = ['colors', series.key], key = JSON.stringify(path)
    if (seen.has(key)) continue
    fields.push({ key, path, label: typeof series.label === 'string' ? series.label : series.key, group: '系列配色', kind: 'color', fallback: series.color })
    seen.add(key)
  }
  for (const target of Object.values(metadata.targets ?? {})) {
    if (!target || typeof target !== 'object') continue
    if (target.editor === 'scale' && ['x', 'y', 'z'].includes(target.axis ?? '')) {
      for (const part of ['min', 'max', 'step']) {
        const key = `axes.${target.axis}.${part}`
        if (seen.has(key)) continue
        fields.push({ key, path: key.split('.'), label: `${target.axis!.toUpperCase()} 轴${{ min: '下限', max: '上限', step: '刻度间隔' }[part]}（自动可留空）`, group: '坐标轴', kind: 'number', fallback: null, step: 'any', ...(part === 'step' ? { min: Number.MIN_VALUE } : {}) })
        seen.add(key)
      }
    }
    const path = target.path
    if (target.editor === 'palette' && Array.isArray(path) && path.length === 1 && ['palette', 'colormap'].includes(path[0]) && !seen.has('colormap')) {
      fields.push({ key: 'colormap', path, label: '色板', group: '图型参数', kind: 'select', fallback: typeof target.fallback === 'string' ? target.fallback : 'viridis', options: ['viridis', 'magma', 'cividis', 'Blues', 'RdBu_r', 'RdYlBu_r', 'YlGn', 'plasma', 'inferno'].map(value => [value, value]) })
      seen.add('colormap')
    }
    if (target.editor !== 'seriesColor' || !Array.isArray(path) || path.length !== 2 || path[0] !== 'colors' || path.some(key => typeof key !== 'string' || !key || forbidden.has(key))) continue
    const key = JSON.stringify(path)
    if (seen.has(key)) continue
    fields.push({ key, path, label: typeof target.label === 'string' ? target.label : path[1], group: '系列配色', kind: 'color', fallback: typeof target.fallback === 'string' ? target.fallback : '#217f78' })
    seen.add(key)
  }
  return fields
}

export function displaySetting(field: SettingField, style: ChartStyle): string | boolean {
  const value = savedSetting(style, field.path) ?? field.fallback
  if (field.kind === 'checkbox') return value === true
  if (field.kind === 'color' && typeof document !== 'undefined') {
    const paint = document.createElement('canvas').getContext('2d')
    if (paint) {
      paint.fillStyle = String(field.fallback ?? '#217f78')
      paint.fillStyle = String(value ?? field.fallback)
      return paint.fillStyle
    }
  }
  if (field.key === 'bins' && value === 'auto') return ''
  return value === null ? '' : String(value)
}

export function parseSetting(field: SettingField, value: string | boolean): StyleValue {
  if (field.kind === 'checkbox') return value === true
  const text = String(value).trim()
  if (field.kind !== 'number') {
    if (field.kind === 'color' && !/^#[0-9a-f]{6}$/i.test(text)) throw Error(`${field.label}请输入六位十六进制颜色。`)
    if (field.kind === 'text' && !text) throw Error(`${field.label}不能为空。`)
    if (field.kind === 'select' && field.options && !field.options.some(([key]) => key === text) && text !== field.fallback) throw Error(`${field.label}的值不受支持。`)
    return text
  }
  if (!text) {
    if (field.key === 'bins') return 'auto'
    if (field.fallback === null) return null
    throw Error(`请输入${field.label}。`)
  }
  const number = Number(text)
  if (!Number.isFinite(number) || field.min !== undefined && number < field.min || field.max !== undefined && number > field.max || field.step === 1 && !Number.isInteger(number)) {
    throw Error(`${field.label}超出允许范围。`)
  }
  return number
}

export function settingChanges(fields: SettingField[], baseline: ChartStyle, draft: Record<string, string | boolean>): StyleChange[] {
  const changes: StyleChange[] = []
  for (const field of fields) {
    if (draft[field.key] === undefined || draft[field.key] === displaySetting(field, baseline)) continue
    const value = parseSetting(field, draft[field.key])
    const previous = savedSetting(baseline, field.path)
    if (previous !== value) changes.push({ path: field.path, previous, value })
  }
  return changes
}
