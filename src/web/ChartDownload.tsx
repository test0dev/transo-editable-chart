import { useEffect, useRef, useState } from 'react'
import { downloadBlob, svgToPng } from './chart-download'
import { errorMessage } from './dom'

interface Props {
  id: string
  svg: string
  dpi: number
  disabled?: boolean
}

export function ChartDownload({ id, svg, dpi, disabled }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function download(format: 'svg' | 'png') {
    if (busy || disabled || !svg) return
    setOpen(false)
    setError('')
    setBusy(true)
    try {
      const blob = format === 'png' ? await svgToPng(svg, dpi) : new Blob([svg], { type: 'image/svg+xml' })
      downloadBlob(blob, `${id}.${format}`)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={containerRef} className="tec-download">
      <button
        type="button"
        className={`tec-btn ${open ? 'tec-btn-active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setError('')
          setOpen(v => !v)
        }}
        disabled={disabled || busy || !svg}
        aria-busy={busy}
      >
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        <span>{busy ? '正在导出…' : '下载'}</span>
      </button>
      {open && (
        <div role="group" aria-label="下载格式" className="tec-download-menu">
          {(['svg', 'png'] as const).map(format => (
            <button key={format} type="button" onClick={() => void download(format)} disabled={disabled || busy || !svg}>
              {format.toUpperCase()}
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2v8m-3-3 3 3 3-3M3 11v2h10v-2" />
              </svg>
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="tec-download-error">{error}</p>}
    </div>
  )
}
