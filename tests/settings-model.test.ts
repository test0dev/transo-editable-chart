import assert from 'node:assert/strict'
import test from 'node:test'
import { displaySetting, settingChanges, settingFields } from '../src/web/settings-model'
import type { ChartStyle } from '../src/web/types'

function values(fields: ReturnType<typeof settingFields>, style: ChartStyle) {
  return Object.fromEntries(fields.map(field => [field.key, displaySetting(field, style)]))
}

test('settings retain legacy values and submit only edited fields with their original raw values', () => {
  const fields = settingFields({ 'figure.width': 7.8, 'figure.height': 4.1, 'line.width': 1.5, 'grid.visible': true })
  const style: ChartStyle = { mapping: { x: 'month', y: 'sales' }, figure: { width: 12 }, grid: { visible: false } }
  const draft = values(fields, style)
  assert.equal(draft['figure.width'], '12')
  assert.equal(draft['grid.visible'], false)
  assert.deepEqual(settingChanges(fields, style, draft), [])
  draft['figure.height'] = '6'
  draft['grid.visible'] = true
  assert.deepEqual(settingChanges(fields, style, draft), [
    { path: ['figure', 'height'], previous: null, value: 6 },
    { path: ['grid', 'visible'], previous: false, value: true },
  ])
  assert.deepEqual(style.mapping, { x: 'month', y: 'sales' })
})

test('custom charts expose only advertised fields and validate image resolution', () => {
  const fields = settingFields({}, { settings: { 'figure.width': 8, mapping: 'bad', title: 'bad', 'line.width': 'unknown' }, targets: {
    unsafe: { editor: 'seriesColor', path: ['colors', '__proto__'], fallback: '#112233' },
    mapped: { editor: 'seriesColor', path: ['mapping', 'y'], fallback: '#112233' },
  } })
  assert.deepEqual(fields.map(field => field.key), ['figure.width', 'export.dpi'])
  const style: ChartStyle = { mapping: { x: 'x', y: 'y' } }
  const draft = values(fields, style)
  assert.equal(fields.find(field => field.key === 'export.dpi')?.label, '图片分辨率')
  draft['export.dpi'] = '0'
  assert.throws(() => settingChanges(fields, style, draft), /允许范围/)
})

test('saved renderer capabilities override guesses and hidden legends retain editable series colors', () => {
  const fields = settingFields({ 'line.width': 1.5, 'figure.width': 7.8 }, {
    settings: { 'figure.width': 9, 'legend.visible': false },
    targets: {
      color: { editor: 'seriesColor', path: ['colors', 'treated'] },
      palette: { editor: 'palette', path: ['colormap'], fallback: 'viridis' },
    },
    seriesColors: [
      { key: 'control', label: 'Control', color: '#123456' },
      { key: 'treated', label: 'Treated', color: '#654321' },
    ],
  })
  assert(!fields.some(field => field.key === 'line.width'))
  assert.equal(fields.find(field => field.key === 'figure.width')!.fallback, 9)
  assert.deepEqual(fields.filter(field => field.kind === 'color').map(field => [field.label, field.fallback]), [
    ['Control', '#123456'], ['Treated', '#654321'],
  ])
  assert(fields.some(field => field.key === 'colormap'))
})
