import { watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ChartProjectEntry, ChartSseEvent, ProjectListData } from '../shared/protocol.ts'

const MAX_DEPTH = 8
const MAX_PROJECTS = 200
const SELF_WRITE_TTL_MS = 2_000
const WATCH_DEBOUNCE_MS = 150

const IGNORED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'lib',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
])

export class WorkspaceError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
    this.status = status
  }
}

export function isChartManifestFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.chart.json')
}

function toPosix(p: string): string {
  return sep === '/' ? p : p.split(sep).join('/')
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`
  return candidateReal.startsWith(prefix)
}

function sanitizeRelativeInput(input: string): string {
  const trimmed = input.trim().replaceAll('\\', '/')
  if (trimmed === '' || trimmed.includes('\0')) {
    throw new WorkspaceError('invalid-path', 'Project path is required.', 400)
  }
  const stripped = trimmed.replace(/^\/+/u, '')
  if (stripped === '' || stripped === '.' || stripped === '..') {
    throw new WorkspaceError('invalid-path', 'Invalid project path.', 400)
  }
  return stripped
}

interface WatchedRoot {
  watcher: FSWatcher | null
  subscribers: Set<(event: ChartSseEvent) => void>
  pendingChangedDirs: Set<string>
  pendingTree: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

/**
 * Manages safe workspace-scoped `*.chart.json` discovery, path validation,
 * self-write echo suppression, and external file-change SSE subscriptions.
 */
export class ChartWorkspaceManager {
  private readonly selfWrites = new Map<string, number>()
  private readonly watches = new Map<string, WatchedRoot>()
  private readonly allowedRoots?: readonly string[]

  constructor(options: { projectRoots?: readonly string[] } = {}) {
    this.allowedRoots = options.projectRoots
  }

  /** Record a write initiated by this plugin so FSEvents echoes are suppressed briefly. */
  recordSelfWrite(manifestAbsPath: string): void {
    const dir = dirname(manifestAbsPath)
    this.selfWrites.set(dir, Date.now() + SELF_WRITE_TTL_MS)
    this.pruneSelfWrites()
  }

  private isSelfWriteSuppressed(absOrDirPath: string): boolean {
    const now = Date.now()
    for (const [dir, expiresAt] of this.selfWrites) {
      if (now > expiresAt) {
        this.selfWrites.delete(dir)
        continue
      }
      if (isWithinRoot(dir, absOrDirPath)) return true
    }
    return false
  }

  private pruneSelfWrites(): void {
    const now = Date.now()
    for (const [dir, expiresAt] of this.selfWrites) {
      if (now > expiresAt) this.selfWrites.delete(dir)
    }
  }

  async resolveRoot(workspaceRoot: string): Promise<string> {
    if (workspaceRoot.trim() === '') {
      throw new WorkspaceError('no-workspace', 'Session has no workspace directory.', 404)
    }
    try {
      const rootReal = await realpath(workspaceRoot)
      const info = await stat(rootReal)
      if (!info.isDirectory()) {
        throw new WorkspaceError('not-directory', 'Workspace root is not a directory.', 400)
      }
      return rootReal
    } catch (error) {
      if (error instanceof WorkspaceError) throw error
      throw new WorkspaceError('workspace-unavailable', `Workspace directory is not accessible: ${workspaceRoot}`, 404)
    }
  }

  /** Resolve a workspace-relative or absolute `*.chart.json` path strictly inside the session workspace. */
  async resolveProjectPath(workspaceRoot: string, rawPath: string): Promise<{
    rootReal: string
    absReal: string
    relPosix: string
  }> {
    const rootReal = await this.resolveRoot(workspaceRoot)
    const trimmed = rawPath.trim()
    if (trimmed === '' || trimmed.includes('\0') || !isChartManifestFile(trimmed)) {
      throw new WorkspaceError('invalid-project', 'Choose a *.chart.json project.', 400)
    }
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootReal, sanitizeRelativeInput(trimmed))
    if (!isAbsolute(trimmed) && !isWithinRoot(rootReal, candidate)) {
      throw new WorkspaceError('outside-workspace', 'Project is outside the current workspace.', 403)
    }
    let absReal: string
    try {
      absReal = await realpath(candidate)
    } catch {
      throw new WorkspaceError('not-found', `Chart project not found: ${trimmed}`, 404)
    }
    if (!isWithinRoot(rootReal, absReal)) {
      throw new WorkspaceError('outside-workspace', 'Project is outside the current workspace.', 403)
    }
    if (this.allowedRoots !== undefined && this.allowedRoots.length > 0) {
      const resolvedRoots = await Promise.all(
        this.allowedRoots.map(root => realpath(root).catch(() => resolve(root))),
      )
      if (!resolvedRoots.some(root => isWithinRoot(root, absReal))) {
        throw new WorkspaceError('outside-roots', 'Project is outside the configured project roots.', 403)
      }
    }
    const info = await stat(absReal)
    if (!info.isFile()) {
      throw new WorkspaceError('not-file', `Path is not a regular file: ${trimmed}`, 400)
    }
    const relPosix = toPosix(relative(rootReal, absReal))
    return { rootReal, absReal, relPosix }
  }

  /** Scan the session workspace for all `*.chart.json` manifests, newest first. */
  async listProjects(workspaceRoot: string): Promise<ProjectListData> {
    const rootReal = await this.resolveRoot(workspaceRoot)
    const projects: ChartProjectEntry[] = []
    let truncated = false

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || truncated) return
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (truncated) return
        if (entry.name.startsWith('.') && entry.isDirectory()) continue
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue
          await walk(join(dir, entry.name), depth + 1)
          continue
        }
        if (!entry.isFile() || !isChartManifestFile(entry.name)) continue
        const full = join(dir, entry.name)
        let info
        try {
          info = await stat(full)
        } catch {
          continue
        }
        let datasetCount = 0
        let currentDataset = ''
        try {
          const parsed = JSON.parse(await readFile(full, 'utf8')) as {
            currentDataset?: unknown
            chart?: Record<string, unknown>
          }
          if (parsed.chart && typeof parsed.chart === 'object' && !Array.isArray(parsed.chart)) {
            datasetCount = Object.keys(parsed.chart).length
          }
          if (typeof parsed.currentDataset === 'string') {
            currentDataset = parsed.currentDataset
          }
        } catch {
          /* include even if manifest is currently invalid so user can see diagnostics */
        }
        const relPosix = toPosix(relative(rootReal, full))
        const dirPosix = dirname(relPosix)
        projects.push({
          path: relPosix,
          name: basename(entry.name, '.chart.json'),
          directory: dirPosix === '.' ? '' : dirPosix,
          mtimeMs: info.mtimeMs,
          datasetCount,
          currentDataset,
        })
        if (projects.length >= MAX_PROJECTS) {
          truncated = true
          return
        }
      }
    }

    await walk(rootReal, 0)
    projects.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.path.localeCompare(b.path))
    return { workspaceRoot: rootReal, projects, truncated }
  }

  /** Subscribe to workspace chart project changes with self-write suppression. */
  async subscribe(
    workspaceRoot: string,
    listener: (event: ChartSseEvent) => void,
  ): Promise<{ workspaceRoot: string; unsubscribe: () => void }> {
    const rootReal = await this.resolveRoot(workspaceRoot)
    let entry = this.watches.get(rootReal)
    if (entry === undefined) {
      entry = {
        watcher: null,
        subscribers: new Set(),
        pendingChangedDirs: new Set(),
        pendingTree: false,
        timer: undefined,
      }
      this.watches.set(rootReal, entry)
      this.startWatcher(rootReal, entry)
    }
    entry.subscribers.add(listener)

    return {
      workspaceRoot: rootReal,
      unsubscribe: () => {
        const current = this.watches.get(rootReal)
        if (current === undefined) return
        current.subscribers.delete(listener)
        if (current.subscribers.size === 0) {
          if (current.timer !== undefined) clearTimeout(current.timer)
          current.watcher?.close()
          this.watches.delete(rootReal)
        }
      },
    }
  }

  private startWatcher(rootReal: string, entry: WatchedRoot): void {
    const flush = async (): Promise<void> => {
      entry.timer = undefined
      const treeChanged = entry.pendingTree
      const changedDirs = [...entry.pendingChangedDirs]
      entry.pendingTree = false
      entry.pendingChangedDirs.clear()

      if (treeChanged) {
        for (const sub of entry.subscribers) sub({ type: 'tree-changed' })
      }

      if (changedDirs.length === 0) return

      // Map changed directories to any affected *.chart.json manifests.
      const notified = new Set<string>()
      let listed: ProjectListData | undefined
      try {
        listed = await this.listProjects(rootReal)
      } catch {
        return
      }
      for (const project of listed.projects) {
        const projectDir = project.directory === '' ? rootReal : join(rootReal, project.directory)
        const matches = changedDirs.some(changedDir =>
          isWithinRoot(projectDir, changedDir) || isWithinRoot(changedDir, projectDir),
        )
        if (matches && !notified.has(project.path)) {
          notified.add(project.path)
          for (const sub of entry.subscribers) {
            sub({ type: 'project-changed', path: project.path })
          }
        }
      }
    }

    try {
      entry.watcher = watch(rootReal, { recursive: true }, (_eventType, filename) => {
        if (typeof filename !== 'string' || filename === '') return
        const parts = filename.split(/[\\/]+/u)
        if (parts.some(part => IGNORED_DIRS.has(part) || (part.startsWith('.') && part !== '.'))) return
        if (!/\.(?:chart\.json|svg|csv|json|py)$/iu.test(filename)) return
        // Ignore atomic temp files
        if (filename.endsWith('.tmp')) return

        const absPath = resolve(rootReal, filename)
        if (this.isSelfWriteSuppressed(absPath)) return

        if (isChartManifestFile(filename)) {
          entry.pendingTree = true
        }
        entry.pendingChangedDirs.add(dirname(absPath))

        if (entry.timer !== undefined) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => { void flush() }, WATCH_DEBOUNCE_MS)
      })
      entry.watcher.on('error', () => {
        entry.watcher?.close()
        entry.watcher = null
      })
    } catch {
      entry.watcher = null
    }
  }

  dispose(): void {
    for (const entry of this.watches.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.watcher?.close()
      entry.subscribers.clear()
    }
    this.watches.clear()
    this.selfWrites.clear()
  }
}
