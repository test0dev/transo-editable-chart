import { constants, existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import lockfile from 'proper-lockfile';
import { renderSvg, resolveBundledResource, type RenderOptions } from './render.js';

export type Row = Record<string, unknown>;
export interface ChartItem {
  path: string;
  scripts?: string;
  outputs: string;
  style: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export interface ChartProject {
  version: 1;
  description: string;
  currentDataset: string;
  chart: Record<string, ChartItem>;
}
export interface Snapshot {
  manifestPath: string;
  project: ChartProject;
  dataset: { name: string; columns: string[]; rows: Row[]; sha256: string };
  svg: string;
}
export interface ChartUpdate {
  expectedUpdatedAt?: string;
  expectedDataSha256?: string;
  rows?: Row[];
  style?: Record<string, unknown>;
}

const schemaPaths = ['../../skills/generating-editable-charts/references/chart.schema.json', '../skills/generating-editable-charts/references/chart.schema.json'].map(relative => fileURLToPath(new URL(relative, import.meta.url)));
const schemaPath = schemaPaths.find(candidate => existsSync(candidate));
if (!schemaPath) throw new Error('Packaged chart schema was not found');
const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile<ChartProject>(schema);
const pending = new Map<string, Promise<unknown>>();

/** Resolve a path within the project, including existing symlink ancestors. */
async function projectPath(root: string, relative: string): Promise<string> {
  const candidate = path.resolve(root, relative);
  const inside = (location: string) => location.startsWith(`${root}${path.sep}`);
  if (!inside(candidate)) throw new Error(`Path escapes project: ${relative}`);
  let ancestor = candidate;
  while (true) {
    try {
      const resolved = await realpath(ancestor);
      if (resolved !== root && !inside(resolved)) throw new Error(`Symlink escapes project: ${relative}`);
      return path.join(resolved, path.relative(ancestor, candidate));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      ancestor = path.dirname(ancestor);
    }
  }
}


async function load(manifest: string): Promise<{ manifest: string; root: string; project: ChartProject }> {
  const canonical = await realpath(manifest);
  const root = path.dirname(canonical);
  const project: unknown = JSON.parse(await readFile(canonical, 'utf8'));
  if (!validate(project)) throw new Error(`Invalid chart project: ${ajv.errorsText(validate.errors)}`);
  if (!Object.hasOwn(project.chart, project.currentDataset)) throw new Error(`Unknown currentDataset: ${project.currentDataset}`);
  const outputs = new Set<string>();
  for (const [name, item] of Object.entries(project.chart)) {
    if (Date.parse(item.updatedAt) < Date.parse(item.createdAt)) throw new Error(`${name}: updatedAt precedes createdAt`);
    for (const input of [item.path, item.scripts].filter((value): value is string => value !== undefined)) {
      const resolved = await projectPath(root, input);
      await access(resolved, constants.R_OK);
      if (!(await stat(resolved)).isFile()) throw new Error(`${name}: input is not a file: ${input}`);
    }
    const output = await projectPath(root, item.outputs);
    if (outputs.has(output)) throw new Error(`Duplicate output path: ${item.outputs}`);
    outputs.add(output);
  }
  return { manifest: canonical, root, project };
}

function chartItem(project: ChartProject, name: string): ChartItem {
  if (!Object.hasOwn(project.chart, name)) throw new Error(`Unknown chart: ${name}`);
  return project.chart[name]!;
}

function validateRows(value: unknown): asserts value is Row[] {
  if (!Array.isArray(value)) throw new Error('Dataset must be an array of row objects');
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Each dataset row must be an object');
  }
  JSON.stringify(value, (_key, cell: unknown) => {
    if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof cell)) throw new Error('Dataset cells must contain JSON values');
    if (typeof cell === 'number' && !Number.isFinite(cell)) throw new Error('Dataset cells must contain finite numbers');
    return cell;
  });
}

async function table(root: string, item: ChartItem): Promise<Omit<Snapshot['dataset'], 'name'>> {
  const bytes = await readFile(await projectPath(root, item.path));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const text = bytes.toString('utf8');
  if (item.path.endsWith('.json')) {
    const rows: unknown = JSON.parse(text);
    validateRows(rows);
    return { sha256, columns: [...new Set(rows.flatMap(row => Object.keys(row)))], rows };
  }
  const records = parse(text, { bom: true, skip_empty_lines: true }) as string[][];
  const columns = records.shift() ?? [];
  if (!columns.length || columns.some(column => !column) || new Set(columns).size !== columns.length) throw new Error('CSV requires unique, nonempty column names');
  return { sha256, columns, rows: records.map(record => {
    if (record.length !== columns.length) throw new Error('CSV row length does not match its header');
    return Object.fromEntries(columns.map((column, index) => [column, record[index]!]));
  }) };
}

async function snapshot(loaded: Awaited<ReturnType<typeof load>>, selected?: string): Promise<Snapshot> {
  const name = selected ?? loaded.project.currentDataset;
  const item = chartItem(loaded.project, name);
  let svg = '';
  try { svg = await readFile(await projectPath(loaded.root, item.outputs), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return { manifestPath: loaded.manifest, project: loaded.project, dataset: { name, ...await table(loaded.root, item) }, svg };
}

/** Read and validate a project without executing project code. */
export async function loadProject(manifest: string): Promise<Snapshot> { return serialized(manifest, async () => snapshot(await load(manifest))); }

/** Read a selected chart's table and existing preview. */
export async function readDataset(manifest: string, name?: string): Promise<Snapshot> { return serialized(manifest, async () => snapshot(await load(manifest), name)); }

async function serialized<T>(manifest: string, operation: () => Promise<T>): Promise<T> {
  const key = await realpath(manifest);
  const previous = pending.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    const release = await lockfile.lock(key, {
      realpath: false,
      stale: 120_000,
      update: 5_000,
      retries: { retries: 120, factor: 1, minTimeout: 500, maxTimeout: 500 },
    });
    try { return await operation(); }
    finally { await release(); }
  });
  pending.set(key, current);
  try { return await current; }
  finally { if (pending.get(key) === current) pending.delete(key); }
}

async function atomicWrite(destination: string, contents: string | Buffer): Promise<void> {
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, contents); await rename(temporary, destination); }
  finally { await rm(temporary, { force: true }); }
}

/** Persist the selected chart while preserving each chart's timestamps. */
export async function selectDataset(manifest: string, name: string): Promise<Snapshot> {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    chartItem(loaded.project, name);
    loaded.project.currentDataset = name;
    await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}\n`);
    return snapshot(loaded);
  });
}

/** Save a chart's data/style and preview together after a successful staged render. */
export async function updateChart(manifest: string, name: string, update: ChartUpdate, options: RenderOptions = {}): Promise<Snapshot> {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    const item = chartItem(loaded.project, name);
    if (update.expectedUpdatedAt !== undefined && update.expectedUpdatedAt !== item.updatedAt) throw new Error('Stale chart update. Reload the chart before saving your changes.');
    const dataPath = await projectPath(loaded.root, item.path);
    const output = await projectPath(loaded.root, item.outputs);
    const oldManifest = await readFile(loaded.manifest);
    const oldData = await readFile(dataPath);
    if (update.expectedDataSha256 !== undefined && createHash('sha256').update(oldData).digest('hex') !== update.expectedDataSha256) {
      throw new Error('Stale chart update. The dataset changed on disk. Reload before saving.');
    }
    // PNG resolution belongs to the download. Updating it leaves the saved SVG usable
    // even for an older project whose plotting script cannot currently be run.
    if (update.rows === undefined && update.style && Object.keys(update.style).length === 1 && Object.hasOwn(update.style, 'export')) {
      const settings = update.style.export as { dpi?: unknown } | null;
      if (!settings || typeof settings.dpi !== 'number' || !Number.isFinite(settings.dpi) || settings.dpi <= 0) {
        throw new Error('PNG DPI must be a positive number.');
      }
      item.style = { ...item.style, export: settings };
      item.updatedAt = new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();
      await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}\n`);
      return snapshot(loaded, name);
    }
    let oldOutput: Buffer | undefined;
    try { oldOutput = await readFile(output); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const work = await mkdtemp(path.join(os.tmpdir(), 'editable-chart-'));
    try {
      const stagingData = path.join(work, path.basename(dataPath));
      let data = oldData.toString('utf8');
      if (update.rows !== undefined) {
        validateRows(update.rows);
        const columns = update.rows.length ? [...new Set(update.rows.flatMap(row => Object.keys(row)))] : (await table(loaded.root, item)).columns;
        if (item.path.endsWith('.csv') && update.rows.some(row => Object.values(row).some(cell => cell !== null && typeof cell === 'object'))) throw new Error('CSV cells must be scalar values. Use JSON to preserve nested objects and arrays.');
        data = item.path.endsWith('.json') ? `${JSON.stringify(update.rows, null, 2)}\n` : stringify(update.rows, { header: true, columns });
      }
      if (update.style !== undefined) {
        if (!update.style || typeof update.style !== 'object' || Array.isArray(update.style)) throw new Error('Style must be an object');
        if (update.style.title !== undefined && typeof update.style.title !== 'string') throw new Error('Style title must be a string');
        item.style = { ...item.style, ...update.style };
      }
      const scriptToRun = item.scripts ? await projectPath(loaded.root, item.scripts) : undefined;
      const effectiveScriptPath = scriptToRun ?? options.renderer ?? resolveBundledResource('render.py');
      const cacheKey = options.cache
        ? await options.cache.computeKey({ scriptPath: effectiveScriptPath, dataText: data, style: item.style }).catch(() => undefined)
        : undefined;
      let svg = (cacheKey !== undefined && !options.bypassCache)
        ? await options.cache?.get(cacheKey)
        : undefined;
      if (svg === undefined) {
        await writeFile(stagingData, data);
        const stagingSvg = path.join(work, 'render.svg');
        await renderSvg(stagingData, stagingSvg, item.style, scriptToRun, loaded.root, options);
        svg = await readFile(stagingSvg, 'utf8');
        if (!svg.includes('<svg')) throw new Error('Renderer did not produce an SVG document');
        if (cacheKey !== undefined) {
          await options.cache?.set(cacheKey, svg);
        }
      }
      if (!svg.includes('<svg')) throw new Error('Renderer did not produce an SVG document');
      item.updatedAt = new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();
      await mkdir(path.dirname(output), { recursive: true });
      try {
        if (update.rows !== undefined) await atomicWrite(dataPath, data);
        await atomicWrite(output, svg);
        await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}\n`);
      } catch (error) {
        await atomicWrite(dataPath, oldData);
        if (oldOutput) await atomicWrite(output, oldOutput); else await rm(output, { force: true });
        await atomicWrite(loaded.manifest, oldManifest);
        throw error;
      }
      return snapshot(loaded, name);
    } finally { await rm(work, { recursive: true, force: true }); }
  });
}

/** Regenerate a single chart preview (bypasses SVG render cache by default). */
export async function renderChart(manifest: string, name: string, options: RenderOptions = {}): Promise<Snapshot> {
  return updateChart(manifest, name, {}, { bypassCache: true, ...options });
}
