import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const runner = path.resolve('skills/generating-editable-charts/scripts/run.mjs');

test('SVG controls retain source rows after sorting, support style edits, and survive relocation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'svg-targets-'));
  try {
    await cp('examples', path.join(root, 'examples'), { recursive: true });
    await cp('skills/generating-editable-charts/scripts/render.py', path.join(root, 'render.py'));
    await writeFile(path.join(root, 'check.py'), String.raw`
import csv, hashlib, json, runpy, sys
from pathlib import Path
import xml.etree.ElementTree as ET
import matplotlib
import pandas
matplotlib.use('Agg')
from matplotlib.figure import Figure

root = Path.cwd()
result_path = Path(sys.argv[sys.argv.index('--output') + 1])
original_savefig = Figure.savefig
checked = []
relocated = root
for project in sorted((relocated / 'examples').glob('*/*.chart.json')):
    spec = json.loads(project.read_text())
    for name, item in spec['chart'].items():
        data = project.parent / item['path']
        rows = list(csv.DictReader(data.open(encoding='utf-8-sig', newline='')))
        output = project.parent / item['outputs']
        renderer = project.parent / item['scripts'] if item.get('scripts') else root / 'render.py'
        captured = []
        def savefig(figure, *args, **kwargs):
            captured.append(figure)
            return original_savefig(figure, *args, **kwargs)
        Figure.savefig = savefig
        sys.argv = [str(renderer), '--data', str(data), '--output', str(output), '--style', json.dumps(item['style'])]
        runpy.run_path(str(renderer), run_name='__main__')
        Figure.savefig = original_savefig
        svg = ET.parse(output).getroot()
        description = svg.find('.//{http://purl.org/dc/elements/1.1/}description')
        metadata = json.loads(description.text)
        assert metadata['dataSha256'] == hashlib.sha256(data.read_bytes()).hexdigest()
        targets = metadata['targets']
        ids = {element.get('id') for element in svg.iter()}
        assert set(targets) <= ids, (name, set(targets) - ids)
        assert targets['chart-title']['path'] == ['title']
        if project.stem == 'gallery.chart':
            for binding in targets.values():
                if binding['editor'] == 'value':
                    assert 0 <= binding['row'] < len(rows)
                    assert binding['column'] in rows[binding['row']]
            assert len(targets) > 1, name
            checked.append('gallery/' + name)
            continue
        assert targets['x-axis-title']['path'] == ['xlabel']
        assert targets['y-axis-title']['path'] == ['ylabel']
        values = [target for target in targets.values() if target['editor'] == 'value']
        assert values
        for target in values:
            assert 0 <= target['row'] < len(rows)
            assert target['column'] in rows[target['row']]
        editors = {target['editor'] for target in targets.values()}
        if name != 'heatmap':
            assert {'scale', 'seriesLabel', 'seriesColor'} <= editors
        else:
            assert {'paletteTitle', 'palette', 'categoryLabel'} <= editors
            assert svg.find(".//*[@id='cell-0']/{http://www.w3.org/2000/svg}path") is not None
        if name in ('rna', 'waterfall'):
            assert 'categoryLabel' in editors
            assert all(t['editor'] == 'seriesColor' for k, t in targets.items() if k.startswith('bar-'))
        if name == 'kinetics':
            for artist in captured[0].axes[0].lines:
                target = targets.get(artist.get_gid())
                if target and target['editor'] == 'value':
                    row = rows[target['row']]
                    assert artist.get_xdata()[0] == float(row['时间 (h)'])
                    assert artist.get_ydata()[0] == float(row['荧光强度 (AU)'])
            assert len(values) == len(rows)
        if name == 'heatmap':
            assert targets['chart-palette']['path'] == ['colormap']
            assert len(values) == len(rows)
        style = dict(item['style'], title='Updated from SVG')
        if name == 'heatmap':
            style['colormap'] = 'plasma'
        else:
            colors = [target.get('colorPath') or target.get('path') for target in targets.values() if target.get('colorPath') or target['editor'] == 'seriesColor']
            assert colors
            style['colors'] = {keys[1]: '#ee1133' for keys in colors}
        sys.argv = [str(renderer), '--data', str(data), '--output', str(output), '--style', json.dumps(style)]
        runpy.run_path(str(renderer), run_name='__main__')
        updated = output.read_text()
        assert 'Updated from SVG' in updated
        if name != 'heatmap':
            assert '#ee1133' in updated
        checked.append(name)
data = relocated / 'large.csv'
data.write_text('x,y\n' + ''.join(f'{index},{index * 2}\n' for index in range(1000)))
renderer = root / 'render.py'
for kind in ['scatter', 'line']:
    captured = []
    Figure.savefig = savefig
    sys.argv = [str(renderer), '--data', str(data), '--output', str(relocated / 'large.svg'), '--style', json.dumps({'type': kind, 'title': 'Large dataset'})]
    runpy.run_path(str(renderer), run_name='__main__')
    Figure.savefig = original_savefig
    axes = captured[0].axes[0]
    assert len(axes.lines) + len(axes.collections) <= 2, 'Large data must keep batch rendering'
result_path.write_text(json.dumps(checked))
`);
    const output = path.join(root, 'checked.json');
    await promisify(execFile)(process.execPath, [runner, path.join(root, 'check.py'), '--data', path.join(root, 'examples/science-demo/dataset/kinetics.csv'), '--output', output, '--style', '{}'], { cwd: root, maxBuffer: 4 * 1024 * 1024, timeout: 180_000 });
    const checked = JSON.parse(await readFile(output, 'utf8')) as string[];
    assert.deepEqual(checked.filter(name => !name.startsWith('gallery/')), ['rna', 'kinetics', 'heatmap', 'waterfall']);
    assert.deepEqual(checked.filter(name => name.startsWith('gallery/')).map(name => name.slice('gallery/'.length)), [
      'rna', 'kinetics', 'heatmap', 'fruit-weights', 'penguin-measurements', 'penguin-counts', 'performance',
      'resource-usage', 'scatter-legend', 'step-modes', 'fill-between', 'stacked-area', 'event-raster', 'stem-signal',
      'spiral-views', 'ripple-views', 'histogram-colorbar', 'harvest-heatmap', 'twin-peak-intensity',
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
