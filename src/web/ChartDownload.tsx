import { useId, useRef, useState } from 'react'
import { downloadBlob, svgToPng } from './chart-download'
import { errorMessage } from './dom'
import './chart-download.css'

interface Props {
  id: string
  svg: string
  dpi: number
  disabled?: boolean
}

export function ChartDownload({ id, svg, dpi, disabled }: Props) {
  const menuId = useId()
  const menu = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function download(format: 'svg' | 'png') {
    if (busy || disabled || !svg) return
    menu.current?.hidePopover()
    setError('')
    setBusy(true)
    try {
      const blob = format === 'png' ? await svgToPng(svg, dpi) : new Blob([svg], { type: 'image/svg+xml' })
      downloadBlob(blob, `${id}.${format}`)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <div className="chart-download">
    <button type="button" className="chart-download-trigger" popoverTarget={menuId} onClick={() => setError('')}
      disabled={disabled || busy || !svg} aria-busy={busy}>
      {busy ? '正在导出…' : '下载'}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>
    <div id={menuId} ref={menu} popover="auto" role="group" aria-label="下载格式" className="chart-download-menu">
      {(['svg', 'png'] as const).map(format =>
        <button key={format} type="button" onClick={() => void download(format)} disabled={disabled || busy || !svg}>
          {format.toUpperCase()}
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 2v8m-3-3 3 3 3-3M3 11v2h10v-2" />
          </svg>
        </button>)}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </div>
}
