/** Run project Python scripts with the package's pinned WebAssembly runtime. */
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { prepareRuntime, withCacheLock } from './pyodide-runtime.mjs'

const timeout = 120_000

function createRuntime({ cacheDir, onFailure, editor }) {
  cacheDir = path.resolve(cacheDir ?? process.env.CHART_CACHE_DIR ?? defaultCacheDir())
  const worker = new Worker(new URL(import.meta.url), { workerData: { chartWorker: { cacheDir, editor } }, execArgv: [], stdout: true, stderr: true })
  const initialized = Promise.withResolvers()
  const exited = Promise.withResolvers()
  initialized.promise.catch(() => {})
  let pending
  let queue = Promise.resolve()
  let closed
  let termination
  let terminateDeadline
  let diagnostics = ''
  let deadline = setTimeout(() => fail(new Error('Pyodide initialization timed out after 120 seconds.')), timeout)
  const capture = chunk => { diagnostics = (diagnostics + chunk).slice(-64 * 1024) }
  worker.stdout.on('data', capture)
  worker.stderr.on('data', capture)

  function stop(error, force = false) {
    if (closed) return termination
    closed = error
    clearTimeout(deadline)
    initialized.reject(error)
    pending?.reject(error)
    pending = undefined
    worker.ref()
    termination = exited.promise
    if (force) void worker.terminate()
    else {
      // Let package downloads release their filesystem locks before this worker exits.
      worker.postMessage({ type: 'close' })
      terminateDeadline = setTimeout(() => { void worker.terminate() }, timeout)
    }
    return termination
  }

  function fail(error) {
    if (closed) return
    void stop(error, true)
    onFailure?.(error)
  }

  worker.on('message', message => {
    if (closed) return
    clearTimeout(deadline)
    if (message.type === 'ready') {
      initialized.resolve()
    } else if (pending) {
      if (message.error) pending.reject(new Error(`Pyodide rendering failed: ${message.error}`))
      else pending.resolve()
      pending = undefined
    }
    worker.unref()
  })
  worker.once('error', fail)
  worker.once('exit', code => {
    exited.resolve(code)
    clearTimeout(terminateDeadline)
    fail(new Error(`Pyodide worker exited (code ${code}). ${diagnostics.trim()}`))
  })

  return {
    ready: initialized.promise,
    runScript(options) {
      const operation = queue.then(async () => {
        await initialized.promise
        if (closed) throw closed
        diagnostics = ''
        worker.ref()
        const result = Promise.withResolvers()
        pending = result
        deadline = setTimeout(() => fail(new Error('Pyodide rendering timed out after 120 seconds.')), timeout)
        worker.postMessage({ type: 'run', options })
        return result.promise
      })
      queue = operation.catch(() => {})
      return operation
    },
    close() {
      return stop(new Error('Pyodide editor runtime was closed.'))
    },
  }
}

/** Keep one initialized interpreter for an editor until its owner closes it. */
export function createEditorRuntime(options = {}) {
  return createRuntime({ ...options, editor: true })
}

/** Execute a CLI render in an interpreter released after this script finishes. */
export async function runScript(options) {
  const runtime = createRuntime({ ...options, editor: false })
  try {
    await runtime.runScript(options)
  } finally {
    await runtime.close()
  }
}

function defaultCacheDir() {
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'), 'Transo', 'editable-charts')
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Caches', 'Transo', 'editable-charts')
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache'), 'transo', 'editable-charts')
}

/** Initialize shared plotting libraries before accepting the first editor change. */
async function initialize({ cacheDir, editor }, signal) {
  const { runtimeDir, packageCacheDir } = await prepareRuntime(cacheDir, signal)
  signal.throwIfAborted()
  // The downloaded loader resolves Node dependencies from this installed runner.
  globalThis.require = createRequire(import.meta.url)
  const { loadPyodide } = await import(pathToFileURL(path.join(runtimeDir, 'pyodide.mjs')).href)
  signal.throwIfAborted()
  const pyodide = await loadPyodide({ indexURL: `${runtimeDir}${path.sep}`, packageCacheDir, env: { MPLBACKEND: 'Agg' } })
  await loadPackages(packageCacheDir, onLoad => pyodide.loadPackage(['matplotlib', 'pandas'], onLoad), signal)
  signal.throwIfAborted()
  if (editor) {
    await pyodide.runPythonAsync("import matplotlib\nmatplotlib.use('Agg')\nimport matplotlib.pyplot\nimport matplotlib.backends.backend_svg\nimport pandas")
    signal.throwIfAborted()
  }
  // Editor redraws restore script-owned state. A one-shot CLI skips these snapshots.
  const executePython = pyodide.runPython(`
import io, os, runpy, sys
from pathlib import Path

def _chart_executor(reusable):
    if reusable:
        import builtins, importlib, importlib.machinery
        modules = sys.modules.copy()
        builtin_values = builtins.__dict__.copy()
        rc_params = matplotlib.rcParams.copy()
        original_get_code = importlib.machinery.SourceFileLoader.get_code

        def source_code(loader, fullname):
            if loader.path.startswith(('/project/', '/chart-files-')):
                return compile(loader.get_source(fullname), loader.path, 'exec', dont_inherit=True)
            return original_get_code(loader, fullname)

    def execute(script, args):
        old_cwd, old_argv, old_path = os.getcwd(), sys.argv, sys.path[:]
        old_bytecode = sys.dont_write_bytecode
        old_stdout, old_stderr = sys.stdout, sys.stderr
        if reusable:
            old_environ = os.environ.copy()
        try:
            os.chdir('/project')
            sys.argv = [script, *args]
            sys.path.insert(0, str(Path(script).parent))
            sys.dont_write_bytecode = True
            # Isolate script stdout/stderr from Emscripten worker pipes to prevent OSError [Errno 29] on print/warnings.
            sys.stdout = io.StringIO()
            sys.stderr = io.StringIO()
            if reusable:
                importlib.machinery.SourceFileLoader.get_code = source_code
            try:
                runpy.run_path(script, run_name='__main__')
            except SystemExit as error:
                if error.code not in (None, 0):
                    raise RuntimeError(f'Script exited with status {error.code}') from error
        finally:
            sys.stdout = old_stdout
            sys.stderr = old_stderr
            os.chdir(old_cwd)
            sys.argv = old_argv
            sys.path[:] = old_path
            sys.dont_write_bytecode = old_bytecode
            if reusable:
                matplotlib.pyplot.close('all')
                matplotlib.rcParams.update(rc_params)
                importlib.machinery.SourceFileLoader.get_code = original_get_code
                os.environ.clear()
                os.environ.update(old_environ)
                for name, module in list(sys.modules.items()):
                    filename = getattr(module, '__file__', '') or ''
                    project_module = filename.startswith(('/project/', '/chart-files-'))
                    synthetic_module = not filename and getattr(module, '__spec__', None) is None
                    if name not in modules and (project_module or synthetic_module):
                        del sys.modules[name]
                sys.modules.update(modules)
                for name in list(builtins.__dict__):
                    if name not in builtin_values:
                        del builtins.__dict__[name]
                builtins.__dict__.update(builtin_values)
                sys.path_importer_cache.clear()
                importlib.invalidate_caches()
    return execute
_chart_executor(${editor ? 'True' : 'False'})
`)
  return { pyodide, packageCacheDir, executePython, analyzedScripts: new Set() }
}

/** Serialize wheel writes across workers and surface partial package-loading failures. */
async function loadPackages(packageCacheDir, load, signal) {
  await withCacheLock(packageCacheDir, async () => {
    const errors = []
    await load({ errorCallback: message => errors.push(message) })
    if (errors.length) throw new Error(`Could not prepare Pyodide packages. Check the network connection and retry the render. ${errors.slice(0, 2).join(' ')}`)
  }, signal)
}

/** Mount project files for one execution and remove the mounts before another run. */
async function execute({ script, args, root }, { pyodide, packageCacheDir, executePython, analyzedScripts }) {
  const mounts = []
  const projectRoot = await realpath(root)
  function virtualPath(host) {
    for (const mount of mounts) {
      const relative = path.relative(mount.host, host)
      if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)) {
        return path.posix.join(mount.virtual, ...relative.split(path.sep))
      }
    }
    const virtual = `/chart-files-${mounts.length}`
    const directory = path.dirname(host)
    pyodide.mountNodeFS(virtual, directory)
    mounts.push({ host: directory, virtual })
    return path.posix.join(virtual, path.basename(host))
  }
  try {
    pyodide.mountNodeFS('/project', projectRoot)
    mounts.push({ host: projectRoot, virtual: '/project' })
    const scriptPath = await realpath(path.resolve(projectRoot, script))
    const pythonScript = virtualPath(scriptPath)
    const pythonArgs = [...args]
    for (const flag of ['--data', '--output']) {
      const index = pythonArgs.indexOf(flag)
      if (index === -1 || !pythonArgs[index + 1]) throw new Error(`Required script argument ${flag} is missing.`)
      const filename = path.resolve(projectRoot, pythonArgs[index + 1])
      const directory = await realpath(path.dirname(filename))
      pythonArgs[index + 1] = virtualPath(path.join(directory, path.basename(filename)))
    }
    const source = await readFile(scriptPath, 'utf8')
    const sourceHash = createHash('sha256').update(source).digest('hex')
    if (!analyzedScripts.has(sourceHash)) {
      await loadPackages(packageCacheDir, onLoad => pyodide.loadPackagesFromImports(source, onLoad))
      if (analyzedScripts.size >= 256) analyzedScripts.clear()
      analyzedScripts.add(sourceHash)
    }
    await executePython(pythonScript, pythonArgs)
  } finally {
    for (const mount of mounts.reverse()) {
      pyodide.FS.unmount(mount.virtual)
      pyodide.FS.rmdir(mount.virtual)
    }
  }
}

if (!isMainThread && workerData?.chartWorker) {
  const lifetime = new AbortController()
  let busy = true
  let runtime
  parentPort.on('message', async message => {
    if (message.type === 'close') {
      lifetime.abort()
      if (!busy) parentPort.close()
      return
    }
    if (lifetime.signal.aborted) return
    busy = true
    try {
      await execute(message.options, runtime)
      parentPort.postMessage({ type: 'result' })
    } catch (error) { parentPort.postMessage({ type: 'result', error: error instanceof Error ? error.message : String(error) }) }
    finally {
      busy = false
      if (lifetime.signal.aborted) parentPort.close()
    }
  })
  try {
    runtime = await initialize(workerData.chartWorker, lifetime.signal)
  } catch (error) {
    if (!lifetime.signal.aborted) throw error
  }
  busy = false
  if (lifetime.signal.aborted) parentPort.close()
  else parentPort.postMessage({ type: 'ready' })
} else if (isMainThread && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [script, ...args] = process.argv.slice(2)
    if (!script) throw new Error('Usage: node run.mjs script.py --data data.csv --output chart.svg --style "{}"')
    await runScript({ script, args, root: process.cwd() })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
