import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { renderSvg } from '../src/chart/render.ts'

test('renderer settings change artists and preserve portable SVG editing metadata', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'chart-settings-render-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await cp('examples/gallery', path.join(root, 'gallery'), { recursive: true })
  await cp('skills/generating-editable-charts/scripts/render.py', path.join(root, 'builtin.py'))
  await writeFile(path.join(root, 'data.csv'), 'month,value,other\n1,3,5\n2,6,2\n3,4,7\n')
  await writeFile(path.join(root, 'check.py'), String.raw`
import copy, csv, json, runpy, sys
from pathlib import Path
import xml.etree.ElementTree as ET
import matplotlib.pyplot as plt
from matplotlib.figure import Figure

root = Path.cwd()
output = Path(sys.argv[sys.argv.index('--output') + 1])
builtin = runpy.run_path(str(root / 'builtin.py'))
captured = []
original = Figure.savefig
def capture(self, *args, **kwargs):
    captured.append(self)
    return original(self, *args, **kwargs)
Figure.savefig = capture
style = {'type':'line', 'title':'Settings test', 'x':'month', 'y':['value']}
builtin['render'](root/'data.csv', root/'before.svg', style)
before = captured[-1]
assert list(before.get_size_inches()) == [7.8, 4.1]
style.update({'figure': {'width': 8, 'height': 5, 'fontFamily': 'DejaVu Serif', 'fontSize': 12},
              'line': {'width': 3, 'style': '--', 'marker': 's'}, 'grid': {'visible': True}})
builtin['render'](root/'data.csv', root/'after.svg', style)
after = captured[-1]
assert list(after.get_size_inches()) == [8, 5]
line = after.axes[0].lines[0]
assert line.get_linewidth() == 3 and line.get_linestyle() == '--' and line.get_marker() == 's'
assert abs(after.axes[0]._left_title.get_fontsize() - 19.2) < 1e-9
assert after.axes[0]._left_title.get_fontfamily() == ['DejaVu Serif']
assert any(grid.get_visible() for grid in after.axes[0].get_ygridlines())
svg = ET.parse(root/'after.svg').getroot()
metadata = json.loads(svg.find('.//{http://purl.org/dc/elements/1.1/}description').text)
assert metadata['settings']['figure.width'] == 8 and metadata['settings']['line.marker'] == 's'
assert 'chart-title' in metadata['targets']
assert {target['editor'] for target in metadata['targets'].values()} >= {'value','seriesColor','seriesLabel'}
style = {'type':'bar', 'x':'month', 'y':['value','other'], 'bar': {'width': .8}, 'legend': {'visible':False}}
builtin['render'](root/'data.csv', root/'bar.svg', style)
ax = captured[-1].axes[0]
assert abs(ax.patches[0].get_width() - .4) < 1e-9
assert abs(ax.patches[0].get_x() + .4) < 1e-9
assert ax.get_legend() is None
assert len(ax.patches) == 6
bar_meta = json.loads(ET.parse(root/'bar.svg').getroot().find('.//{http://purl.org/dc/elements/1.1/}description').text)
assert [s['key'] for s in bar_meta['seriesColors']] == ['value','other']
assert all(s['color'].startswith('#') for s in bar_meta['seriesColors'])
style = {'type':'heatmap', 'x':'month', 'y':['value','other'], 'heatmap': {'min': 0, 'max': 10}}
builtin['render'](root/'data.csv', root/'heat.svg', style)
assert captured[-1].axes[0].images[0].get_clim() == (0, 10)

module = runpy.run_path(str(root/'gallery/scripts/render.py'))
project = json.loads((root/'gallery/gallery.chart.json').read_text())
def gallery(name, changes):
    item = copy.deepcopy(project['chart'][name])
    item['style'].update(changes)
    with (root/'gallery'/item['path']).open() as stream:
        headers, *rows = csv.reader(stream)
    records = module['validate'](headers, rows, item['style'])
    editors = module['SvgEditors'](module['CHART_TYPES'][item['style']['type']], item['style']['mapping'])
    return module['build_figure'](item['style'], records, editors), editors
fig, editors = gallery('rna', {'bar':{'width':.7}, 'figure':{'width':9,'height':4}, 'legend':{'visible':False}})
assert list(fig.get_size_inches()) == [9,4]
assert abs(fig.axes[0].patches[0].get_width() - .7) < 1e-9
assert fig.axes[0].get_legend() is None and fig.chart_settings['legend.visible'] is False
assert editors.targets['chart-title']['path'] == ['title']
assert fig.chart_series_colors[0]['key'] == 'bars'
assert fig.axes[0]._left_title.get_fontfamily() == plt.rcParams['font.family']
fig, _ = gallery('kinetics', {'line': {'width':4,'style':':','marker':'^'}, 'grid':{'visible':False}})
assert fig.axes[0].lines[0].get_linewidth() == 4
assert fig.axes[0].lines[0].get_linestyle() == ':'
assert fig.axes[0].lines[0].get_marker() == '^'
assert not any(grid.get_visible() for grid in fig.axes[0].get_ygridlines())
histogram = next(name for name,item in project['chart'].items() if item['style']['type'] == 'histogramColorbar')
fig, _ = gallery(histogram, {'bins': 7})
assert len(fig.axes[1].patches) == 7
assert fig.chart_settings['bins'] == 7
fig, _ = gallery('heatmap', {'heatmap': {'min':0,'max':20}})
assert fig.axes[0].images[0].get_clim() == (0,20)
spatial = next(name for name,item in project['chart'].items() if item['style']['type'] == 'spatialCurve')
fig, _ = gallery(spatial, {'view':{'elev':10,'azim':30}})
assert fig.axes[1].elev == 10 and fig.axes[1].azim == 30
plt.close('all')
output.write_text('<svg xmlns="http://www.w3.org/2000/svg"><text>renderer settings checked</text></svg>')
`)
  const output = path.join(root, 'result.svg')
  await renderSvg(path.join(root, 'data.csv'), output, {}, path.join(root, 'check.py'), root)
  assert.match(await readFile(output, 'utf8'), /renderer settings checked/)
})
