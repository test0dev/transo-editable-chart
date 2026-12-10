import * as Tabs from '@radix-ui/react-tabs'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChartProjectEntry } from '../shared/protocol.ts'
import { ChartDownload } from '../web/ChartDownload.tsx'
import { ChartSettings } from '../web/ChartSettings.tsx'
import { DataTable, type TableHandle } from '../web/DataTable.tsx'
import { errorMessage } from '../web/dom.ts'
import { FigurePreview } from '../web/FigurePreview.tsx'
import { StyleAutosave } from '../web/style-autosave.ts'
import { chartTypes, type ChartData, type ChartEdit, type ChartMeta } from '../web/types.ts'
import {
  consumeChartEvents,
  listWorkspaceChartProjects,
  PanelChartApi,
} from './api.ts'
import { parseSessionFileAddress } from './file-address.ts'
import { L } from './i18n.ts'
import './studio.css'

export interface SidebarTabInfoLike {
  readonly tab: {
    readonly contentId?: string
    readonly navigation?: { readonly address?: string }
  }
}

export interface ChartStudioProps {
  readonly sessionId: string
  /** Provided automatically by DSH sidebar.right.pane.tab slot. */
  readonly useTabInfo?: () => SidebarTabInfoLike
}

export function ChartStudio({ sessionId, useTabInfo }: ChartStudioProps) {
  const tabInfo = useTabInfo?.()
  const tabAddress = tabInfo?.tab.navigation?.address ?? tabInfo?.tab.contentId
  const addressedFile = useMemo(() => parseSessionFileAddress(tabAddress), [tabAddress])
  const effectiveSessionId = addressedFile?.sessionId ?? sessionId
  const addressedPath = addressedFile?.path ?? null

  const [projects, setProjects] = useState<readonly ChartProjectEntry[]>([])
  const [projectsLoading, setProjectsLoading] = useState(true)
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(() => addressedPath === null)

  const [activeProjectPath, setActiveProjectPath] = useState<string | null>(addressedPath)
  const [catalog, setCatalog] = useState<ChartMeta[]>([])
  const [catalogError, setCatalogError] = useState('')
  const [chart, setChart] = useState<ChartMeta | undefined>(undefined)
  const [data, setData] = useState<ChartData | null>(null)
  const [outputUrl, setOutputUrl] = useState<string | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [renders, setRenders] = useState<Record<string, number>>({})
  const [viewTab, setViewTab] = useState<'preview' | 'data'>('preview')
  const [, redrawUi] = useState(0)

  const tableRef = useRef<TableHandle>(null)
  const activeProjectRef = useRef<string | null>(addressedPath)
  const activeChartRef = useRef<string>('')
  const refreshChartRef = useRef<(id: string, select?: boolean) => Promise<void>>(async () => undefined)
  const generationRef = useRef(0)
  const navigationRef = useRef(0)
  const savesRef = useRef(new Map<string, StyleAutosave>())

  activeProjectRef.current = activeProjectPath

  const api = useMemo(
    () => (activeProjectPath === null ? null : new PanelChartApi(effectiveSessionId, activeProjectPath)),
    [effectiveSessionId, activeProjectPath],
  )

  const withRendering = useCallback(async <T,>(id: string, operation: () => Promise<T>): Promise<T> => {
    setRenders(current => ({ ...current, [id]: (current[id] ?? 0) + 1 }))
    try {
      return await operation()
    } finally {
      setRenders(current => ({ ...current, [id]: Math.max(0, (current[id] ?? 1) - 1) }))
    }
  }, [])

  const refreshChart = useCallback(
    async (id: string, select = false) => {
      if (api === null || activeChartRef.current !== id) return
      const token = ++generationRef.current
      try {
        const result = await api.read(id, select)
        if (token === generationRef.current) {
          setData(result)
          setMessage('')
        }
      } catch (cause) {
        if (token === generationRef.current) {
          setMessage(errorMessage(cause))
        }
      }
    },
    [api],
  )
  refreshChartRef.current = refreshChart

  const selectChart = useCallback(
    async (item: ChartMeta, persist = true) => {
      if (api === null) return
      const token = ++navigationRef.current
      if (activeChartRef.current === item.id) return
      if (tableRef.current !== null) {
        const ok = await tableRef.current.finish()
        if (token !== navigationRef.current || !ok) return
      }
      savesRef.current.get(activeChartRef.current)?.flush()
      activeChartRef.current = item.id

      if (!savesRef.current.has(item.id)) {
        savesRef.current.set(
          item.id,
          new StyleAutosave(
            async (changes) => {
              await withRendering(item.id, async () => {
                try {
                  await api.edit(item.id, { kind: 'style', changes })
                } finally {
                  await refreshChart(item.id)
                }
              })
            },
            () => {
              if (activeChartRef.current === item.id) redrawUi(n => n + 1)
            },
          ),
        )
      }

      setData(null)
      setChart(item)
      setMessage('')
      void refreshChart(item.id, persist)
    },
    [api, refreshChart, withRendering],
  )

  const refreshProjects = useCallback(
    async (autoSelectFirst = false) => {
      setProjectsLoading(true)
      setProjectsError(null)
      const res = await listWorkspaceChartProjects(effectiveSessionId)
      setProjectsLoading(false)
      if (!res.ok) {
        if (res.error.code !== 'aborted') {
          setProjectsError(res.error.message)
        }
        return
      }
      setProjects(res.data.projects)
      if (autoSelectFirst && activeProjectRef.current === null && res.data.projects.length > 0) {
        setActiveProjectPath(res.data.projects[0]!.path)
      }
    },
    [effectiveSessionId],
  )

  const switchProject = useCallback(async (nextPath: string) => {
    if (activeProjectRef.current === nextPath) return
    if (tableRef.current !== null && !(await tableRef.current.finish())) return
    const allOk = await Promise.all([...savesRef.current.values()].map(save => save.finish()))
    if (allOk.some(ok => !ok)) return
    setActiveProjectPath(nextPath)
  }, [])

  // Reset and scan on session / addressed file change.
  useEffect(() => {
    activeChartRef.current = ''
    savesRef.current.clear()
    setCatalog([])
    setCatalogError('')
    setChart(undefined)
    setData(null)
    setMessage('')
    if (addressedPath !== null) {
      setActiveProjectPath(addressedPath)
      void refreshProjects(false)
    } else {
      setActiveProjectPath(null)
      void refreshProjects(true)
    }
  }, [effectiveSessionId, addressedPath, refreshProjects])

  // Load chart catalog whenever the active project changes (instant, non-blocking).
  useEffect(() => {
    if (api === null) return
    let live = true
    activeChartRef.current = ''
    savesRef.current.clear()
    setCatalog([])
    setCatalogError('')
    setChart(undefined)
    setData(null)
    setMessage('')

    void api
      .catalog()
      .then(({ items, selected }) => {
        if (!live) return
        setCatalog(items)
        const initial = items.find(entry => entry.id === selected) ?? items[0]
        if (initial !== undefined) {
          void selectChart(initial, false)
        }
      })
      .catch((cause) => {
        if (live) setCatalogError(errorMessage(cause))
      })

    return () => {
      live = false
      ++generationRef.current
    }
  }, [api, selectChart])

  // Subscribe to SSE for live external workspace edits.
  useEffect(() => {
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let closed = false

    const connect = async (): Promise<void> => {
      while (!closed && !controller.signal.aborted) {
        try {
          await consumeChartEvents(effectiveSessionId, controller.signal, (event) => {
            if (event.type === 'tree-changed') {
              void refreshProjects(false)
              return
            }
            if (event.type === 'project-changed') {
              const currentProject = activeProjectRef.current
              if (currentProject !== null && (event.path === currentProject || currentProject.endsWith(`/${event.path}`))) {
                if (activeChartRef.current !== '') {
                  void refreshChartRef.current(activeChartRef.current)
                }
              }
            }
          })
        } catch {
          if (closed || controller.signal.aborted) return
        }
        await new Promise<void>((resolve) => {
          retryTimer = setTimeout(resolve, 2500)
        })
      }
    }

    void connect()
    return () => {
      closed = true
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      controller.abort()
    }
  }, [effectiveSessionId, refreshProjects])

  // Convert active SVG text to Blob URL for FigurePreview.
  useEffect(() => {
    if (!data?.svg) {
      setOutputUrl(undefined)
      return
    }
    const url = URL.createObjectURL(new Blob([data.svg], { type: 'image/svg+xml' }))
    setOutputUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [data?.svg])

  const commit = useCallback(
    async (edit: ChartEdit) => {
      if (api === null || chart === undefined) throw new Error(L('请选择图表', 'Select a chart first'))
      const id = chart.id
      return withRendering(id, async () => {
        try {
          return await api.edit(id, edit)
        } finally {
          await refreshChart(id)
        }
      })
    },
    [api, chart, withRendering, refreshChart],
  )

  const changeViewTab = useCallback(async (next: string) => {
    const value = next === 'data' ? 'data' : 'preview'
    const token = ++navigationRef.current
    if (viewTab === value) return
    if (tableRef.current !== null && !(await tableRef.current.finish())) return
    if (token === navigationRef.current) setViewTab(value)
  }, [viewTab])

  const redrawPreview = useCallback(async () => {
    if (api === null || activeChartRef.current === '') return
    const id = activeChartRef.current
    await withRendering(id, async () => {
      try {
        await api.redraw(id)
        await refreshChart(id)
      } catch (cause) {
        if (activeChartRef.current === id) setMessage(errorMessage(cause))
      }
    })
  }, [api, withRendering, refreshChart])

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (q === '') return projects
    return projects.filter(p => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q))
  }, [projects, searchQuery])

  const autosave = chart !== undefined ? savesRef.current.get(chart.id) : undefined
  const rendering = chart !== undefined && (renders[chart.id] ?? 0) > 0
  const loadingChart = activeProjectPath !== null && catalogError === '' && message === '' && data === null

  const combinedMessage = [
    message,
    data?.error,
    autosave?.error(),
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="tec-root">
      <div className="tec-topbar">
        <div className="tec-topbar-left">
          <button
            type="button"
            className={`tec-btn ${drawerOpen ? 'tec-btn-active' : ''}`}
            onClick={() => { setDrawerOpen(v => !v) }}
            title={L('切换图表项目列表', 'Toggle chart projects')}
          >
            ☰ {L('图表', 'Charts')}
          </button>

          {activeProjectPath !== null && (
            <button
              type="button"
              className="tec-path-pill"
              onClick={() => { setDrawerOpen(v => !v) }}
              title={activeProjectPath}
            >
              <span>{activeProjectPath}</span>
            </button>
          )}
        </div>

        <div className="tec-topbar-right">
          {chart !== undefined && data !== null && (
            <>
              <button
                type="button"
                className="tec-btn tec-btn-icon"
                disabled={rendering}
                onClick={() => { void redrawPreview() }}
                title={L('重新绘图', 'Redraw chart')}
                aria-label={L('重新绘图', 'Redraw chart')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
              </button>
              <ChartSettings
                key={`${activeProjectPath}:${chart.id}`}
                data={data}
                disabled={rendering}
                onApply={changes => commit({ kind: 'style', changes })}
              />
              <ChartDownload
                id={chart.id}
                svg={data.svg}
                dpi={data.style.export?.dpi ?? 150}
                disabled={rendering}
              />
            </>
          )}
        </div>
      </div>

      {catalogError !== '' && (
        <div className="tec-banner" role="alert">
          <span>{catalogError}</span>
          <button type="button" className="tec-btn" onClick={() => { setCatalogError('') }}>
            {L('关闭', 'Dismiss')}
          </button>
        </div>
      )}

      <div className="tec-body">
        {drawerOpen && (
          <aside className="tec-drawer" aria-label={L('工作区图表项目', 'Workspace chart projects')}>
            <div className="tec-drawer-header">
              <input
                type="text"
                className="tec-search"
                value={searchQuery}
                onChange={e => { setSearchQuery(e.target.value) }}
                placeholder={L('筛选 *.chart.json…', 'Filter *.chart.json…')}
              />
              <button
                type="button"
                className="tec-btn tec-btn-icon"
                onClick={() => { void refreshProjects(false) }}
                title={L('刷新项目列表', 'Refresh projects')}
                aria-label={L('刷新项目列表', 'Refresh projects')}
              >
                ↻
              </button>
            </div>

            <div className="tec-drawer-scroll">
              <div>
                <div className="tec-drawer-section-title">
                  {L(`图表项目 (${filteredProjects.length})`, `Projects (${filteredProjects.length})`)}
                </div>
                <div className="tec-list">
                  {projectsLoading && projects.length === 0 && (
                    <div className="tec-list-item-meta" style={{ padding: '8px 6px' }}>
                      {L('正在扫描工作区…', 'Scanning workspace…')}
                    </div>
                  )}
                  {projectsError !== null && (
                    <div className="tec-error-text" style={{ padding: '6px' }}>
                      {projectsError}
                    </div>
                  )}
                  {!projectsLoading && projectsError === null && filteredProjects.length === 0 && (
                    <div className="tec-list-item-meta" style={{ padding: '8px 6px' }}>
                      {L('未找到 *.chart.json 项目', 'No *.chart.json projects found')}
                    </div>
                  )}
                  {filteredProjects.map((project) => {
                    const isActive = project.path === activeProjectPath
                    return (
                      <button
                        key={project.path}
                        type="button"
                        className={`tec-list-item ${isActive ? 'tec-list-item-active' : ''}`}
                        onClick={() => { void switchProject(project.path) }}
                        title={project.path}
                      >
                        <span className="tec-list-item-name">{project.name}</span>
                        <span className="tec-list-item-meta">
                          {project.directory !== '' ? `${project.directory} · ` : ''}
                          {L(`${project.datasetCount} 个图表`, `${project.datasetCount} charts`)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {catalog.length > 0 && (
                <div>
                  <div className="tec-drawer-section-title">
                    {L(`当前数据集 (${catalog.length})`, `Datasets (${catalog.length})`)}
                  </div>
                  <nav id="charts" className="tec-list" aria-label={L('选择图表', 'Select chart')}>
                    {catalog.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        className="tec-dataset-item"
                        data-chart={item.id}
                        aria-current={chart?.id === item.id}
                        onClick={() => { void selectChart(item) }}
                      >
                        <span className="tec-glyph">
                          <svg aria-hidden="true" viewBox="0 0 21 21">
                            <path d={chartTypes[item.type].icon} />
                          </svg>
                        </span>
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span className="tec-list-item-name" style={{ display: 'block' }}>{item.name}</span>
                          <span className="tec-list-item-meta" style={{ display: 'block' }}>{chartTypes[item.type].name}</span>
                        </span>
                      </button>
                    ))}
                  </nav>
                </div>
              )}
            </div>
          </aside>
        )}

        <main className="tec-main" aria-busy={rendering || loadingChart}>
          {activeProjectPath === null ? (
            <div className="tec-empty">
              <div className="tec-empty-title">{L('可编辑图表工作区', 'Editable Charts Panel')}</div>
              <div className="tec-empty-desc">
                {L(
                  '从左侧列表选择任意 *.chart.json 项目，或在对话中让 AI 生成图表。支持直接双击修改图表标题、坐标轴或数据点，编辑数据表、调整样式与导出 SVG/PNG。',
                  'Select a *.chart.json project from the list or ask the assistant to generate one. Edit labels, colors, settings, and data tables directly and export SVG or PNG.',
                )}
              </div>
              <button type="button" className="tec-btn tec-btn-primary" onClick={() => { setDrawerOpen(true); void refreshProjects(true) }}>
                {L('扫描工作区图表', 'Scan Workspace Charts')}
              </button>
            </div>
          ) : loadingChart ? (
            <div className="tec-loading" role="status" aria-live="polite" aria-busy="true">
              <span aria-hidden="true" className="tec-spinner tec-spinner-lg" />
              <span className="tec-loading-text">{L('正在载入图表…', 'Loading chart…')}</span>
            </div>
          ) : (
            <>
              {!drawerOpen && catalog.length > 1 && (
                <div className="tec-dataset-strip" role="navigation" aria-label={L('切换数据集', 'Switch dataset')}>
                  {catalog.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      className="tec-chip"
                      aria-current={chart?.id === item.id}
                      onClick={() => { void selectChart(item) }}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="tec-workspace-scroll">
                <header className="tec-chart-header">
                  <div>
                    <div id="kind" className="tec-chart-kind">{chart && chartTypes[chart.type].name}</div>
                    <h1 id="name" className="tec-chart-title">{chart?.name ?? L('图表工作区', 'Chart Workspace')}</h1>
                  </div>
                </header>

                <Tabs.Root value={viewTab} onValueChange={value => { void changeViewTab(value) }}>
                  <div className="tec-chart-toolbar">
                    <Tabs.List className="tec-mode-tabs" aria-label={L('图表视图', 'Chart view')}>
                      <Tabs.Trigger value="preview" id="preview-tab" className="tec-mode-tab" aria-controls="preview">
                        {L('图表预览', 'Preview')}
                      </Tabs.Trigger>
                      <Tabs.Trigger value="data" id="data-tab" className="tec-mode-tab" aria-controls="data">
                        {L('数据表', 'Data Table')}
                      </Tabs.Trigger>
                    </Tabs.List>

                    {rendering && (
                      <p id="render-status" role="status" aria-label={L('正在绘制图表，请稍候', 'Rendering chart')} className="tec-render-status">
                        <span aria-hidden="true" className="tec-spinner tec-spinner-sm" />
                        <span>{L('正在绘图…', 'Rendering…')}</span>
                      </p>
                    )}
                  </div>

                  <p id="message" className="tec-message" role="status">{combinedMessage}</p>

                  <Tabs.Content value="preview" id="preview" aria-labelledby="preview-tab" forceMount hidden={viewTab !== 'preview'} style={{ marginTop: 10 }}>
                    <figure className="tec-figure-card">
                      {chart !== undefined && autosave !== undefined && (
                        <FigurePreview
                          key={`${activeProjectPath}:${chart.id}`}
                          src={outputUrl}
                          lineChart={chart.type === 'line' || chart.type === 'step' || data?.style.type === 'plot'}
                          data={data}
                          autosave={autosave}
                          commit={commit}
                          redraw={redrawPreview}
                        />
                      )}
                      <figcaption id="hint" className="tec-figcaption">
                        {chart && chartTypes[chart.type].hint}{' '}
                        {chart?.source?.startsWith('https://') && (
                          <a href={chart.source} target="_blank" rel="noreferrer">
                            Matplotlib 原例 ↗
                          </a>
                        )}
                      </figcaption>
                    </figure>
                  </Tabs.Content>

                  <Tabs.Content value="data" id="data" aria-labelledby="data-tab" style={{ marginTop: 10 }}>
                    {chart !== undefined && data !== null && (
                      <DataTable
                        key={`${activeProjectPath}:${chart.id}`}
                        ref={tableRef}
                        id={chart.path}
                        data={data}
                        commit={commit}
                      />
                    )}
                  </Tabs.Content>
                </Tabs.Root>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
