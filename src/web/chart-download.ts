interface SvgDimensions {
  width: string | null
  height: string | null
  viewBox: string | null
}

function inches(length: string | null): number | undefined {
  const match = length?.trim().match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(in|cm|mm|q|pt|pc|px)?$/i)
  if (!match) return undefined
  const units: Record<string, number> = { in: 1, cm: 1 / 2.54, mm: 1 / 25.4, q: 1 / 101.6, pt: 1 / 72, pc: 1 / 6, px: 1 / 96 }
  const value = Number(match[1]) * units[(match[2] ?? 'px').toLowerCase()]
  return value > 0 && Number.isFinite(value) ? value : undefined
}

/** Resolve the saved SVG canvas in inches before rasterizing it at a requested DPI. */
export function svgSizeInches({ width, height, viewBox }: SvgDimensions): { width: number; height: number } {
  let w = inches(width)
  let h = inches(height)
  const box = viewBox?.trim().split(/[\s,]+/).map(Number)
  if (box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) {
    if (w === undefined && h === undefined) { w = box[2] / 96; h = box[3] / 96 }
    else if (w === undefined) w = h! * box[2] / box[3]
    else if (h === undefined) h = w * box[3] / box[2]
  }
  if (w === undefined || h === undefined) throw new Error('SVG 缺少有效的画布尺寸，无法导出 PNG。')
  return { width: w, height: h }
}

export function pngPixelSize(size: { width: number; height: number }, dpi: number) {
  if (!Number.isFinite(dpi) || dpi <= 0 || dpi > 2400) throw new Error('PNG DPI 必须大于 0 且不超过 2400。')
  const width = Math.round(size.width * dpi)
  const height = Math.round(size.height * dpi)
  if (width < 1 || height < 1 || !Number.isFinite(width) || !Number.isFinite(height)) throw new Error('PNG 的宽高必须至少为 1 像素。')
  if (width > 16384 || height > 16384 || width * height > 64_000_000) {
    throw new Error('PNG 尺寸过大，请调低画布宽高或 DPI 后再下载。')
  }
  return { width, height }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Browser canvas uses 96 DPI metadata; replace it with the selected export density. */
export function pngWithDpi(bytes: Uint8Array, dpi: number): Uint8Array {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (!signature.every((byte, index) => bytes[index] === byte)) throw new Error('无法读取导出的 PNG 文件。')
  const density = Math.round(dpi / 0.0254)
  if (!Number.isFinite(density) || density < 1 || density > 0xffffffff) throw new Error('PNG DPI 无效。')
  const chunk = new Uint8Array(21)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, 9)
  chunk.set([112, 72, 89, 115], 4)
  view.setUint32(8, density)
  view.setUint32(12, density)
  chunk[16] = 1
  view.setUint32(17, crc32(chunk.subarray(4, 17)))
  const parts: Uint8Array[] = [bytes.subarray(0, 8)]
  let inserted = false
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw new Error('导出的 PNG 文件不完整。')
    const size = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0) + 12
    if (offset + size > bytes.length) throw new Error('导出的 PNG 文件不完整。')
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    if (type !== 'pHYs') parts.push(bytes.subarray(offset, offset + size))
    if (type === 'IHDR') { parts.push(chunk); inserted = true }
    offset += size
  }
  if (!inserted) throw new Error('导出的 PNG 文件缺少尺寸信息。')
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) { result.set(part, offset); offset += part.length }
  return result
}

export async function svgToPng(source: string, dpi: number): Promise<Blob> {
  const document = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = document.documentElement
  if (root.localName !== 'svg' || document.querySelector('parsererror')) throw new Error('SVG 图表格式无效。')
  const size = svgSizeInches({ width: root.getAttribute('width'), height: root.getAttribute('height'), viewBox: root.getAttribute('viewBox') })
  const pixels = pngPixelSize(size, dpi)
  if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `0 0 ${size.width * 96} ${size.height * 96}`)
  root.setAttribute('width', String(pixels.width))
  root.setAttribute('height', String(pixels.height))
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(document)], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = window.document.createElement('canvas')
    canvas.width = pixels.width
    canvas.height = pixels.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法创建 PNG 画布。')
    context.drawImage(image, 0, 0, pixels.width, pixels.height)
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('无法生成 PNG，请调低画布尺寸或 DPI。')), 'image/png'))
    const bytes = pngWithDpi(new Uint8Array(await blob.arrayBuffer()), dpi)
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })
  } finally { URL.revokeObjectURL(url) }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
