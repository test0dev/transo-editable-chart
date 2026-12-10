const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

export interface SessionFileAddress {
  readonly sessionId: string
  readonly path: string
}

export function isChartManifestPath(filePath: string): boolean {
  return /\.chart\.json$/iu.test(filePath.trim())
}

/**
 * Parse a DSH session file resource address (`dsh-resource://file/session/<sessionId>/<path>`).
 * Mirrors `@deepseek-ai/dsh-util-workspace-path` without introducing a runtime dependency.
 */
export function parseSessionFileAddress(address: string | undefined): SessionFileAddress | undefined {
  if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return undefined
  try {
    const queryOrHash = address.search(/[?#]/u)
    const body = address.slice(FILE_ADDRESS_PREFIX.length, queryOrHash === -1 ? undefined : queryOrHash)
    const [scope, id, ...segments] = body.split('/')
    if (scope !== 'session' || id === undefined || id === '' || segments.length === 0) return undefined
    const decodedSessionId = decodeURIComponent(id)
    const decodedPath = segments.map(decodeURIComponent).join('/')
    if (decodedPath === '') return undefined
    return { sessionId: decodedSessionId, path: decodedPath }
  } catch {
    return undefined
  }
}

export function fileAddressBasename(address: string): string | undefined {
  const parsed = parseSessionFileAddress(address)
  if (parsed === undefined) return undefined
  const normalized = parsed.path.replaceAll('\\', '/').replace(/\/+$/u, '')
  const last = normalized.slice(normalized.lastIndexOf('/') + 1)
  return last === '' ? parsed.path : last
}
