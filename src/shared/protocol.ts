export const PLUGIN_ID = 'transo-editable-chart'
export const PACKAGE_ID = '@transo/transo-editable-chart'
export const TAB_KIND = 'transo-editable-chart'

export const ROUTES = {
  projects: '/api/transo-editable-chart/projects',
  project: '/api/transo-editable-chart/project',
  runtime: '/api/transo-editable-chart/runtime',
  warmup: '/api/transo-editable-chart/runtime/warmup',
  events: '/api/transo-editable-chart/events',
} as const

export interface ChartProjectEntry {
  /** Workspace-relative POSIX path to the `*.chart.json` manifest. */
  readonly path: string
  /** Display name derived from manifest filename without `.chart.json`. */
  readonly name: string
  /** Workspace-relative POSIX parent directory (empty string if at root). */
  readonly directory: string
  readonly mtimeMs: number
  readonly datasetCount: number
  readonly currentDataset: string
}

export interface ProjectListData {
  readonly workspaceRoot: string
  readonly projects: readonly ChartProjectEntry[]
  readonly truncated: boolean
}

export type RuntimeState = 'idle' | 'warming' | 'ready' | 'error'

export interface RenderCacheStats {
  readonly entries: number
  readonly maxEntries: number
  readonly memoryHits: number
  readonly diskHits: number
  readonly misses: number
}

export interface RuntimeStatusData {
  readonly state: RuntimeState
  readonly resident: boolean
  readonly error?: string
  readonly startedAt?: number
  readonly readyAt?: number
  readonly rendersCompleted: number
  readonly cache: RenderCacheStats
}

export interface ApiError {
  readonly code: string
  readonly message: string
}

export type ApiEnvelope<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiError }

export type ChartSseEvent =
  | { readonly type: 'hello'; readonly workspaceRoot: string; readonly runtime: RuntimeStatusData }
  | { readonly type: 'runtime-status'; readonly runtime: RuntimeStatusData }
  | { readonly type: 'project-changed'; readonly path: string }
  | { readonly type: 'tree-changed' }
