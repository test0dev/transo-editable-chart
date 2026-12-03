import { artistText, editTargets, sanitizeSvg } from './svg-document'
import type { ChartData } from './types'
import { createElement, type ReactNode, type SVGProps } from 'react'

export type SvgTarget =
  | { editor: 'title' | 'axisTitle' | 'categoryLabel' | 'seriesColor' | 'seriesLabel' | 'palette' | 'paletteTitle'; label: string; path: string[]; fallback?: string }
  | { editor: 'value'; label: string; row: number; column: string }
  | { editor: 'scale'; label: string; axis: 'x' | 'y' | 'z'; axisLine?: boolean }

type Manifest = { signature?: string; targets: Record<string, SvgTarget> }

function camelCase(name: string) {
  return name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

function svgProps(element: SVGElement) {
  const props: Record<string, string | Record<string, string>> = {}
  for (const { name, value } of element.attributes) {
    if (name.startsWith('xmlns') || /^on/i.test(name)) continue
    if (name === 'style') {
      props.style = Object.fromEntries(Array.from(element.style, key => [
        key.startsWith('--') ? key : camelCase(key), element.style.getPropertyValue(key),
      ]))
    } else if (name.startsWith('aria-') || name.startsWith('data-')) {
      props[name] = value
    } else {
      const prop = name === 'class' ? 'className' : name.replace(/:(\w)/g, (_, c: string) => c.toUpperCase())
      props[camelCase(prop)] = value
    }
  }
  return props
}

type StyleTarget = Extract<SvgTarget, { path: string[] }>
interface LegendItem {
  key: string
  name: string
  stroke?: string
  dashed?: boolean
  colorTarget?: StyleTarget
  nameTarget?: StyleTarget
}

// Matplotlib emits each legend handle immediately before its label. A custom
// renderer may bind the color to the plotted line instead of the legend handle.
function takeLineLegend(doc: Document, targets: Manifest['targets']): LegendItem[] {
  const colors = new Map<string, StyleTarget>()
  for (const target of Object.values(targets)) {
    if (target.editor === 'seriesColor') colors.set(JSON.stringify(target.path), target)
  }
  const items: LegendItem[] = []
  const represented = new Set<StyleTarget>()
  for (const group of doc.querySelectorAll('g[id^="legend_"]')) {
    const start = items.length
    for (const label of group.children) {
      const text = artistText(label)
      if (!text) continue
      const handle = label.previousElementSibling
      const nameTarget = targets[label.id]
      const handleTarget = handle && targets[handle.id]
      const name = nameTarget?.editor === 'seriesLabel' ? nameTarget : undefined
      const series = name?.path.at(-1) ?? text
      const color = handleTarget?.editor === 'seriesColor' ? colors.get(JSON.stringify(handleTarget.path))
        : colors.get(JSON.stringify(['colors', series]))
      const line = handle?.querySelector<SVGElement>('path, line, polyline')
      if (color) represented.add(color)
      items.push({ key: label.id || group.id + '-' + items.length, name: text, nameTarget: name, colorTarget: color,
        stroke: line?.style.stroke || line?.getAttribute('stroke') || undefined,
        dashed: Boolean(line?.style.strokeDasharray && line.style.strokeDasharray !== 'none') })
    }
    if (items.length > start) group.remove()
  }
  for (const [key, color] of colors) {
    if (!represented.has(color)) items.push({ key, name: color.path.at(-1)!, colorTarget: color })
  }
  return items
}

export function parseSvg(source: string, data: ChartData, lineChart: boolean) {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (!(root instanceof SVGSVGElement)) throw new Error('无法读取 SVG 图表')
  const bindings = editTargets(doc, {
    style: data.style, rowCount: data.rows.length, columns: data.headers,
    dataSha256: data.signature, allowAxisFallback: data.builtin,
  })
  const manifest: Manifest = {
    signature: bindings.stale ? 'stale' : data.signature,
    targets: Object.fromEntries(bindings.targets) as Record<string, SvgTarget>,
  }
  const legend = lineChart && data.style.legend?.visible !== false ? takeLineLegend(doc, manifest.targets) : []
  const clean = sanitizeSvg(root, doc) as SVGSVGElement
  root.replaceWith(clean)
  const axes = new Set<Element>()
  const ticks = new Map<Element, { targetId: string; id: string }>()
  for (const [id, target] of Object.entries(manifest.targets)) {
    if (target.editor !== 'scale') continue
    const anchor = doc.getElementById(id)
    const axis = target.axisLine ? anchor?.parentElement : anchor
    if (!axis) continue
    axes.add(axis)
    axis.querySelectorAll('g[id^="xtick_"] text, g[id^="ytick_"] text, g[id^="ztick_"] text').forEach((text, i) => {
      ticks.set(text, { targetId: id, id: text.id || id + '-label-' + i })
    })
  }

  function childrenOf(parent: SVGElement): ReactNode[] {
    const children: ReactNode[] = []
    let run: { editor: SvgTarget['editor']; key: string; children: ReactNode[] } | undefined
    function flushGroup() {
      if (!run) return
      children.push(createElement('g', { key: run.key, role: 'group', 'data-editor-group': run.editor }, run.children))
      run = undefined
    }
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
        const text = node.textContent ?? ''
        if (text.trim() || ['text', 'tspan', 'textPath'].includes(parent.localName)) {
          flushGroup()
          children.push(text)
        }
        continue
      }
      if (!(node instanceof SVGElement) || ['metadata', 'script', 'foreignObject'].includes(node.localName)) continue
      const tick = ticks.get(node)
      const id = tick?.targetId ?? node.id
      const binding = manifest.targets[id]
      const passiveLine = lineChart && binding?.editor === 'seriesColor'
      const target = passiveLine ? undefined : binding
      const key = tick?.id || node.id || children.length
      const props: SVGProps<SVGElement> & { 'data-editor-group'?: string; 'data-edit-target'?: string } = { ...svgProps(node), key }
      if (passiveLine) props.pointerEvents = 'none'
      if (axes.has(node)) { props.role = 'group'; props['data-editor-group'] = 'scale' }
      if (target && (target.editor !== 'scale' || tick)) {
        props.role = 'button'
        props.tabIndex = 0
        props['aria-label'] = target.label
        props['data-edit-target'] = id
        if (tick) props.id = tick.id
      }
      const child = createElement(node.localName, props, childrenOf(node))
      if (target && target.editor !== 'scale') {
        // Only adjacent siblings can share a group without changing SVG paint order or transforms.
        if (run?.editor !== target.editor) {
          flushGroup()
          run = { editor: target.editor, key: 'group-' + id, children: [] }
        }
        run.children.push(child)
      } else {
        flushGroup()
        children.push(child)
      }
    }
    flushGroup()
    return children
  }

  const viewBox = clean.viewBox.baseVal
  const aspectRatio = viewBox.width > 0 && viewBox.height > 0 ? viewBox.width / viewBox.height : undefined
  return { ...manifest, legend, aspectRatio, props: svgProps(clean), children: childrenOf(clean) }
}
