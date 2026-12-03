import assert from 'node:assert/strict'
import test from 'node:test'
import { pngPixelSize, pngWithDpi, svgSizeInches } from '../src/web/chart-download'

test('PNG pixel dimensions use SVG physical canvas dimensions and selected DPI', () => {
  const canvas = svgSizeInches({ width: '561.6pt', height: '295.2pt', viewBox: '0 0 561.6 295.2' })
  assert.deepEqual(pngPixelSize(canvas, 150), { width: 1170, height: 615 })
  assert.deepEqual(pngPixelSize(canvas, 300), { width: 2340, height: 1230 })
  assert.deepEqual(pngPixelSize(svgSizeInches({ width: '15.24cm', height: '101.6mm', viewBox: null }), 200), { width: 1200, height: 800 })
  assert.deepEqual(pngPixelSize(svgSizeInches({ width: '6in', height: null, viewBox: '0 0 900 600' }), 100), { width: 600, height: 400 })
  assert.deepEqual(pngPixelSize(svgSizeInches({ width: '100%', height: '100%', viewBox: '0 0 960 480' }), 96), { width: 960, height: 480 })
  assert.throws(() => svgSizeInches({ width: '100%', height: null, viewBox: null }), /尺寸/)
  assert.throws(() => pngPixelSize({ width: 100, height: 100 }, 300), /尺寸过大/)
  assert.throws(() => pngPixelSize(canvas, Number.NaN), /DPI/)
})

function chunks(bytes: Uint8Array) {
  const result: { type: string; data: Uint8Array }[] = []
  for (let offset = 8; offset < bytes.length;) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0)
    result.push({ type: String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), data: bytes.subarray(offset + 8, offset + 8 + length) })
    offset += 12 + length
  }
  return result
}

test('PNG density metadata is replaced without changing image data or pixel dimensions', () => {
  const original = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfmkAAAAASUVORK5CYII=', 'base64'))
  const once = pngWithDpi(original, 150)
  const updated = chunks(pngWithDpi(once, 300))
  assert.deepEqual(updated.filter(chunk => chunk.type !== 'pHYs'), chunks(original))
  const density = updated.filter(chunk => chunk.type === 'pHYs')
  assert.equal(density.length, 1)
  assert.equal(density[0].data[8], 1)
  const values = new DataView(density[0].data.buffer, density[0].data.byteOffset)
  assert.equal(values.getUint32(0), Math.round(300 / 0.0254))
  assert.equal(values.getUint32(4), Math.round(300 / 0.0254))
  assert.throws(() => pngWithDpi(original.subarray(0, 30), 300), /不完整/)
})
