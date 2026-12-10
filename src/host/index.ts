import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import { resolvePluginResources } from '../runtime.ts'
import { PLUGIN_ID } from '../shared/protocol.ts'
import { registerRoutes, type HostConnectionLike } from './routes.ts'
import { ChartRuntimeManager } from './runtime-manager.ts'
import { ChartWorkspaceManager } from './workspace.ts'

export const name = PLUGIN_ID

/** Host configuration for local project access, caching, and packaged resources. */
export interface Config {
  projectRoots?: string[]
  /** Physical package directory for renderer and Skill resources outside Electron ASAR. */
  assetRoot?: string
  /** Optional custom cache directory for Pyodide runtime and SVG render cache. */
  cacheDir?: string
  /** Pre-warm the resident Python runtime immediately when the plugin host mounts (default: true). */
  autoWarmup?: boolean
}

interface SessionsLike {
  get?(sessionId: string): { header?: { cwd?: string } } | undefined
}

interface SessionPersistenceLike {
  stat?(sessionId: string): Promise<{ header?: { cwd?: string } } | undefined>
}

interface WorkspaceRegistryLike {
  list?(): readonly { readonly path: string; readonly sessionIds: readonly string[] }[]
}

interface SandboxPolicyLike {
  readonly workspaceRoot?: string
}

interface SkillsLike {
  register(skill: {
    name: string
    description: string
    content: string
    source: string
    path: string
    resourceBase: { kind: 'directory'; path: string }
    invocation: { modelInvocable: boolean; userInvocable: boolean }
  }): () => void
}

export interface HostContextLike {
  get?(service: string): unknown
  inject(deps: string[], cb: (ctx: HostContextLike) => void | Promise<void>): void
  effect(fn: () => (() => unknown) | void, label?: string): unknown
  logger?(scope: string): { info(msg: string, ...args: unknown[]): void; warn(msg: string, ...args: unknown[]): void }
  skills?: SkillsLike
  connection?: HostConnectionLike
  workspaceRegistry?: WorkspaceRegistryLike
}

async function resolveSessionWorkspaceRoot(ctx: HostContextLike, sessionId: string): Promise<string | undefined> {
  const sessions = ctx.get?.('sessions') as SessionsLike | undefined
  const liveCwd = sessions?.get?.(sessionId)?.header?.cwd
  if (typeof liveCwd === 'string' && liveCwd.trim() !== '') {
    return liveCwd
  }

  const persistence = ctx.get?.('sessionPersistence') as SessionPersistenceLike | undefined
  if (typeof persistence?.stat === 'function') {
    const stored = await persistence.stat(sessionId).catch(() => undefined)
    const storedCwd = stored?.header?.cwd
    if (typeof storedCwd === 'string' && storedCwd.trim() !== '') {
      return storedCwd
    }
  }

  const registry = (ctx.get?.('workspaceRegistry') as WorkspaceRegistryLike | undefined) ?? ctx.workspaceRegistry
  const matched = registry?.list?.().find(item => item.sessionIds.includes(sessionId))
  if (typeof matched?.path === 'string' && matched.path.trim() !== '') {
    return matched.path
  }

  const sandboxPolicy = ctx.get?.('sandboxPolicy') as SandboxPolicyLike | undefined
  if (typeof sandboxPolicy?.workspaceRoot === 'string' && sandboxPolicy.workspaceRoot.trim() !== '') {
    return sandboxPolicy.workspaceRoot
  }

  return undefined
}

export function apply(ctx: HostContextLike, config: Config = {}): void {
  const logger = ctx.logger?.(PLUGIN_ID)
  const lifetime = new AbortController()
  const packageRootUrl =
    ['../', '../../']
      .map(prefix => new URL(prefix, import.meta.url))
      .find(candidate => existsSync(new URL('skills/generating-editable-charts/SKILL.md', candidate)))
    ?? new URL('../', import.meta.url)
  const { assetRoot } = resolvePluginResources(config, packageRootUrl)

  const workspace = new ChartWorkspaceManager({ projectRoots: config.projectRoots })
  const runtime = new ChartRuntimeManager({
    runner: path.join(assetRoot, 'skills/generating-editable-charts/scripts/run.mjs'),
    renderer: path.join(assetRoot, 'skills/generating-editable-charts/scripts/render.py'),
    cacheDir: config.cacheDir,
  })

  // Start the resident Python worker in the background on plugin mount so chart edits are instant.
  if (config.autoWarmup !== false) {
    void runtime.warmup().catch((error) => {
      logger?.warn('%s resident Python warmup deferred: %s', PLUGIN_ID, error instanceof Error ? error.message : String(error))
    })
  }

  ctx.inject(['connection'], (connCtx) => {
    const connection = (connCtx.get?.('connection') as HostConnectionLike | undefined) ?? connCtx.connection
    if (connection === undefined || typeof connection.fetch?.register !== 'function') return
    connCtx.effect(
      () =>
        registerRoutes(connection, {
          workspace,
          runtime,
          resolveWorkspaceRoot: sessionId => resolveSessionWorkspaceRoot(ctx, sessionId),
          signal: lifetime.signal,
        }),
      `${PLUGIN_ID}: fetch routes`,
    )
  })

  ctx.inject(['skills'], async (skillCtx) => {
    const skills = (skillCtx.get?.('skills') as SkillsLike | undefined) ?? skillCtx.skills
    if (skills === undefined || typeof skills.register !== 'function') return
    const skillDir = path.join(assetRoot, 'skills/generating-editable-charts')
    const skillPath = path.join(skillDir, 'SKILL.md')
    const document = await readFile(skillPath, 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(document)
    if (!match) throw new Error('Bundled chart Skill has no YAML frontmatter')
    const metadata = parse(match[1]) as { name: string; description: string }
    skillCtx.effect(
      () =>
        skills.register({
          name: metadata.name,
          description: metadata.description,
          content: match[2],
          source: 'bundled',
          path: skillPath,
          resourceBase: { kind: 'directory', path: skillDir },
          invocation: { modelInvocable: true, userInvocable: true },
        }),
      `${PLUGIN_ID}: skill`,
    )
  })

  ctx.effect(() => () => {
    lifetime.abort()
    workspace.dispose()
    void runtime.close()
  }, `${PLUGIN_ID}: dispose`)

  logger?.info('%s host mounted (resident Python enabled)', PLUGIN_ID)
}
