import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { projects, type ProjectLink } from './chart-api'
import { Workspace } from './Workspace'
import { followHostTheme } from './theme'
import './workspace.css'

function Collection({ entries }: { entries: ProjectLink[] }) {
  function selected() {
    const requested = new URL(location.href).searchParams.get('selected')
    return entries.find(item => item.path === requested)?.path ?? entries[0].path
  }
  const [path, setPath] = useState(selected)
  useEffect(() => {
    const back = () => setPath(selected())
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [entries])

  function selectProject(next: string) {
    const url = new URL(location.href)
    url.searchParams.set('selected', next)
    url.hash = ''
    history.pushState(null, '', url)
    setPath(next)
  }

  return <Workspace key={path} path={path} projects={entries} onProject={selectProject}/>
}

followHostTheme()
const root = createRoot(document.getElementById('app')!)
root.render(<main className="runtime-loading" aria-busy="true"><p role="status">正在载入图表项目…</p></main>)
async function start() {
  const documentPath = new URL(location.href).searchParams.get('project')
  if (documentPath) {
    root.render(<Workspace path={documentPath}/>)
    return
  }
  const entries = await projects()
  if (!entries.length) throw Error('没有找到图表项目，请检查 CHART_ROOT。')
  root.render(<Collection entries={entries}/>)
}
void start().catch(error => root.render(<p role="alert">{error.message}</p>))
