import { openEditorRuntime, type EditorRuntime, type RenderOptions } from '../chart/render.ts'
import type { RuntimeState, RuntimeStatusData } from '../shared/protocol.ts'
import { ChartRenderCache, type ChartRenderCacheOptions } from './render-cache.ts'

export interface ChartRuntimeManagerOptions extends RenderOptions {
  /** Cache options for the multi-layer SVG render cache. */
  renderCache?: ChartRenderCacheOptions
  /** Disable SVG render caching if set to false (defaults to true). */
  enableRenderCache?: boolean
}

type StatusListener = (status: RuntimeStatusData) => void

/**
 * Host-level resident Python runtime manager.
 *
 * Unlike the legacy per-page SSE worker model that tore down Pyodide whenever a tab closed
 * or switched projects, this manager keeps a single Pyodide/Matplotlib/pandas worker alive
 * for the lifetime of the Host plugin, warms it up in the background, auto-recovers on crash,
 * and pairs it with a content-addressed SVG render cache.
 */
export class ChartRuntimeManager {
  readonly cache: ChartRenderCache
  private readonly enableRenderCache: boolean
  private readonly listeners = new Set<StatusListener>()
  private runtime?: EditorRuntime
  private warming?: Promise<EditorRuntime>
  private state: RuntimeState = 'idle'
  private errorMessage?: string
  private startedAt?: number
  private readyAt?: number
  private rendersCompleted = 0
  private closed = false

  constructor(private readonly options: ChartRuntimeManagerOptions = {}) {
    this.enableRenderCache = options.enableRenderCache ?? true
    this.cache = new ChartRenderCache({
      cacheDir: options.cacheDir,
      ...options.renderCache,
    })
  }

  status(): RuntimeStatusData {
    return {
      state: this.state,
      resident: true,
      ...(this.errorMessage === undefined ? {} : { error: this.errorMessage }),
      ...(this.startedAt === undefined ? {} : { startedAt: this.startedAt }),
      ...(this.readyAt === undefined ? {} : { readyAt: this.readyAt }),
      rendersCompleted: this.rendersCompleted,
      cache: this.cache.stats(),
    }
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const snapshot = this.status()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  /**
   * Ensure the resident Python worker is initialized (or currently warming up).
   * Safe to call repeatedly; concurrent callers share the same warmup promise.
   */
  warmup(): Promise<EditorRuntime> {
    if (this.closed) {
      return Promise.reject(new Error('Chart runtime manager is closed.'))
    }
    if (this.runtime !== undefined && this.state === 'ready') {
      return Promise.resolve(this.runtime)
    }
    if (this.warming !== undefined) {
      return this.warming
    }

    this.state = 'warming'
    this.errorMessage = undefined
    this.startedAt = Date.now()
    this.readyAt = undefined
    this.emit()

    let boot!: Promise<EditorRuntime>
    boot = (async () => {
      let instance: EditorRuntime | undefined
      try {
        instance = await openEditorRuntime(this.options, (failure) => {
          // Unexpected runtime crash after boot (or during execution)
          if (this.runtime === instance) {
            this.runtime = undefined
          }
          if (!this.closed && this.state !== 'error') {
            this.state = 'error'
            this.errorMessage = failure instanceof Error ? failure.message : String(failure)
            this.emit()
          }
        })
        if (this.closed) {
          await instance.close()
          throw new Error('Chart runtime manager is closed.')
        }
        this.runtime = instance
        await instance.ready
        if (this.closed) {
          await instance.close()
          throw new Error('Chart runtime manager is closed.')
        }
        this.state = 'ready'
        this.readyAt = Date.now()
        this.errorMessage = undefined
        this.emit()
        return instance
      } catch (error) {
        if (instance !== undefined) {
          void Promise.resolve(instance.close()).catch(() => undefined)
        }
        if (this.runtime === instance) {
          this.runtime = undefined
        }
        if (!this.closed) {
          this.state = 'error'
          this.errorMessage = error instanceof Error ? error.message : String(error)
          this.emit()
        }
        throw error
      } finally {
        if (this.warming === boot) {
          this.warming = undefined
        }
      }
    })()

    this.warming = boot
    // Prevent unhandled rejections when warmup is triggered in the background.
    boot.catch(() => undefined)
    return boot
  }

  /** Force-restart the resident Python worker (for explicit Retry actions). */
  async restart(): Promise<RuntimeStatusData> {
    const previous = this.runtime
    this.runtime = undefined
    this.warming = undefined
    if (previous !== undefined) {
      await Promise.resolve(previous.close()).catch(() => undefined)
    }
    await this.warmup()
    return this.status()
  }

  /**
   * Execute a chart render/save operation using the resident Python worker and SVG cache.
   * When `useCache` is true (default for `save`), cache hits return immediately without
   * waiting for or executing Python. Explicit `render` sets `useCache: false` to force redraw.
   */
  async runWithRuntime<T>(
    operation: (renderOptions: RenderOptions) => Promise<T>,
    opts: { useCache?: boolean } = {},
  ): Promise<T> {
    if (this.closed) {
      throw new Error('Chart runtime manager is closed.')
    }
    const useCache = (opts.useCache ?? true) && this.enableRenderCache

    // Provide a lazy proxy EditorRuntime so cache hits NEVER even have to block on Python warmup!
    const lazyResidentRuntime: EditorRuntime = {
      get ready() {
        return manager.warmup().then(() => undefined)
      },
      runScript: async (scriptOptions) => {
        const active = await this.warmup()
        await active.runScript(scriptOptions)
        this.rendersCompleted += 1
      },
      close: () => undefined,
    }
    const manager = this

    try {
      return await operation({
        ...this.options,
        runtime: lazyResidentRuntime,
        cache: this.enableRenderCache ? this.cache : undefined,
        bypassCache: !useCache,
      })
    } finally {
      // Broadcast updated cache hit/miss and render counts
      this.emit()
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const active = this.runtime
    this.runtime = undefined
    this.warming = undefined
    if (active !== undefined) {
      await Promise.resolve(active.close()).catch(() => undefined)
    }
    this.listeners.clear()
  }
}
