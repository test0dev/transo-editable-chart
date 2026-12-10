import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { errorMessage } from './dom'
import { FigureEditor, StyleField, type Selection } from './FigureEditor'
import { parseSvg } from './svg-targets'
import type { ChartData } from './types'

const frameDocument = `<!doctype html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>
  html,body,body>svg{display:block;width:100%;height:100%;margin:0}
  body{box-sizing:border-box}
  [data-edit-target]{user-select:none;pointer-events:all;cursor:text}
  [data-editor-group="palette"] > [data-edit-target],[data-editor-group="seriesColor"] > [data-edit-target]{cursor:pointer}
  [data-edit-target]:hover,[data-edit-target]:focus-visible{outline:1px dashed #54796c;outline-offset:1px}
</style></head><body></body></html>`

type Props = Pick<ComponentProps<typeof FigureEditor>, 'autosave' | 'commit'> & { lineChart: boolean; src?: string; data: ChartData | null; redraw(): Promise<void> }
type Preview = { src: string; figure?: ReturnType<typeof parseSvg>; error?: string }

export function FigurePreview({ src, lineChart, data, autosave, commit, redraw }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const legend = useRef<HTMLFieldSetElement>(null)
  const [body, setBody] = useState<HTMLElement | null>(null)
  const [preview, setPreview] = useState<Preview>()
  const [selection, setSelection] = useState<Selection | null>(null)

  useEffect(() => {
    if (!src || !data) return
    const controller = new AbortController()
    async function load(src: string) {
      try {
        const response = await fetch(src, { signal: controller.signal })
        if (!response.ok) throw new Error('无法载入 SVG 图表（' + response.status + '）')
        const source = await response.text()
        if (!controller.signal.aborted) setPreview({ src, figure: parseSvg(source, data!, lineChart) })
      } catch (cause) {
        if (!controller.signal.aborted) setPreview({ src, error: errorMessage(cause) })
      }
    }
    void load(src)
    return () => controller.abort()
  }, [src, data, lineChart])

  const figure = preview?.figure
  const editable = data && figure && preview?.src === src && figure.signature === data.signature
  useLayoutEffect(() => {
    const controls = legend.current
    const svg = body?.querySelector('svg')
    if (!controls || !svg || !body) return
    const titles = svg.querySelectorAll<SVGGraphicsElement>('#chart-title, [data-editor-group="title"] > [data-edit-target]')
    const labels = svg.querySelectorAll<SVGGraphicsElement>('[id^="figure_"] > g[id^="text_"], [id^="axes_"] > g[id^="text_"]')
    const backgrounds = svg.querySelectorAll<SVGGraphicsElement>('g[id^="axes_"] > g[id^="patch_"]:first-child')
    const headings = new Set<SVGGraphicsElement>()
    function resetHeadings() {
      for (const heading of headings) heading.style.removeProperty('translate')
      headings.clear()
    }
    const place = () => {
      resetHeadings()
      const anchors = [...titles, ...backgrounds].map(el => el.getBoundingClientRect()).filter(rect => rect.width > 0)
      controls.style.marginLeft = Math.max(0, anchors.length ? Math.min(...anchors.map(rect => rect.left)) : 0) + 'px'
      const height = controls.offsetHeight
      if (!height) return
      // Reserve the wrapped legend's height, then lift the SVG headings back above it.
      body.style.paddingTop = height + 'px'
      const plotTop = Math.min(...Array.from(backgrounds, el => el.getBoundingClientRect().top))
      for (const title of titles) headings.add(title)
      for (const label of labels) {
        if (Number.isFinite(plotTop) && label.getBoundingClientRect().bottom <= plotTop) headings.add(label)
      }
      let bottom = 0
      for (const heading of headings) {
        const parent = heading.parentElement as SVGGraphicsElement | null
        const matrix = parent?.getScreenCTM()?.inverse()
        if (!matrix) continue
        bottom = Math.max(bottom, heading.getBoundingClientRect().bottom - height)
        heading.style.translate = `${-height * matrix.c}px ${-height * matrix.d}px`
      }
      controls.style.top = Math.ceil(bottom) + 'px'
    }
    svg.style.overflow = 'visible'
    place()
    const observer = new ResizeObserver(place)
    observer.observe(controls)
    observer.observe(body)
    return () => {
      observer.disconnect()
      resetHeadings()
      svg.style.removeProperty('overflow')
      body.style.removeProperty('padding-top')
    }
  }, [body, figure])

  function activate(event: MouseEvent<SVGSVGElement> | KeyboardEvent<SVGSVGElement>) {
    if (!editable) return
    // SVG graphics live in the iframe's realm; instanceof against the host's Element would fail.
    const shape = (event.target as Element).closest<SVGGraphicsElement>('[data-edit-target]')
    const target = shape && figure.targets[shape.dataset.editTarget!]
    const editor = shape?.closest<SVGGElement>('[data-editor-group]')?.dataset.editorGroup
    if (!shape || !target || editor !== target.editor) return
    if ('key' in event) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
    } else {
      const single = editor === 'palette' || editor === 'seriesColor'
      if (event.type !== (single ? 'click' : 'dblclick')) return
    }
    setSelection({ target, shape, original: shape.getBoundingClientRect(), data })
  }

  const hasLegend = Boolean(data && figure?.legend.length)
  return <>
    <div className={hasLegend ? 'tec-chart-paper tec-figure-with-legend' : 'tec-chart-paper'}
      style={{ '--chart-aspect': figure?.aspectRatio } as CSSProperties}>
      {data && figure && hasLegend && <fieldset ref={legend} className="tec-line-legend" aria-label="折线图图例" disabled={figure.signature !== data.signature}>
        {figure.legend.map(item => <span className="tec-line-legend-item" key={item.key}>
          {item.colorTarget ? <StyleField autosave={autosave} data={data} swatchOnly
            target={{ ...item.colorTarget, label: item.name + '颜色', fallback: item.stroke ?? item.colorTarget.fallback }}/> :
            item.stroke && <span className="tec-line-legend-rule" aria-hidden="true"
              style={{ borderColor: item.stroke, borderTopStyle: item.dashed ? 'dashed' : 'solid' }}/>}
          {item.nameTarget ? <StyleField autosave={autosave} data={data}
            target={{ ...item.nameTarget, label: item.name + '名称', fallback: item.nameTarget.fallback ?? item.name }}/> : item.name}
        </span>)}
      </fieldset>}
      <iframe ref={frame} id="figure" className="tec-figure-frame" title="交互式图表" sandbox="allow-same-origin"
        inert={Boolean(figure?.signature && !editable)} srcDoc={frameDocument}
        onLoad={event => setBody(event.currentTarget.contentDocument?.body ?? null)}/>
      {body && figure && createPortal(
        <svg {...figure.props} onClick={activate} onDoubleClick={activate} onKeyDown={activate}>{figure.children}</svg>, body)}
    </div>
    {data && (!data.svg || figure?.signature === 'stale') &&
      <p className="tec-note">{data.svg ? '数据已更新。' : '尚未生成 SVG。'} <button type="button" className="tec-btn" onClick={() => void redraw()}>重新绘图</button></p>}
    {preview?.error && <p className="tec-error-text" role="alert">{preview.error}</p>}
    {selection && data && frame.current && <FigureEditor selection={selection} data={data} frame={frame.current}
      previewVersion={preview?.src} autosave={autosave} commit={commit} onClose={() => setSelection(null)}/>}
  </>
}
