interface SvgPreviewData {
  style: Record<string, unknown>
  rowCount: number
  columns: string[]
  dataSha256?: string
  allowAxisFallback?: boolean
}
interface Target {
  editor: 'title' | 'axisTitle' | 'seriesColor' | 'palette' | 'paletteTitle' | 'seriesLabel' | 'categoryLabel' | 'value' | 'scale'
  axis?: string
  label: string
  path?: string[]
  row?: number
  column?: string
  colorPath?: string[]
  fallback?: string
}
const SVG_NS = 'http://www.w3.org/2000/svg'
const TAGS = new Set(['svg', 'g', 'defs', 'path', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'stop', 'text', 'tspan', 'use', 'image', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'title', 'desc', 'pattern', 'symbol'])
const ATTRIBUTES = new Set('id viewBox width height x y x1 x2 y1 y2 cx cy r rx ry d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit opacity clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline dy dx rotate preserveAspectRatio gradientUnits gradientTransform offset stop-color stop-opacity patternUnits patternContentUnits patternTransform'.split(' '))
const CSS_PROPERTIES = new Set('fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit opacity clip-path clip-rule font font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline white-space'.split(' '))
const EDITORS = new Set(['title', 'axisTitle', 'seriesColor', 'palette', 'paletteTitle', 'seriesLabel', 'categoryLabel', 'value', 'scale'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function safePath(path: unknown): path is string[] {
  return Array.isArray(path) && path.length > 0 && path.every(key => typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key))
}
function safePaint(value: string): boolean {
  return !/[<>@]/.test(value) && !/expression|javascript|var\s*\(/i.test(value) && (!/url\s*\(/i.test(value) || /^url\(\s*['"]?#[\w.:-]+['"]?\s*\)$/.test(value))
}
function cleanStyle(source: string): string {
  const style = document.createElement('span').style
  style.cssText = source
  return Array.from(style).filter(name => CSS_PROPERTIES.has(name) && safePaint(style.getPropertyValue(name))).map(name => `${name}:${style.getPropertyValue(name)}`).join(';')
}

/** Copy only inert SVG graphics, local references and embedded raster images. */
export function sanitizeSvg(source: Element, doc: Document): Element | undefined {
  if (source.namespaceURI !== SVG_NS) return
  if (source.localName === 'style') {
    const style = doc.createElementNS(SVG_NS, 'style')
    const rules: string[] = []
    for (const match of (source.textContent ?? '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/^[\w\s.#*,:>\[\]="'-]+$/.test(match[1])) continue
      const declarations = cleanStyle(match[2])
      if (declarations) rules.push(`${match[1]}{${declarations}}`)
    }
    style.textContent = rules.join('\n')
    return style
  }
  if (!TAGS.has(source.localName)) return
  const result = doc.createElementNS(SVG_NS, source.localName)
  for (const attr of source.attributes) {
    if (attr.localName === 'href' && ['use', 'image'].includes(source.localName)) {
      if (/^#[\w.:-]+$/.test(attr.value) || (source.localName === 'image' && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(attr.value))) result.setAttributeNS(attr.namespaceURI, attr.name, attr.value)
    } else if (attr.name === 'style') {
      result.setAttribute('style', cleanStyle(attr.value))
    } else if (ATTRIBUTES.has(attr.name) && safePaint(attr.value)) {
      result.setAttribute(attr.name, attr.value)
    }
  }
  for (const child of source.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const clean = sanitizeSvg(child as Element, doc)
      if (clean) result.append(clean)
    } else if (child.nodeType === Node.TEXT_NODE && ['text', 'tspan', 'title', 'desc'].includes(source.localName)) {
      result.append(doc.createTextNode(child.textContent ?? ''))
    }
  }
  return result
}

export function artistText(node: Element): string {
  const texts = Array.from(node.querySelectorAll('text')).map(text => text.textContent?.trim() ?? '').filter(Boolean)
  if (texts.length) return texts.join(' ')
  const comments: string[] = []
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_COMMENT)
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent?.trim()
    if (text) comments.push(text)
  }
  return comments.join(' ')
}

/** Resolve explicit metadata and unambiguous standard Matplotlib label groups. */
export function editTargets(doc: Document, data: SvgPreviewData): { targets: Map<string, Target>; stale: boolean } {
  const result = new Map<string, Target>()
  const counts = new Map<string, number>()
  for (const node of doc.querySelectorAll('[id]')) counts.set(node.id, (counts.get(node.id) ?? 0) + 1)
  for (const node of doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'description')) {
    try {
      const manifest = JSON.parse(node.textContent ?? '') as { targets?: Record<string, Target>; dataSha256?: string }
      if (!manifest.targets || typeof manifest.targets !== 'object') continue
      if (manifest.dataSha256 && manifest.dataSha256 !== data.dataSha256) return { targets: new Map(), stale: true }
      for (const [id, target] of Object.entries(manifest.targets)) {
        if (counts.get(id) !== 1 || !target || !EDITORS.has(target.editor) || typeof target.label !== 'string') continue
        if (target.editor === 'value') {
          if (!Number.isInteger(target.row) || target.row! < 0 || target.row! >= data.rowCount || !data.columns.includes(target.column ?? '')) continue
        } else if (target.editor === 'scale') {
          if (!['x','y','z'].includes(target.axis ?? '')) continue
        } else if (!safePath(target.path)) continue
        if (target.colorPath !== undefined && !safePath(target.colorPath)) continue
        if (['title', 'axisTitle'].includes(target.editor) && !target.fallback) {
          target.fallback = artistText(doc.getElementById(id)!)
        }
        result.set(id, target)
      }
    } catch { /* Older figures may have ordinary prose descriptions. */ }
  }
  const groups = Array.from(doc.querySelectorAll('g[id^="text_"]')).filter(node => counts.get(node.id) === 1)
  for (const [key, label] of [['title', 'Chart title'], ['xlabel', 'X axis label'], ['ylabel', 'Y axis label']] as const) {
    if (key !== 'title' && !data.allowAxisFallback) continue
    const expected = data.style[key]
    if (typeof expected !== 'string' || !expected) continue
    const matches = groups.filter(node => artistText(node) === expected)
    if (matches.length === 1 && !result.has(matches[0].id)) result.set(matches[0].id, { editor: key === 'title' ? 'title' : 'axisTitle', label, path: [key], fallback: expected })
  }
  const axes = doc.querySelectorAll('g[id^="axes_"]')
  if (axes.length === 1 && data.allowAxisFallback) {
    for (const [index, key] of [[1, 'xlabel'], [2, 'ylabel']] as const) {
      if (Array.from(result.values()).some(target => target.path?.length === 1 && target.path[0] === key)) continue
      const axis = doc.getElementById(`matplotlib.axis_${index}`)
      const labels = axis ? Array.from(axis.children).filter(node => /^text_\d+$/.test(node.id) && artistText(node)) : []
      if (labels.length === 1 && !result.has(labels[0].id)) result.set(labels[0].id, { editor: 'axisTitle', label: index === 1 ? 'X axis label' : 'Y axis label', path: [key], fallback: artistText(labels[0]) })
    }
  }
  return { targets: result, stale: false }
}
