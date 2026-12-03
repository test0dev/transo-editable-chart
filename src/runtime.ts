/** Resolve plugin-owned resources. */
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface ResourceConfig {
  assetRoot?: string
}

/**
 * Locate shell-readable resources, including after profile recomposition.
 * @param config - Optional physical resource root.
 * @param packageUrl - Root of this package, from either source or built entry.
 * @returns Physical asset directory.
 */
export function resolvePluginResources(config: ResourceConfig, packageUrl: URL): { assetRoot: string } {
  const packageRoot = realpathSync(fileURLToPath(packageUrl))
  const assetRoot = config.assetRoot ?? packageRoot.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
  return { assetRoot }
}
