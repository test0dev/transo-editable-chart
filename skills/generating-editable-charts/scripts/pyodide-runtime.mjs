/** Download and validate the pinned Pyodide runtime in the user's writable cache. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import lockfile from 'proper-lockfile'

const version = '314.0.8'
const origin = `https://cdn.jsdelivr.net/pyodide/v${version}/full/`
// SHA256 digests of the unmodified files published in pyodide@314.0.8.
const resources = [
  ['pyodide.mjs', 17758, '1bb8cc14f9405aaa7cd4e00c12edd0a8539de9cc026618d6ee5a9663f367dc70'],
  ['pyodide.asm.mjs', 1250259, '22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972'],
  ['pyodide.asm.wasm', 9597892, 'e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329'],
  ['python_stdlib.zip', 2545550, '2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28'],
  ['pyodide-lock.json', 119077, '5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010'],
]

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function valid(file, size, sha256) {
  try {
    return (await stat(file)).size === size && digest(await readFile(file)) === sha256
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function prepareFile(directory, [name, size, sha256], signal) {
  const destination = path.join(directory, name)
  if (await valid(destination, size, sha256)) return
  for (let attempt = 0; attempt < 2; attempt++) {
    const temporary = `${destination}.${randomUUID()}.tmp`
    try {
      signal?.throwIfAborted()
      const timeout = AbortSignal.timeout(25_000)
      const response = await fetch(`${origin}${name}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length !== size || digest(bytes) !== sha256) throw new Error('Downloaded file did not match its SHA256 digest')
      await writeFile(temporary, bytes)
      await rename(temporary, destination)
      return
    } catch (error) {
      signal?.throwIfAborted()
      if (attempt === 1) throw new Error(`Could not prepare Pyodide ${name}. Check the network connection and retry the render. ${error.message}`)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}

/** Serialize cache writers; a page can stop waiting without touching another writer's lock. */
export async function withCacheLock(directory, operation, signal) {
  let release
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try {
      release = await lockfile.lock(directory, { stale: 30_000 })
      break
    } catch (error) {
      if (error.code !== 'ELOCKED' || attempt >= 120) throw error
      await delay(500, undefined, { signal })
    }
  }
  try {
    signal?.throwIfAborted()
    return await operation()
  } finally {
    await release()
  }
}

/** Prepare interpreter, standard library and lockfile once per runtime version. */
export async function prepareRuntime(cacheBase, signal) {
  const packageCacheDir = path.resolve(cacheBase, `pyodide-${version}`)
  const runtimeDir = path.join(packageCacheDir, 'runtime')
  await mkdir(runtimeDir, { recursive: true })
  return withCacheLock(runtimeDir, async () => {
    const results = await Promise.allSettled(resources.map(resource => prepareFile(runtimeDir, resource, signal)))
    const failed = results.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
    return { runtimeDir, packageCacheDir }
  }, signal)
}
