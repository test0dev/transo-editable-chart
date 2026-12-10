import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { apply, type HostContextLike } from '../src/index.ts'
import type { FetchRegistration } from '../src/host/routes.ts'
import { PACKAGE_ID, ROUTES, TAB_KIND } from '../src/shared/protocol.ts'

test('DSH Host registers connection.fetch panel routes, bundled Skill, workspace isolation, and disposes cleanly', async () => {
  const routes = new Map<string, FetchRegistration>()
  let skill: { name: string; content: string; resourceBase: { path: string } } | undefined
  const disposers: (() => unknown)[] = []
  const pending: Promise<void>[] = []

  const workspaceMap = new Map<string, string>([
    ['science', resolve('examples/science-demo')],
    ['waterfall', resolve('examples/waterfall')],
  ])

  const context: HostContextLike = {
    get(service: string) {
      if (service === 'sessions') {
        return {
          get(sessionId: string) {
            const cwd = workspaceMap.get(sessionId)
            return cwd ? { header: { cwd } } : undefined
          },
        }
      }
      if (service === 'connection') {
        return {
          fetch: {
            register(route: FetchRegistration) {
              routes.set(route.path, route)
              return () => { routes.delete(route.path) }
            },
          },
        }
      }
      if (service === 'skills') {
        return {
          register(value: typeof skill) {
            skill = value
            return () => {}
          },
        }
      }
      return undefined
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    inject(_services, callback) {
      pending.push(Promise.resolve(callback(context)))
    },
  }

  apply(context, { projectRoots: [resolve('examples')], autoWarmup: false })
  await Promise.all(pending)

  assert.equal(skill?.name, 'generating-editable-charts')
  assert.equal(skill?.resourceBase.path, resolve('skills/generating-editable-charts'))
  assert.ok(skill?.content.includes('chart.json'))

  for (const routePath of Object.values(ROUTES)) {
    assert.ok(routes.has(routePath), `Expected route ${routePath} to be registered`)
  }

  const call = (routePath: string, init?: RequestInit, query = '') => {
    const reg = routes.get(routePath)
    assert.ok(reg)
    return reg.fetch(new Request(`http://127.0.0.1${routePath}${query}`, init))
  }

  try {
    // Missing or unknown session rejected
    assert.equal((await call(ROUTES.projects)).status, 400)
    assert.equal((await call(ROUTES.projects, undefined, '?sessionId=unknown')).status, 404)

    // Lists science-demo chart project inside session workspace
    const listRes = await call(ROUTES.projects, undefined, '?sessionId=science')
    assert.equal(listRes.status, 200)
    const listBody = (await listRes.json()) as { ok: boolean; data: { projects: { path: string; name: string }[] } }
    assert.equal(listBody.ok, true)
    assert.equal(listBody.data.projects.length, 1)
    assert.equal(listBody.data.projects[0]?.path, 'science-demo.chart.json')

    // Runtime status reports resident mode + cache stats
    const rtRes = await call(ROUTES.runtime)
    assert.equal(rtRes.status, 200)
    const rtBody = (await rtRes.json()) as { ok: boolean; data: { resident: boolean; state: string; cache: { maxEntries: number } } }
    assert.equal(rtBody.ok, true)
    assert.equal(rtBody.data.resident, true)
    assert.equal(rtBody.data.state, 'idle')
    assert.ok(rtBody.data.cache.maxEntries > 0)

    // Loads local workspace chart by relative path
    const post = (sessionId: string, action: string, projectPath: string) =>
      call(ROUTES.project, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, action, projectPath }),
      })

    const loaded = await post('science', 'load', 'science-demo.chart.json')
    assert.equal(loaded.status, 200)
    const loadedJson = (await loaded.json()) as { ok: boolean; data: { relativePath: string; dataset: { name: string } } }
    assert.equal(loadedJson.ok, true)
    assert.equal(loadedJson.data.relativePath, 'science-demo.chart.json')
    assert.ok(loadedJson.data.dataset.name)

    // Rejects project outside session workspace
    const otherAbs = resolve('examples/waterfall/waterfall.chart.json')
    for (const action of ['load', 'read', 'select', 'save', 'render']) {
      const response = await post('science', action, otherAbs)
      assert.equal(response.status, 403)
      assert.match(await response.text(), /outside the current workspace/)
    }
  } finally {
    for (const dispose of disposers.reverse()) {
      await Promise.resolve(dispose())
    }
  }

  assert.equal(routes.size, 0)
})

test('packaged DSH browser module registers dedicated right-sidebar panel claiming *.chart.json', async () => {
  let factory: ((require: (name: string) => unknown) => {
    inject: string[]
    apply: (ctx: unknown) => void
  }) | undefined
  vm.runInNewContext(await readFile('lib/client.js', 'utf8'), {
    window: { __ModuleLoader__: { load(module: { id: string; factory: typeof factory }) {
      assert.equal(module.id, PACKAGE_ID)
      factory = module.factory
    } } },
  })
  assert.ok(factory)

  const required: string[] = []
  const module = factory(name => {
    required.push(name)
    return {
      createElement: () => null,
      Fragment: Symbol('Fragment'),
      jsx: () => null,
      jsxs: () => null,
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useId: () => 'id',
      useImperativeHandle: () => {},
      useLayoutEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [v, () => {}],
      forwardRef: (fn: unknown) => fn,
      createContext: () => ({ Provider: () => null }),
      useContext: () => ({}),
      createPortal: () => null,
    }
  })

  assert.deepEqual(Array.from(module.inject), ['slots', 'sidebarRightTabs'])
  assert.ok(required.every(mod => ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'].includes(mod)))

  let tabDef: {
    id: string
    kind: string
    priority?: string
    patterns?: string[]
    keepMounted?: boolean
    canOpen?: (address: string) => boolean
    title: (address: string) => string
    guide?: { id: string }[]
  } | undefined
  let slotOptions: { name: string; key?: string } | undefined
  let component: unknown
  const disposers: (() => void)[] = []

  module.apply({
    effect(callback: () => () => void) { disposers.push(callback()) },
    sidebarRightTabs: {
      register(value: typeof tabDef) {
        tabDef = value
        return () => {}
      },
    },
    slots: {
      inject(_name: string, callback: () => () => void) { return callback() },
      register(options: typeof slotOptions, value: unknown) {
        slotOptions = options
        component = value
        return () => {}
      },
    },
  })

  assert.equal(tabDef?.id, PACKAGE_ID)
  assert.equal(tabDef?.kind, TAB_KIND)
  assert.equal(tabDef?.priority, 'extension')
  assert.equal(tabDef?.keepMounted, true)
  assert.deepEqual(Array.from(tabDef?.patterns ?? []), ['*.chart.json'])
  assert.equal(tabDef?.canOpen?.('dsh-resource://file/session/s1/reports/demo.chart.json'), true)
  assert.equal(tabDef?.canOpen?.('dsh-resource://file/session/s1/reports/notes.md'), false)
  assert.equal(tabDef?.canOpen?.('dsh-resource://file/session/s1/package.json'), false)
  assert.equal(tabDef?.title('dsh-resource://file/session/s1/reports/demo.chart.json'), 'demo.chart.json')
  assert.ok((tabDef?.guide?.length ?? 0) >= 1)
  assert.equal(slotOptions?.name, 'sidebar.right.pane.tab')
  assert.equal(slotOptions?.key, PACKAGE_ID)
  assert.equal(typeof component, 'function')
  assert.equal(disposers.length, 2)
})
