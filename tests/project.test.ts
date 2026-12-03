import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadProject, selectDataset, updateChart, renderChart, type ChartProject } from '../src/chart/project.js';
import { openEditorRuntime } from '../src/chart/render.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'chart-test-'));
  await Promise.all(['dataset', 'outputs', 'scripts'].map(folder => mkdir(path.join(root, folder))));
  await writeFile(path.join(root, 'dataset/a.csv'), 'label,value\nfirst,2\nsecond,4\n');
  await writeFile(path.join(root, 'dataset/b.json'), '[{"label":"other","value":3}]');
  const makeItem = (data: string, output: string) => ({ path: data, outputs: output, style: { title: 'Original' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  const project: ChartProject = { version: 1, description: 'Test', currentDataset: 'a', chart: { a: makeItem('dataset/a.csv', 'outputs/a.svg'), b: makeItem('dataset/b.json', 'outputs/b.svg') } };
  const manifest = path.join(root, 'example.chart.json');
  await writeFile(manifest, JSON.stringify(project));
  return { root, project, manifest, save: () => writeFile(manifest, JSON.stringify(project)) };
}

test('loads CSV/JSON and persists selection without changing chart metadata', async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await loadProject(f.manifest)).dataset.rows[0], { label: 'first', value: '2' });
    const selected = await selectDataset(f.manifest, 'b');
    assert.equal(selected.dataset.rows[0]!.value, 3);
    assert.deepEqual(selected.project.chart, f.project.chart);
    assert.equal((await loadProject(f.manifest)).project.currentDataset, 'b');
  } finally { await rm(f.root, { recursive: true }); }
});

test('an SVG edit cannot replace a CSV modified outside the editor since it was opened', async () => {
  const f = await fixture();
  try {
    const original = await loadProject(f.manifest);
    const csv = path.join(f.root, 'dataset/a.csv');
    const externalEdit = 'label,value\nsecond,12\nfirst,2\n';
    await writeFile(csv, externalEdit);
    await assert.rejects(updateChart(f.manifest, 'a', {
      expectedUpdatedAt: original.project.chart.a!.updatedAt,
      expectedDataSha256: original.dataset.sha256,
      rows: [{ label: 'first', value: 5 }],
    }), /dataset changed on disk/);
    assert.equal(await readFile(csv, 'utf8'), externalEdit);
  } finally { await rm(f.root, { recursive: true }); }
});

test('rejects invalid references, missing inputs, duplicate outputs and reversed timestamps', async () => {
  const f = await fixture();
  try {
    f.project.currentDataset = 'missing'; await f.save();
    await assert.rejects(loadProject(f.manifest), /Unknown currentDataset/);
    f.project.currentDataset = 'a'; f.project.chart.a!.outputs = 'outputs/b.svg'; await f.save();
    await assert.rejects(loadProject(f.manifest), /Duplicate output/);
    f.project.chart.a!.outputs = 'outputs/a.svg'; f.project.chart.a!.updatedAt = '2025-01-01T00:00:00Z'; await f.save();
    await assert.rejects(loadProject(f.manifest), /precedes/);
    f.project.chart.a!.updatedAt = f.project.chart.a!.createdAt; f.project.chart.a!.path = 'dataset/missing.csv'; await f.save();
    await assert.rejects(loadProject(f.manifest), /ENOENT/);
  } finally { await rm(f.root, { recursive: true }); }
});

test('rejects symlink paths outside the project', async () => {
  const f = await fixture();
  const outside = await mkdtemp(path.join(os.tmpdir(), 'outside-chart-'));
  try {
    await symlink(outside, path.join(f.root, 'outputs/outside'));
    f.project.chart.a!.outputs = 'outputs/outside/a.svg'; await f.save();
    await assert.rejects(loadProject(f.manifest), /Symlink escapes/);
  } finally { await rm(f.root, { recursive: true }); await rm(outside, { recursive: true }); }
});

test('successful render edits only the selected chart and failed render preserves files', async () => {
  const f = await fixture();
  try {
    const first = await updateChart(f.manifest, 'a', { rows: [{ label: 'quoted, label', value: 7 }], style: { title: 'Changed' } });
    assert.match(first.svg, /<svg/);
    assert.equal(first.project.chart.a!.createdAt, f.project.chart.a!.createdAt);
    assert.notEqual(first.project.chart.a!.updatedAt, f.project.chart.a!.updatedAt);
    assert.deepEqual(first.project.chart.b, f.project.chart.b);
    const before = await Promise.all([f.manifest, path.join(f.root, 'dataset/a.csv'), path.join(f.root, 'outputs/a.svg')].map(file => readFile(file, 'utf8')));
    await assert.rejects(updateChart(f.manifest, 'a', { rows: [{ label: 'bad', value: 'invalid' }] }), /numbers/);
    const after = await Promise.all([f.manifest, path.join(f.root, 'dataset/a.csv'), path.join(f.root, 'outputs/a.svg')].map(file => readFile(file, 'utf8')));
    assert.deepEqual(after, before);
    const json = await updateChart(f.manifest, 'b', { rows: [{ label: 'JSON row', value: 8 }] });
    assert.equal(json.dataset.rows[0]!.value, 8);
  } finally { await rm(f.root, { recursive: true }); }
});

test('opening and switching only read scripts, while saving and redrawing run them', async () => {
  const f = await fixture();
  try {
    f.project.chart.a!.scripts = 'scripts/a.py';
    const script = `import argparse
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument("--data")
p.add_argument("--output")
p.add_argument("--style")
a=p.parse_args()
marker=Path("runs.txt")
marker.write_text(marker.read_text()+"run\\n" if marker.exists() else "run\\n")
Path(a.output).write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
`;
    await writeFile(path.join(f.root, 'scripts/a.py'), script); await f.save();
    await loadProject(f.manifest);
    await selectDataset(f.manifest, 'b');
    await selectDataset(f.manifest, 'a');
    await assert.rejects(readFile(path.join(f.root, 'runs.txt')), /ENOENT/);
    const saved = await updateChart(f.manifest, 'a', { style: { title: 'Saved title' } });
    assert.match(saved.svg, /<svg/);
    assert.equal(await readFile(path.join(f.root, 'runs.txt'), 'utf8'), 'run\n');
    await renderChart(f.manifest, 'a');
    assert.equal(await readFile(path.join(f.root, 'runs.txt'), 'utf8'), 'run\nrun\n');
    await Promise.all([updateChart(f.manifest, 'a', { style: { title: 'Latest' } }), selectDataset(f.manifest, 'b')]);
    const final = await loadProject(f.manifest);
    assert.equal(final.project.currentDataset, 'b');
    assert.equal(final.project.chart.a!.style.title, 'Latest');
  } finally { await rm(f.root, { recursive: true }); }
});

test('changing only export DPI preserves the SVG and data without rerunning the project script', async () => {
  const f = await fixture();
  try {
    f.project.chart.a!.scripts = 'scripts/a.py';
    await writeFile(path.join(f.root, 'scripts/a.py'), 'raise RuntimeError("Export settings ran the chart")');
    await writeFile(path.join(f.root, 'outputs/a.svg'), '<svg><!-- saved preview --></svg>');
    await f.save();
    const before = await loadProject(f.manifest);
    const after = await updateChart(f.manifest, 'a', { style: { export: { dpi: 300 } }, expectedUpdatedAt: before.project.chart.a!.updatedAt });
    assert.deepEqual(after.project.chart.a!.style, { title: 'Original', export: { dpi: 300 } });
    assert.notEqual(after.project.chart.a!.updatedAt, before.project.chart.a!.updatedAt);
    assert.equal(after.svg, before.svg);
    assert.deepEqual(after.dataset, before.dataset);
    await assert.rejects(updateChart(f.manifest, 'a', { style: { export: { dpi: -1 } } }), /positive number/);
    assert.deepEqual((await loadProject(f.manifest)).project, after.project);
  } finally { await rm(f.root, { recursive: true }); }
});

test('rejects a stale save after another editor updated the same chart', async () => {
  const f = await fixture();
  try {
    const updatedAt = f.project.chart.a!.updatedAt;
    await updateChart(f.manifest, 'a', { expectedUpdatedAt: updatedAt, style: { title: 'First editor' } });
    await assert.rejects(updateChart(f.manifest, 'a', { expectedUpdatedAt: updatedAt, style: { title: 'Stale editor' } }), /Stale chart update/);
    assert.equal((await loadProject(f.manifest)).project.chart.a!.style.title, 'First editor');
  } finally { await rm(f.root, { recursive: true }); }
});

test('preserves nested JSON metadata and unusual columns during scalar plot edits', async () => {
  const f = await fixture();
  try {
    const rows = JSON.parse('[{"label":"row","value":7,"metadata":{"tags":["RNA",null,{"ok":true}]},"__proto__":{"keep":true},"constructor":"literal","":"empty header JSON key"}]');
    await writeFile(path.join(f.root, 'dataset/b.json'), JSON.stringify(rows));
    f.project.chart.b!.style.y = 'value'; await f.save();
    const before = await loadProject(f.manifest);
    const saved = await updateChart(f.manifest, 'b', { rows, style: { title: 'Nested metadata' } });
    assert.deepEqual(saved.dataset.rows, rows);
    assert.deepEqual(JSON.parse(await readFile(path.join(f.root, 'dataset/b.json'), 'utf8')), rows);
    assert.equal(before.project.chart.a!.updatedAt, saved.project.chart.a!.updatedAt);
  } finally { await rm(f.root, { recursive: true }); }
});

test('separate Node hosts preserve concurrent edits to different charts', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const f = await fixture();
  try {
    const source = 'import argparse,time\np=argparse.ArgumentParser()\np.add_argument("--data")\np.add_argument("--output")\np.add_argument("--style")\na=p.parse_args()\ntime.sleep(0.3)\nopen(a.output,"w").write("<svg xmlns=\\\"http://www.w3.org/2000/svg\\\"></svg>")\n';
    await writeFile(path.join(f.root, 'scripts/shared.py'), source);
    f.project.chart.a!.scripts = 'scripts/shared.py';
    f.project.chart.b!.scripts = 'scripts/shared.py';
    await f.save();
    const module = new URL('../src/chart/project.ts', import.meta.url).href;
    const worker = (name: string, expected = '2026-01-01T00:00:00Z') => promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `import {updateChart} from ${JSON.stringify(module)}; await updateChart(${JSON.stringify(f.manifest)}, ${JSON.stringify(name)}, { expectedUpdatedAt: ${JSON.stringify(expected)}, style: {title:${JSON.stringify(name)}} });`]);
    await Promise.all([worker('a'), worker('b')]);
    const final = await loadProject(f.manifest);
    assert.equal(final.project.chart.a!.style.title, 'a');
    assert.equal(final.project.chart.b!.style.title, 'b');
    const simultaneous = await Promise.allSettled([worker('a', final.project.chart.a!.updatedAt), worker('a', final.project.chart.a!.updatedAt)]);
    assert.equal(simultaneous.filter(result => result.status === 'fulfilled').length, 1);
    const stale = simultaneous.find(result => result.status === 'rejected');
    assert.ok(stale && stale.status === 'rejected');
    assert.match(String(stale.reason), /Stale chart update/);
  } finally { await rm(f.root, { recursive: true }); }
});

test('Pyodide renders with no system Python and preserves project files when its cache is unavailable', async () => {
  const f = await fixture();
  const oldPath = process.env.PATH;
  const oldPython = process.env.CHART_PYTHON;
  try {
    process.env.PATH = '';
    process.env.CHART_PYTHON = path.join(f.root, 'missing-python');
    const rendered = await renderChart(f.manifest, 'a');
    assert.match(rendered.svg, /<svg/);
    assert.match(rendered.svg, /Original/);
    const files = [f.manifest, path.join(f.root, 'dataset/a.csv'), path.join(f.root, 'outputs/a.svg')];
    const before = await Promise.all(files.map(file => readFile(file, 'utf8')));
    const unavailableCache = path.join(f.root, 'cache-file');
    await writeFile(unavailableCache, 'not a directory');
    await assert.rejects(updateChart(f.manifest, 'a', { rows: [{ label: 'first', value: 9 }] }, {
      cacheDir: unavailableCache,
    }), /cache|EEXIST|ENOTDIR/i);
    assert.deepEqual(await Promise.all(files.map(file => readFile(file, 'utf8'))), before);
    assert.equal((await selectDataset(f.manifest, 'b')).dataset.rows[0]!.value, 3);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldPython === undefined) delete process.env.CHART_PYTHON; else process.env.CHART_PYTHON = oldPython;
    await rm(f.root, { recursive: true });
  }
});

test('Pyodide executes a failing script once and preserves the previous dataset and preview', async () => {
  const f = await fixture();
  try {
    const output = path.join(f.root, 'outputs/a.svg');
    await writeFile(output, '<svg><title>Existing preview</title></svg>');
    f.project.chart.a!.scripts = 'scripts/a.py';
    await writeFile(path.join(f.root, 'scripts/a.py'), String.raw`from pathlib import Path
marker = Path('attempts.txt')
marker.write_text(marker.read_text() + 'attempt\n' if marker.exists() else 'attempt\n')
raise ValueError('deliberate script failure')
`);
    await f.save();
    const files = [f.manifest, path.join(f.root, 'dataset/a.csv'), output];
    const before = await Promise.all(files.map(file => readFile(file, 'utf8')));
    await assert.rejects(updateChart(f.manifest, 'a', { rows: [{ label: 'first', value: 99 }] }), /deliberate script failure/);
    assert.equal(await readFile(path.join(f.root, 'attempts.txt'), 'utf8'), 'attempt\n');
    assert.deepEqual(await Promise.all(files.map(file => readFile(file, 'utf8'))), before);
  } finally { await rm(f.root, { recursive: true }); }
});

test('Pyodide preloads pandas for a helper module and reads sibling resources from a relocated project', async () => {
  const f = await fixture();
  try {
    f.project.chart.a!.scripts = 'scripts/a.py';
    await writeFile(path.join(f.root, 'scripts/labels.json'), '{"title":"Pandas sibling resource"}');
    await writeFile(path.join(f.root, 'scripts/helpers.py'), 'import pandas as pd\n\ndef read_table(filename):\n    return pd.read_csv(filename)\n\ndef total(values):\n    return sum(values)\n');
    await writeFile(path.join(f.root, 'scripts/a.py'), `import argparse, json
from pathlib import Path
import matplotlib.pyplot as plt
from helpers import read_table, total
p = argparse.ArgumentParser()
p.add_argument('--data')
p.add_argument('--output')
p.add_argument('--style')
a = p.parse_args()
frame = read_table(a.data)
fig, ax = plt.subplots()
ax.bar(frame['label'], frame['value'])
ax.set_title(json.loads(Path(__file__).with_name('labels.json').read_text())['title'])
assert total(frame['value']) == 6
plt.rcParams['svg.fonttype'] = 'none'
fig.savefig(a.output, format='svg')
`);
    await f.save();
    const result = await renderChart(f.manifest, 'a');
    assert.match(result.svg, /Pandas sibling resource/);
  } finally { await rm(f.root, { recursive: true }); }
});

test('consecutive redraws isolate Python state and reload changed helper modules', async () => {
  const f = await fixture();
  const runtime = await openEditorRuntime();
  try {
    f.project.chart.a!.scripts = 'scripts/a.py';
    const helper = path.join(f.root, 'scripts/helpers.py');
    await writeFile(helper, 'title = "First helper"\n');
    const originalHelper = await stat(helper);
    await writeFile(path.join(f.root, 'scripts/a.py'), `import argparse, builtins, json, sys, types
from pathlib import Path
import matplotlib
import matplotlib.pyplot as plt
from helpers import title
p = argparse.ArgumentParser()
p.add_argument('--data')
p.add_argument('--output')
p.add_argument('--style')
a = p.parse_args()
assert not hasattr(builtins, 'previous_chart')
assert 'previous_chart' not in sys.modules
assert matplotlib.rcParams['axes.facecolor'] != '#123456'
assert not plt.get_fignums()
assert title == json.loads(a.style)['title']
marker = Path('interpreter.txt')
marker.write_text(marker.read_text() + str(id(sys)) + '\\n' if marker.exists() else str(id(sys)) + '\\n')
builtins.previous_chart = True
sys.modules['previous_chart'] = types.ModuleType('previous_chart')
matplotlib.rcParams['axes.facecolor'] = '#123456'
plt.figure()
Path(a.output).write_text('<svg xmlns="http://www.w3.org/2000/svg"><title>' + title + '</title></svg>')
`);
    await f.save();
    await runtime.ready;
    const first = await updateChart(f.manifest, 'a', { style: { title: 'First helper' } }, { runtime });
    assert.match(first.svg, /First helper/);
    await writeFile(helper, 'title = "Other helper"\n');
    await utimes(helper, originalHelper.atime, originalHelper.mtime);
    const second = await updateChart(f.manifest, 'a', { style: { title: 'Other helper' } }, { runtime });
    assert.match(second.svg, /Other helper/);
    assert.equal((await loadProject(f.manifest)).svg, second.svg);
    const interpreters = (await readFile(path.join(f.root, 'interpreter.txt'), 'utf8')).trim().split('\n');
    assert.equal(interpreters.length, 2);
    assert.equal(interpreters[0], interpreters[1]);
    const before = await readFile(path.join(f.root, 'outputs/a.svg'), 'utf8');
    await assert.rejects(updateChart(f.manifest, 'a', { style: { title: 'Wrong helper' } }, { runtime }), /AssertionError/);
    assert.equal(await readFile(path.join(f.root, 'outputs/a.svg'), 'utf8'), before);
    const recovered = await updateChart(f.manifest, 'a', { style: { title: 'Other helper' } }, { runtime });
    assert.match(recovered.svg, /Other helper/);
    const other = await fixture();
    try {
      const switched = await renderChart(other.manifest, 'a', { runtime });
      assert.match(switched.svg, /Original/);
      await assert.rejects(readFile(path.join(other.root, 'interpreter.txt')), /ENOENT/);
    } finally { await rm(other.root, { recursive: true }); }
  } finally { await runtime.close(); await rm(f.root, { recursive: true }); }
});

test('closing an initializing editor lets another editor prepare the shared cache', { timeout: 25_000 }, async () => {
  const first = await openEditorRuntime();
  const closed = first.close();
  const second = await openEditorRuntime();
  try {
    await assert.rejects(first.ready, /closed/);
    await second.ready;
    await closed;
  } finally { await first.close(); await second.close(); }
});
