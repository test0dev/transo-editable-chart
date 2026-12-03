import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createChartApi } from '../src/web/api.js'

/** Exercise deliberate script execution and HTTP filesystem restrictions using real requests. */
test('chart API opens and switches without running scripts, then saves and redraws directly', async t => {
  const root = await mkdtemp(join(tmpdir(), 'chart-web-'))
  await mkdir(join(root, 'dataset'))
  await mkdir(join(root, 'scripts'))
  await mkdir(join(root, 'outputs'))
  await writeFile(join(root, 'dataset/data.csv'), 'x,y\n1,2\n')
  const script = `import argparse, json
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('--data')
p.add_argument('--output')
p.add_argument('--style')
a=p.parse_args()
marker=Path('runs.txt')
marker.write_text(marker.read_text()+'run\\n' if marker.exists() else 'run\\n')
Path(a.output).write_text('<svg xmlns="http://www.w3.org/2000/svg"><title>'+json.loads(a.style).get('title', '')+'</title></svg>')
`
  await writeFile(join(root, 'scripts/chart.py'), script)
  await writeFile(join(root, 'outputs/chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  const manifest = join(root, 'example.chart.json')
  await writeFile(manifest, JSON.stringify({ version: 1, description: 'API fixture', currentDataset: 'chart', chart: {
    chart: { path: 'dataset/data.csv', scripts: 'scripts/chart.py', outputs: 'outputs/chart.svg', style: {}, createdAt: '2026-11-25T00:00:00Z', updatedAt: '2026-11-25T00:00:00Z' },
  } }))
  const handler = createChartApi({ roots: [root] })
  const server = createServer((req, res) => { void handler(req, res).then(handled => { if (!handled) { res.statusCode = 404; res.end() } }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await rm(root, { recursive: true, force: true }) })
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  const request = (payload: object, origin = base) => fetch(`${base}/api/project`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ projectPath: manifest, ...payload }) })
  const loaded = await request({ action: 'load' })
  assert.equal(loaded.status, 200)
  const initial = await loaded.json()
  assert.equal(initial.dataset.name, 'chart')
  assert.equal((await request({ action: 'select', dataset: 'chart' })).status, 200)
  await assert.rejects(readFile(join(root, 'runs.txt')), /ENOENT/)
  assert.equal((await request({ action: 'select', dataset: 'chart' }, 'https://unrelated.example')).status, 400)
  assert.equal((await request({ action: 'load', projectPath: '/tmp/outside.chart.json' })).status, 400)
  const saved = await request({ action: 'save', dataset: 'chart', expectedUpdatedAt: initial.project.chart.chart.updatedAt, style: { title: 'Saved title' } })
  assert.equal(saved.status, 200)
  const savedProject = await saved.json()
  assert.match(savedProject.svg, /Saved title/)
  assert.equal(await readFile(join(root, 'runs.txt'), 'utf8'), 'run\n')
  const redrawn = await request({ action: 'render', dataset: 'chart' })
  assert.equal(redrawn.status, 200)
  assert.match((await redrawn.json()).svg, /Saved title/)
  assert.equal(await readFile(join(root, 'runs.txt'), 'utf8'), 'run\nrun\n')
  const stale = await request({ action: 'save', dataset: 'chart', expectedUpdatedAt: initial.project.chart.chart.updatedAt, style: { title: 'Stale' } })
  assert.equal(stale.status, 409)
  assert.equal(await readFile(join(root, 'runs.txt'), 'utf8'), 'run\nrun\n')
  await writeFile(join(root, 'scripts/chart.py'), script.replace("+'run\\n'", "+'changed\\n'"))
  assert.equal((await request({ action: 'render', dataset: 'chart' })).status, 200)
  assert.equal(await readFile(join(root, 'runs.txt'), 'utf8'), 'run\nrun\nchanged\n')

  const outside = await mkdtemp(join(tmpdir(), 'chart-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await writeFile(join(outside, 'escaped.py'), script)
  await symlink(join(outside, 'escaped.py'), join(root, 'scripts/escaped.py'))
  const invalid = savedProject.project
  invalid.chart.chart.scripts = 'scripts/escaped.py'
  await writeFile(manifest, JSON.stringify(invalid))
  const escaped = await request({ action: 'render', dataset: 'chart' })
  assert.equal(escaped.status, 400)
  assert.match((await escaped.json()).error, /Symlink escapes/)
  assert.equal(await readFile(join(root, 'runs.txt'), 'utf8'), 'run\nrun\nchanged\n')
})

test('editor streams own independent runtimes through saves, close and initialization retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'chart-editor-'))
  await mkdir(join(root, 'dataset'))
  await mkdir(join(root, 'scripts'))
  await mkdir(join(root, 'outputs'))
  await writeFile(join(root, 'dataset/data.csv'), 'x,y\n1,2\n')
  await writeFile(join(root, 'scripts/chart.py'), '# Lifecycle fixture uses the instrumented runner.\n')
  await writeFile(join(root, 'outputs/chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  const manifest = join(root, 'example.chart.json')
  await writeFile(manifest, JSON.stringify({ version: 1, description: 'Editor lifecycle fixture', currentDataset: 'chart', chart: {
    chart: { path: 'dataset/data.csv', scripts: 'scripts/chart.py', outputs: 'outputs/chart.svg', style: {}, createdAt: '2026-11-25T00:00:00Z', updatedAt: '2026-11-25T00:00:00Z' },
  } }))
  const runner = join(root, 'runner.mjs')
  await writeFile(runner, `import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const directory = fileURLToPath(new URL('.', import.meta.url))
let nextId = 0
function record(type, id) { appendFileSync(join(directory, 'events.jsonl'), JSON.stringify({ type, id }) + '\\n') }
function render(options, id) {
  record('render', id)
  const output = options.args[options.args.indexOf('--output') + 1]
  const style = JSON.parse(options.args[options.args.indexOf('--style') + 1])
  writeFileSync(output, '<svg xmlns="http://www.w3.org/2000/svg"><title>' + (style.title ?? '') + '</title></svg>')
}
export async function runScript(options) { render(options, 'one-shot') }
export function createEditorRuntime() {
  const id = ++nextId
  let closed = false
  record('open', id)
  const ready = new Promise((resolve, reject) => setTimeout(() => {
    if (existsSync(join(directory, 'fail-next'))) {
      unlinkSync(join(directory, 'fail-next'))
      reject(new Error('Simulated initialization failure'))
    } else { record('ready', id); resolve() }
  }, 20))
  return {
    ready,
    async runScript(options) {
      await ready
      if (closed) throw new Error('Runtime is closed')
      render(options, id)
    },
    close() { if (!closed) { closed = true; record('close', id) } },
  }
}
`)
  const handler = createChartApi({ roots: [root], runner })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const controllers: AbortController[] = []
  t.after(async () => {
    for (const controller of controllers) controller.abort()
    handler.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  const events = async (): Promise<{ type: string; id: number | string }[]> =>
    (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  async function waitClosed(id: number) {
    for (let attempt = 0; attempt < 100; ++attempt) {
      if ((await events()).some(event => event.type === 'close' && event.id === id)) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail(`Runtime ${id} was not released after its stream closed`)
  }
  async function page(runtimeId: string, expected: 'runtime-ready' | 'runtime-error' = 'runtime-ready') {
    const controller = new AbortController()
    controllers.push(controller)
    const url = new URL('/api/events', base)
    url.searchParams.set('project', manifest)
    url.searchParams.set('runtimeId', runtimeId)
    const response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = response.body!.getReader()
    let text = ''
    while (!text.includes(`event: ${expected}\n`)) {
      const chunk = await reader.read()
      assert.equal(chunk.done, false, `Stream ended before ${expected}: ${text}`)
      text += new TextDecoder().decode(chunk.value)
    }
    if (expected === 'runtime-error') assert.match(text, /Simulated initialization failure/)
    return controller
  }
  const request = (payload: object) => fetch(`${base}/api/project`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectPath: manifest, ...payload }),
  })

  const first = await page('first-page')
  const second = await page('second-page')
  assert.deepEqual((await events()).filter(event => event.type === 'open').map(event => event.id), [1, 2])
  const loaded = await (await request({ action: 'load' })).json()
  const saved = await request({ action: 'save', dataset: 'chart', runtimeId: 'first-page', expectedUpdatedAt: loaded.project.chart.chart.updatedAt, style: { title: 'Saved while open' } })
  assert.equal(saved.status, 200)
  assert.match((await saved.json()).svg, /Saved while open/)
  assert.equal((await request({ action: 'render', dataset: 'chart', runtimeId: 'first-page' })).status, 200)
  assert.equal((await events()).filter(event => event.type === 'close').length, 0)
  assert.deepEqual((await events()).filter(event => event.type === 'render').map(event => event.id), [1, 1])

  first.abort()
  await waitClosed(1)
  assert.equal((await request({ action: 'render', dataset: 'chart', runtimeId: 'first-page' })).status, 400)
  assert.equal((await request({ action: 'render', dataset: 'chart', runtimeId: 'second-page' })).status, 200)
  assert.equal((await request({ action: 'render', dataset: 'chart' })).status, 200)
  assert.deepEqual((await events()).filter(event => event.type === 'render').map(event => event.id), [1, 1, 2, 'one-shot'])
  assert.deepEqual((await events()).filter(event => event.type === 'close').map(event => event.id), [1])

  await writeFile(join(root, 'fail-next'), '')
  await page('retry-page', 'runtime-error')
  await waitClosed(3)
  const retried = await page('retry-page')
  assert.equal((await request({ action: 'render', dataset: 'chart', runtimeId: 'retry-page' })).status, 200)
  assert.equal((await request({ action: 'render', dataset: 'chart', runtimeId: 'second-page' })).status, 200)
  assert.deepEqual((await events()).filter(event => event.type === 'open').map(event => event.id), [1, 2, 3, 4])
  assert.deepEqual((await events()).filter(event => event.type === 'render').map(event => event.id), [1, 1, 2, 'one-shot', 4, 2])
  retried.abort()
  second.abort()
  await waitClosed(4)
  await waitClosed(2)
  assert.deepEqual((await events()).filter(event => event.type === 'close').map(event => event.id).sort(), [1, 2, 3, 4])
})
