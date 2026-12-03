import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { apply } from '../src/index.ts'

test('DSH Host serves the shared HTML and API, registers the portable Skill and disposes routes', async () => {
  let route: Parameters<Parameters<typeof apply>[0]['webServer']['register']>[0] | undefined
  let skill: Parameters<Parameters<typeof apply>[0]['skills']['register']>[0] | undefined
  let off = false
  const disposers: (() => void)[] = []
  const pending: Promise<void>[] = []
  const context: Parameters<typeof apply>[0] = {
    effect(callback) { disposers.push(callback()) },
    inject(_services, callback) { pending.push(Promise.resolve(callback(context))) },
    workspaceRegistry: { list: () => [
      { path: resolve('examples/science-demo'), sessionIds: ['science'] },
      { path: resolve('examples/waterfall'), sessionIds: ['waterfall'] },
    ] },
    webServer: { register(value) { route = value; return () => { off = true } } },
    skills: { register(value) { skill = value; return () => {} } },
  }
  apply(context, { projectRoots: [resolve('examples')] })
  await Promise.all(pending)
  assert.equal(skill?.name, 'generating-editable-charts')
  assert.equal(skill?.resourceBase.path, resolve('skills/generating-editable-charts'))
  assert.ok(skill?.content.includes('chart.json'))
  const server = createServer((req, res) => { void route?.handler(req, res) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}/generating-editable-charts`
  try {
    const redirect = await fetch(`${base}?project=example`, { redirect: 'manual' })
    assert.equal(redirect.status, 302)
    assert.equal(redirect.headers.get('location'), '/generating-editable-charts/?project=example')
    const page = await fetch(`${base}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /<script/)
    assert.equal((await fetch(`${base}/api/projects`)).status, 403)
    assert.equal((await fetch(`${base}/session/unknown/api/projects`)).status, 403)
    const api = `${base}/session/science/api`
    assert.deepEqual(await (await fetch(`${api}/projects`)).json(), { projects: [] })
    const local = resolve('examples/science-demo/science-demo.chart.json')
    const other = resolve('examples/waterfall/waterfall.chart.json')
    const post = (action: string, projectPath: string) => fetch(`${api}/project`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, projectPath }),
    })
    assert.equal((await post('load', local)).status, 200)
    for (const action of ['load', 'read', 'select', 'save', 'render']) {
      const response = await post(action, other)
      assert.equal(response.status, 400)
      assert.match(await response.text(), /outside the current workspace/)
    }
    const events = await fetch(`${api}/events?project=${encodeURIComponent(other)}`)
    assert.equal(events.status, 400)
    assert.match(await events.text(), /outside the current workspace/)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    for (const dispose of disposers.reverse()) dispose()
  }
  assert.equal(off, true)
})

test('packaged DSH browser module registers the compound chart suffix and reversible body', async () => {
  let factory: ((require: (name: string) => unknown) => { apply: (ctx: unknown) => void }) | undefined
  vm.runInNewContext(await readFile('dist/client.js', 'utf8'), {
    window: { __ModuleLoader__: { load(module: { factory: typeof factory }) { factory = module.factory } } },
  })
  assert.ok(factory)
  const module = factory(name => {
    assert.equal(name, 'react')
    return {}
  })
  let definition: { extensions: string[]; loading: string } | undefined
  let component: unknown
  const disposers: (() => void)[] = []
  module.apply({
    effect(callback: () => () => void) { disposers.push(callback()) },
    documentPreviews: { register(value: typeof definition) { definition = value; return () => {} } },
    slots: {
      inject(_name: string, callback: () => () => void) { return callback() },
      register(_definition: unknown, value: unknown) { component = value; return () => {} },
    },
  })
  assert.deepEqual(Array.from(definition?.extensions ?? []), ['chart.json'])
  assert.equal(definition?.loading, 'renderer')
  assert.equal(typeof component, 'function')
  assert.equal(disposers.length, 2)
})
