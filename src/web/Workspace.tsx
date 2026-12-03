import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { ChartApi, type ProjectLink } from './chart-api'
import { DataTable, type TableHandle } from './DataTable'
import { ChartDownload } from './ChartDownload'
import { ChartSettings } from './ChartSettings'
import { FigurePreview } from './FigurePreview'
import { errorMessage, onChartChange } from './dom'
import { StyleAutosave } from './style-autosave'
import { chartTypes, type ChartData, type ChartEdit, type ChartMeta } from './types'

export function Workspace({ path, projects, onProject }: { path: string; projects?: ProjectLink[]; onProject?(path:string):void }) {
  const api = useMemo(() => new ChartApi(path), [path])
  const [initial, setInitial] = useState('')
  const [outputUrl, setOutputUrl] = useState<string>()
  const [catalog, setCatalog] = useState<ChartMeta[]>([])
  const [chart, setChart] = useState<ChartMeta>()
  const [data, setData] = useState<ChartData | null>(null)
  const [message, setMessage] = useState('')
  const [renders, setRenders] = useState<Record<string, number>>({})
  const [tab, setTab] = useState('preview')
  const [runtime, setRuntime] = useState<'loading' | 'ready' | 'error'>('loading')
  const [runtimeError, setRuntimeError] = useState('')
  const [runtimeAttempt, setRuntimeAttempt] = useState(0)
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [, redraw] = useState(0)
  const table = useRef<TableHandle>(null)
  const active = useRef('')
  const generation = useRef(0)
  const navigation = useRef(0)
  const runtimeReady = useRef(false)
  const saves = useRef(new Map<string, StyleAutosave>())

  const withRendering = useCallback(async <T,>(id: string, operation: () => Promise<T>): Promise<T> => {
    setRenders(current => ({ ...current, [id]: (current[id] ?? 0) + 1 }))
    try { return await operation() }
    finally { setRenders(current => ({ ...current, [id]: current[id] - 1 })) }
  }, [])

  const refresh = useCallback(async (id: string, select = false) => {
    if (active.current !== id) return
    const token = ++generation.current
    try {
      const result = await api.read(id, select)
      if (token === generation.current) { setData(result); setMessage('') }
    } catch (cause) {
      if (token === generation.current) setMessage(errorMessage(cause))
    }
  }, [api])

  const select = useCallback(async (item: ChartMeta, persist = true) => {
    const token = ++navigation.current
    if (active.current === item.id) return
    if (table.current) {
      const ok = await table.current.finish()
      if (token !== navigation.current || !ok) return
    }
    saves.current.get(active.current)?.flush()
    const url = new URL(location.href)
    url.hash = encodeURIComponent(item.id)
    history.replaceState(null, '', url)
    active.current = item.id
    if (!saves.current.has(item.id)) {
      saves.current.set(item.id, new StyleAutosave(async changes => {
        await withRendering(item.id, async () => {
          try { await api.edit(item.id, { kind: 'style', changes }) }
          finally { await refresh(item.id) }
        })
      }, () => { if (active.current === item.id) redraw(n => n + 1) }))
    }

    setData(null)
    setChart(item)
    setMessage('')
    void refresh(item.id, persist)
  }, [api, refresh, withRendering])

  useEffect(() => {
    let live = true
    setCatalogLoaded(false)
    setCatalogError('')
    void api.catalog().then(({items,selected}) => { if (live) {setInitial(selected); setCatalog(items); setCatalogLoaded(true)} })
      .catch(cause => { if (live) setCatalogError(errorMessage(cause)) })
    return () => { live = false; ++generation.current }
  }, [api, runtimeAttempt])

  useEffect(() => {
    let live = true
    let unsubscribe: (() => void) | undefined
    let leaving: Promise<void> | undefined
    const changed = () => { if (active.current) void refresh(active.current) }
    const connect = () => {
      unsubscribe?.()
      leaving = undefined
      const id = crypto.randomUUID()
      api.setRuntime(id)
      setRuntime('loading')
      setRuntimeError('')
      unsubscribe = onChartChange(path, id, {
        change: changed,
        ready: () => {
          if (!live) return
          setRuntime('ready')
          if (runtimeReady.current) changed()
          runtimeReady.current = true
        },
        error: error => { if (live) { setRuntime('error'); setRuntimeError(error) } },
        reconnecting: () => { if (live) setRuntime('loading') },
      })
    }
    const beforeLeave = () => {
      if (leaving) return
      setRuntime('loading')
      leaving = (async () => {
        try {
          await table.current?.finish()
          await Promise.all([...saves.current.values()].map(save => save.finish()))
        } finally {
          unsubscribe?.()
          api.setRuntime(undefined)
        }
      })()
      void leaving.catch(cause => { if (live) { setRuntime('error'); setRuntimeError(errorMessage(cause)) } })
    }
    const returnToPage = (event: PageTransitionEvent) => {
      const resume = () => { if (live) connect() }
      if (event.persisted) void (leaving ?? Promise.resolve()).then(resume, resume)
    }
    connect()
    window.addEventListener('pagehide', beforeLeave)
    window.addEventListener('pageshow', returnToPage)
    return () => {
      live = false
      unsubscribe?.()
      api.setRuntime(undefined)
      window.removeEventListener('pagehide', beforeLeave)
      window.removeEventListener('pageshow', returnToPage)
    }
  }, [api, path, refresh, runtimeAttempt])

  useEffect(() => {
    if (!catalog.length) return
    const fromHash = () => {
      const item = catalog.find(entry => '#' + encodeURIComponent(entry.id) === location.hash)
        ?? catalog.find(entry => entry.id === initial) ?? catalog[0]
      void select(item, item.id !== initial || Boolean(active.current))
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => window.removeEventListener('hashchange', fromHash)
  }, [catalog, initial, select])

  useEffect(() => {
    if (!data?.svg) { setOutputUrl(undefined); return }
    const url = URL.createObjectURL(new Blob([data.svg], {type:'image/svg+xml'}))
    setOutputUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [data?.svg])

  async function changeProject(next:string) {
    if (path===next || (table.current && !await table.current.finish())) return
    if ((await Promise.all([...saves.current.values()].map(save => save.finish()))).some(ok => !ok)) return
    onProject?.(next)
  }

  async function commit(edit: ChartEdit) {
    if (!chart) throw new Error('请选择图表')
    const id = chart.id
    return withRendering(id, async () => {
      try { return await api.edit(id, edit) }
      finally { await refresh(id) }
    })
  }

  async function changeTab(value: string) {
    const token = ++navigation.current
    if (tab === value) return
    if (table.current && !await table.current.finish()) return
    if (token === navigation.current) setTab(value)
  }

  async function redrawPreview() {
    const id = active.current
    await withRendering(id, async () => {
      try { await api.redraw(id); await refresh(id) }
      catch (cause) { if (active.current === id) setMessage(errorMessage(cause)) }
    })
  }

  const autosave = chart && saves.current.get(chart.id)
  const rendering = !!chart && (renders[chart.id] ?? 0) > 0

  const loadingError = catalogError || runtimeError
  const initializing = runtime !== 'ready' || !catalogLoaded || Boolean(catalogError)
  return <>
    {initializing && <main className="runtime-loading" aria-busy={!loadingError}>
    {!loadingError ? <p role="status">
      <span aria-hidden="true" className="inline-block size-5 animate-spin rounded-full border-2 border-current border-t-transparent"/>
      正在准备绘图环境…
    </p> : <div role="alert">
      <p>无法打开图表编辑器</p><p className="error">{loadingError}</p>
      <button onClick={() => setRuntimeAttempt(value => value + 1)}>重试</button>
    </div>}
    </main>}
    <div className="shell mx-auto grid" hidden={initializing}>
      <aside className="min-w-0">
        {projects && <label className="project-picker">项目<select value={path} onChange={event => void changeProject(event.target.value)}>
          {projects.map(item => <option key={item.path} value={item.path}>{item.name}</option>)}
        </select></label>}
        <h2>Datasets ({catalog.length})</h2><nav id="charts" aria-label="选择图表">{catalog.map(item =>
        <button type="button" key={item.id} className="chart-choice flex w-full items-center text-left" data-chart={item.id} aria-current={chart?.id === item.id}
          onClick={() => void select(item)}>
          <span className="glyph grid flex-none place-items-center bg-white"><svg aria-hidden="true" viewBox="0 0 21 21"><path d={chartTypes[item.type].icon}/></svg></span>
          <span><strong>{item.name}</strong><small>{chartTypes[item.type].name}</small></span>
        </button>)}</nav></aside>
      <main className="min-w-0" aria-busy={rendering}><header className="heading flex items-center justify-between gap-2.5">
        <div><div id="kind" className="meta">{chart && chartTypes[chart.type].name}</div><h1 id="name">{chart?.name ?? '图表工作区'}</h1></div>
        {chart && data && <div className="chart-actions flex flex-wrap items-center justify-end gap-1.5">
          <ChartSettings key={chart.id} data={data} disabled={rendering}
            onApply={changes => commit({ kind: 'style', changes })}/>
          <ChartDownload id={chart.id} svg={data.svg} dpi={data.style.export?.dpi ?? 150} disabled={rendering}/>
        </div>}
      </header>
      <Tabs.Root value={tab} onValueChange={value => void changeTab(value)}>
        <div className="view-toolbar">
          <Tabs.List className="tabs inline-flex items-center" aria-label="图表视图">
            <Tabs.Trigger value="preview" id="preview-tab" aria-controls="preview">Preview</Tabs.Trigger><Tabs.Trigger value="data" id="data-tab" aria-controls="data">Data Table</Tabs.Trigger>
          </Tabs.List>
          {rendering && <p id="render-status" role="status" aria-label="正在绘制图表，请稍候" className="render-status">
            <span aria-hidden="true" className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent"/>
            <span className="render-status-text">正在绘图…</span>
          </p>}
        </div>
        <p id="message" role="status">{[message || (chart && !data ? '正在载入…' : ''), data?.error, autosave?.error()].filter(Boolean).join('\n')}</p>
        <Tabs.Content value="preview" id="preview" aria-labelledby="preview-tab" forceMount hidden={tab !== 'preview'}>
          <figure>{chart && autosave && <FigurePreview key={chart.id} src={outputUrl} lineChart={chart.type === 'line' || chart.type === 'step' || data?.style.type === 'plot'}
            data={data} autosave={autosave} commit={commit} redraw={redrawPreview}/>}
            <figcaption id="hint">{chart && chartTypes[chart.type].hint} {chart?.source?.startsWith('https://') &&
              <a href={chart.source} target="_blank" rel="noreferrer">Matplotlib 原例 ↗</a>}</figcaption>
          </figure>
        </Tabs.Content>
        <Tabs.Content value="data" id="data" aria-labelledby="data-tab">
          {chart && data && <DataTable key={chart.id} ref={table} id={chart.path} data={data} commit={commit}/>}
        </Tabs.Content>
      </Tabs.Root></main>
    </div>
  </>
}
