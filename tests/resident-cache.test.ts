import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { renderChart, updateChart } from '../src/chart/project.ts'
import { ChartRenderCache } from '../src/host/render-cache.ts'
import { ChartRuntimeManager } from '../src/host/runtime-manager.ts'

async function createMockProject(root: string): Promise<{ manifest: string; runner: string; script: string }> {
  await mkdir(join(root, 'dataset'), { recursive: true })
  await mkdir(join(root, 'scripts'), { recursive: true })
  await mkdir(join(root, 'outputs'), { recursive: true })
  await writeFile(join(root, 'dataset/data.csv'), 'x,y\n1,10\n2,20\n')
  const script = join(root, 'scripts/chart.py')
  await writeFile(script, '# mock chart script v1\n')
  await writeFile(join(root, 'outputs/chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><title>initial</title></svg>')
  const manifest = join(root, 'demo.chart.json')
  await writeFile(
    manifest,
    JSON.stringify({
      version: 1,
      description: 'Resident runtime & cache fixture',
      currentDataset: 'chart',
      chart: {
        chart: {
          path: 'dataset/data.csv',
          scripts: 'scripts/chart.py',
          outputs: 'outputs/chart.svg',
          style: { title: 'Initial' },
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      },
    }),
  )

  const runner = join(root, 'mock-runner.mjs')
  await writeFile(
    runner,
    `import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const dir = fileURLToPath(new URL('.', import.meta.url))
let nextId = 0
function log(entry) { appendFileSync(join(dir, 'events.jsonl'), JSON.stringify(entry) + '\\n') }
export function createEditorRuntime() {
  const id = ++nextId
  let closed = false
  log({ type: 'boot', id })
  const ready = new Promise(resolve => setTimeout(() => { log({ type: 'ready', id }); resolve() }, 15))
  return {
    ready,
    async runScript(options) {
      await ready
      if (closed) throw new Error('Runtime closed')
      const output = options.args[options.args.indexOf('--output') + 1]
      const style = JSON.parse(options.args[options.args.indexOf('--style') + 1])
      log({ type: 'render', id, title: style.title ?? '' })
      writeFileSync(output, '<svg xmlns="http://www.w3.org/2000/svg"><title>' + (style.title ?? '') + '</title></svg>')
    },
    close() {
      if (!closed) {
        closed = true
        log({ type: 'close', id })
      }
    },
  }
}
export async function runScript() { throw new Error('Expected resident editor runtime') }
`,
  )

  return { manifest, runner, script }
}

test('ChartRuntimeManager keeps Python resident across saves and serves identical states from memory and disk caches', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'chart-resident-cache-'))
  const cacheDir = join(root, 'cache')

  const { manifest, runner, script } = await createMockProject(root)
  const manager = new ChartRuntimeManager({ runner, cacheDir })
  let manager2: ChartRuntimeManager | undefined
  t.after(async () => {
    await manager.close()
    await manager2?.close()
    await rm(root, { recursive: true, force: true })
  })

  const observedStates: string[] = []
  manager.subscribe(status => { observedStates.push(status.state) })

  await manager.warmup()
  assert.equal(manager.status().state, 'ready')
  assert.ok(observedStates.includes('warming'))
  assert.ok(observedStates.includes('ready'))

  // 1. First save -> cache miss -> executes resident worker #1
  const s1 = await manager.runWithRuntime(opts => updateChart(manifest, 'chart', { style: { title: 'Title A' } }, opts))
  assert.match(s1.svg, /Title A/)
  assert.equal(manager.status().rendersCompleted, 1)
  assert.equal(manager.status().cache.misses, 1)
  assert.equal(manager.status().cache.memoryHits, 0)

  // 2. Second save with different title -> cache miss -> reuses SAME resident worker #1
  const s2 = await manager.runWithRuntime(opts => updateChart(manifest, 'chart', { style: { title: 'Title B' } }, opts))
  assert.match(s2.svg, /Title B/)
  assert.equal(manager.status().rendersCompleted, 2)
  assert.equal(manager.status().cache.misses, 2)

  // 3. Revert to Title A -> MEMORY CACHE HIT (Python is NOT invoked!)
  const s3 = await manager.runWithRuntime(opts => updateChart(manifest, 'chart', { style: { title: 'Title A' } }, opts))
  assert.match(s3.svg, /Title A/)
  assert.equal(manager.status().rendersCompleted, 2)
  assert.equal(manager.status().cache.memoryHits, 1)

  // 4. Explicit Redraw (useCache: false) -> bypasses cache and invokes resident worker #1
  const s4 = await manager.runWithRuntime(opts => renderChart(manifest, 'chart', opts), { useCache: false })
  assert.match(s4.svg, /Title A/)
  assert.equal(manager.status().rendersCompleted, 3)

  // 5. Simulate restart with cold memory cache but same disk cacheDir -> DISK CACHE HIT (no Python boot needed!)
  manager2 = new ChartRuntimeManager({ runner, cacheDir })
  const s5 = await manager2.runWithRuntime(opts => updateChart(manifest, 'chart', { style: { title: 'Title B' } }, opts))
  assert.match(s5.svg, /Title B/)
  assert.equal(manager2.status().rendersCompleted, 0)
  assert.equal(manager2.status().cache.diskHits, 1)
  assert.equal(manager2.status().state, 'idle')

  // 6. Modify script source -> cache invalidates automatically -> executes Python
  await writeFile(script, '# mock chart script v2\n')
  const s6 = await manager.runWithRuntime(opts => updateChart(manifest, 'chart', { style: { title: 'Title A' } }, opts))
  assert.match(s6.svg, /Title A/)
  assert.equal(manager.status().rendersCompleted, 4)

  // Verify only ONE worker was booted for manager #1 across all 4 renders
  const events = (await readFile(join(root, 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { type: string; id: number })
  assert.deepEqual(events.filter(e => e.type === 'boot').map(e => e.id), [1])
  assert.deepEqual(events.filter(e => e.type === 'render').map(e => e.id), [1, 1, 1, 1])

  // Restart spawns worker #2 and closes worker #1
  await manager.restart()
  assert.equal(manager.status().state, 'ready')
  const eventsAfterRestart = (await readFile(join(root, 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { type: string; id: number })
  assert.deepEqual(eventsAfterRestart.filter(e => e.type === 'boot').map(e => e.id), [1, 2])
  assert.deepEqual(eventsAfterRestart.filter(e => e.type === 'close').map(e => e.id), [1])
})

test('ChartRenderCache canonicalizes style keys and invalidates when sibling Python helper changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'chart-cache-key-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = join(root, 'plot.py')
  const helper = join(root, 'helpers.py')
  await writeFile(script, 'import helpers\n')
  await writeFile(helper, 'COLOR = "blue"\n')

  const cache = new ChartRenderCache({ persistToDisk: false })
  const key1 = await cache.computeKey({ scriptPath: script, dataText: 'x,y\n1,2\n', style: { title: 'T', grid: { visible: true }, a: 1 } })
  const key2 = await cache.computeKey({ scriptPath: script, dataText: 'x,y\n1,2\n', style: { a: 1, grid: { visible: true }, title: 'T' } })
  assert.equal(key1, key2)

  await writeFile(helper, 'COLOR = "red"\n')
  const key3 = await cache.computeKey({ scriptPath: script, dataText: 'x,y\n1,2\n', style: { title: 'T', grid: { visible: true }, a: 1 } })
  assert.notEqual(key1, key3)
})
