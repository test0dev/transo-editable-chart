import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { RenderCacheStats } from '../shared/protocol.ts'

const CACHE_SCHEMA_VERSION = 'svg-cache-v1'
const DEFAULT_MAX_ENTRIES = 120
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024

export interface RenderCacheLike {
  computeKey(input: {
    scriptPath: string
    dataText: string
    style: Record<string, unknown>
  }): Promise<string>
  get(key: string): Promise<string | undefined>
  set(key: string, svg: string): Promise<void>
  stats(): RenderCacheStats
}

export interface ChartRenderCacheOptions {
  /** Base cache directory. Omit to use memory-only caching or pass a directory for disk persistence. */
  cacheDir?: string
  /** Whether to persist rendered SVGs on disk in addition to in-memory LRU. Defaults to true when cacheDir is available. */
  persistToDisk?: boolean
  maxEntries?: number
  maxBytes?: number
}

function defaultCacheBaseDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'), 'Transo', 'editable-charts')
  }
  if (process.platform === 'darwin') {
    return path.join(homedir(), 'Library', 'Caches', 'Transo', 'editable-charts')
  }
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache'), 'transo', 'editable-charts')
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

async function fingerprintScriptDirectory(scriptPath: string): Promise<string> {
  const hash = createHash('sha256')
  const mainSource = await readFile(scriptPath)
  hash.update('main:')
  hash.update(mainSource)
  hash.update('\0')

  // Include sibling .py helper modules so edits to helper files invalidate cached SVGs.
  const dir = path.dirname(scriptPath)
  const mainBase = path.basename(scriptPath)
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const siblings = entries
      .filter(entry => entry.isFile() && entry.name.endsWith('.py') && entry.name !== mainBase)
      .map(entry => entry.name)
      .sort()
    for (const name of siblings) {
      try {
        const bytes = await readFile(path.join(dir, name))
        hash.update(`helper:${name}:`)
        hash.update(bytes)
        hash.update('\0')
      } catch {
        /* ignore unreadable sibling */
      }
    }
  } catch {
    /* ignore directory scan error */
  }
  return hash.digest('hex')
}

/**
 * Two-tier content-addressed SVG render cache (in-memory LRU + optional disk persistence).
 * Keyed by script + sibling Python helpers + exact dataset bytes + canonical style JSON.
 */
export class ChartRenderCache implements RenderCacheLike {
  private readonly memory = new Map<string, { svg: string; bytes: number }>()
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly diskDir?: string
  private totalBytes = 0
  private memoryHits = 0
  private diskHits = 0
  private misses = 0

  constructor(options: ChartRenderCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    const persist = options.persistToDisk ?? true
    if (persist) {
      const base = options.cacheDir ?? process.env.CHART_CACHE_DIR ?? defaultCacheBaseDir()
      this.diskDir = path.join(path.resolve(base), CACHE_SCHEMA_VERSION)
    }
  }

  async computeKey(input: {
    scriptPath: string
    dataText: string
    style: Record<string, unknown>
  }): Promise<string> {
    const scriptFingerprint = await fingerprintScriptDirectory(input.scriptPath)
    const hash = createHash('sha256')
    hash.update(CACHE_SCHEMA_VERSION)
    hash.update('\0')
    hash.update(scriptFingerprint)
    hash.update('\0')
    hash.update(input.dataText, 'utf8')
    hash.update('\0')
    hash.update(canonicalJson(input.style), 'utf8')
    return hash.digest('hex')
  }

  async get(key: string): Promise<string | undefined> {
    const inMemory = this.memory.get(key)
    if (inMemory !== undefined) {
      // Refresh LRU position
      this.memory.delete(key)
      this.memory.set(key, inMemory)
      this.memoryHits += 1
      return inMemory.svg
    }

    if (this.diskDir !== undefined) {
      const filePath = path.join(this.diskDir, `${key}.svg`)
      try {
        const svg = await readFile(filePath, 'utf8')
        if (svg.includes('<svg')) {
          this.putMemory(key, svg)
          this.diskHits += 1
          return svg
        }
      } catch {
        /* cache miss or unreadable disk file */
      }
    }

    this.misses += 1
    return undefined
  }

  async set(key: string, svg: string): Promise<void> {
    if (!svg.includes('<svg')) return
    this.putMemory(key, svg)

    if (this.diskDir !== undefined) {
      try {
        await mkdir(this.diskDir, { recursive: true })
        const destination = path.join(this.diskDir, `${key}.svg`)
        const temp = `${destination}.${randomUUID()}.tmp`
        try {
          await writeFile(temp, svg, 'utf8')
          await rename(temp, destination)
        } finally {
          await rm(temp, { force: true }).catch(() => undefined)
        }
      } catch {
        /* disk cache is best-effort; never fail a render */
      }
    }
  }

  clear(): void {
    this.memory.clear()
    this.totalBytes = 0
  }

  stats(): RenderCacheStats {
    return {
      entries: this.memory.size,
      maxEntries: this.maxEntries,
      memoryHits: this.memoryHits,
      diskHits: this.diskHits,
      misses: this.misses,
    }
  }

  private putMemory(key: string, svg: string): void {
    const bytes = Buffer.byteLength(svg, 'utf8')
    if (bytes > this.maxBytes) return

    const existing = this.memory.get(key)
    if (existing !== undefined) {
      this.totalBytes -= existing.bytes
      this.memory.delete(key)
    }

    while (this.memory.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
      const oldestKey = this.memory.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.memory.get(oldestKey)
      if (oldest !== undefined) this.totalBytes -= oldest.bytes
      this.memory.delete(oldestKey)
    }

    this.memory.set(key, { svg, bytes })
    this.totalBytes += bytes
  }
}
