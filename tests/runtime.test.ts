import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import lockfile from 'proper-lockfile'
import { openEditorRuntime, renderSvg } from '../src/chart/render.ts'
import { resolvePluginResources } from '../src/runtime.ts'

for (const mode of ['standalone', 'archive', 'unpacked']) test(`plugin resources resolve outside the archive, mode=${mode}`, t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'chart-resources-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const archived = mode !== 'standalone'
  const packageRoot = path.join(root, archived ? `app.asar${mode === 'unpacked' ? '.unpacked' : ''}/dsh/node_modules/@deepseek-ai/charts` : 'node_modules/.pnpm/chart/node_modules/@deepseek-ai/charts')
  const assets = packageRoot.replace('app.asar/', 'app.asar.unpacked/')
  mkdirSync(packageRoot, { recursive: true })
  const url = pathToFileURL(`${packageRoot}/`)
  assert.deepEqual(resolvePluginResources({}, url), { assetRoot: assets })
  const external = path.join(root, 'external')
  symlinkSync(packageRoot, external, process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(resolvePluginResources({ assetRoot: '/custom/assets' }, pathToFileURL(`${external}/`)),
    { assetRoot: '/custom/assets' })
})

test('a running chart host reuses the launcher until its worker protocol changes on disk', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'chart-runner-reload-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runner = path.join(root, 'run.mjs')
  const output = path.join(root, 'output.svg')
  const deploy = (version: number) => writeFile(runner, `
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
let calls = 0
export async function runScript({ args }) {
  const worker = new Worker(new URL(import.meta.url), { workerData: ${version}, execArgv: [] })
  const [result] = await once(worker, 'message')
  await writeFile(args[args.indexOf('--output') + 1], result + ':' + ++calls)
}
if (!isMainThread) parentPort.postMessage(workerData === ${version} ? 'v${version}' : 'mismatch')
`)
  async function render() {
    await renderSvg('data.csv', output, {}, 'chart.py', root, { runner })
    return readFile(output, 'utf8')
  }
  await deploy(1)
  assert.equal(await render(), 'v1:1')
  assert.equal(await render(), 'v1:2')
  await deploy(2)
  assert.equal(await render(), 'v2:1')
})

test('closing before initialization releases the worker while the shared cache lock is held', { timeout: 5000 }, async () => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), 'chart-cancel-wait-'))
  const runtimeDir = path.join(cacheDir, 'pyodide-314.0.8/runtime')
  await mkdir(runtimeDir, { recursive: true })
  await writeFile(path.join(runtimeDir, 'retained.txt'), 'existing download')
  const release = await lockfile.lock(runtimeDir)
  const first = await openEditorRuntime({ cacheDir })
  const closed = first.close()
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await assert.rejects(first.ready, /closed/)
    await Promise.race([
      closed,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Closed page kept waiting for the shared cache lock')), 2000)
      }),
    ])
    assert((await stat(`${runtimeDir}.lock`)).isDirectory())
    assert.equal(await readFile(path.join(runtimeDir, 'retained.txt'), 'utf8'), 'existing download')
    assert.deepEqual(await readdir(runtimeDir), ['retained.txt'])
  } finally {
    clearTimeout(deadline)
    await release()
    await first.close()
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('cancelling a runtime download preserves cached files and releases its lock', { timeout: 5000 }, async t => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), 'chart-cancel-download-'))
  t.after(() => rmSync(cacheDir, { recursive: true, force: true }))
  const runtimeDir = path.join(cacheDir, 'pyodide-314.0.8/runtime')
  await mkdir(runtimeDir, { recursive: true })
  await writeFile(path.join(runtimeDir, 'retained.txt'), 'existing download')
  let downloading!: () => void
  const started = new Promise<void>(resolve => { downloading = resolve })
  const requests: AbortSignal[] = []
  t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const signal = init?.signal
    assert(signal)
    requests.push(signal)
    downloading()
    return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason)
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const { prepareRuntime }: { prepareRuntime(cache: string, signal?: AbortSignal): Promise<unknown> } =
    await import(pathToFileURL(path.resolve('skills/generating-editable-charts/scripts/pyodide-runtime.mjs')).href)
  const controller = new AbortController()
  const preparation = prepareRuntime(cacheDir, controller.signal)
  const rejected = assert.rejects(preparation, /page closed/)
  await started
  const activeRequests = requests.length
  controller.abort(new Error('page closed'))
  await rejected
  assert.equal(requests.length, activeRequests)
  assert(requests.length > 0)
  assert(requests.every(signal => signal.aborted))
  assert.deepEqual(await readdir(runtimeDir), ['retained.txt'])
  assert.equal(await readFile(path.join(runtimeDir, 'retained.txt'), 'utf8'), 'existing download')
  await assert.rejects(stat(`${runtimeDir}.lock`), /ENOENT/)
  const release = await lockfile.lock(runtimeDir, { retries: 0 })
  await release()
})

test('one-shot scripts import plotting libraries on demand and can use them from helpers', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'chart-cli-libraries-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = path.join(root, 'chart.py')
  const data = path.join(root, 'data.csv')
  const output = path.join(root, 'chart.svg')
  await writeFile(data, 'x,y\n1,2\n2,3\n')
  await writeFile(path.join(root, 'helpers.py'), `
import pandas as pd
from matplotlib import pyplot as plt

def draw(data, output):
    frame = pd.read_csv(data)
    figure, axes = plt.subplots()
    axes.bar(frame['x'], frame['y'])
    axes.set_title('CLI helper libraries')
    figure.savefig(output, format='svg')
`)
  await writeFile(script, `
import argparse, sys
assert 'matplotlib' not in sys.modules
assert 'pandas' not in sys.modules
from helpers import draw
parser = argparse.ArgumentParser()
parser.add_argument('--data')
parser.add_argument('--output')
parser.add_argument('--style')
args = parser.parse_args()
draw(args.data, args.output)
`)
  await renderSvg(data, output, {}, script, root)
  assert.match(await readFile(output, 'utf8'), /CLI helper libraries/)
})
