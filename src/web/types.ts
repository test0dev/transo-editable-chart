import definitions from './chart-types.json'
const chartTypes = { ...definitions, custom: {name:'自定义图表',icon:definitions.line.icon,hint:'双击带编辑标记的文字或数据点。'} }
export { chartTypes }

export interface ChartMeta {
  id: string
  name: string
  type: keyof typeof chartTypes
  path: string
  source?: string
}

export interface ChartStyle extends Record<string, unknown> {
  mapping: Record<string, string>
  export?: { dpi?: number }
  legend?: { visible?: boolean }
}

export interface ChartData {
  svg: string
  builtin: boolean
  settingsDefaults?: Record<string, StyleValue>
  headers: string[]
  rows: string[][]
  style: ChartStyle
  revision: string
  signature: string
  palettes: string[]
  version: string | null
  error: string
}

export type StyleValue = string | number | boolean | null
export interface StyleChange {
  path: string[]
  previous: StyleValue
  value: StyleValue
}

export type ChartEdit =
  | { kind: 'cell'; row: number; column: string; previous: string; value: string; revision: string; source?: 'svg' }
  | { kind: 'style'; changes: StyleChange[] }
