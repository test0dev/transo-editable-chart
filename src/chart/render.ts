import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RenderCacheLike } from '../host/render-cache.ts';

interface ScriptOptions {
  script: string;
  args: string[];
  root: string;
  cacheDir?: string;
}

interface ScriptRunner {
  runScript(options: ScriptOptions): Promise<void>;
}

export interface EditorRuntime extends ScriptRunner {
  ready: Promise<void>;
  close(): void | Promise<unknown>;
}

export interface RenderOptions {
  renderer?: string;
  runner?: string;
  cacheDir?: string;
  runtime?: EditorRuntime;
  cache?: RenderCacheLike;
  bypassCache?: boolean;
}

export function resolveBundledResource(file: string): string {
  const candidate = ['../', '../../'].map(prefix =>
    fileURLToPath(new URL(`${prefix}skills/generating-editable-charts/scripts/${file}`, import.meta.url))).find(path => existsSync(path));
  if (!candidate) throw new Error(`Packaged chart resource was not found: ${file}`);
  return candidate;
}

function resource(file: string): string {
  return resolveBundledResource(file);
}

async function loadRunner(path = resource('run.mjs')): Promise<ScriptRunner & {
  createEditorRuntime(options: { cacheDir?: string; onFailure?: (error: Error) => void }): EditorRuntime;
}> {
  // Match the parent module to the worker revision currently on disk.
  const url = pathToFileURL(path);
  url.searchParams.set('revision', createHash('sha256').update(await readFile(path)).digest('hex'));
  return import(url.href);
}

/** Start the interpreter owned by one open chart editor. */
export async function openEditorRuntime(options: RenderOptions = {}, onFailure?: (error: Error) => void): Promise<EditorRuntime> {
  const runner = await loadRunner(options.runner);
  return runner.createEditorRuntime({ cacheDir: options.cacheDir, onFailure });
}

/** Render the project script with Pyodide into the caller's staging path. */
export async function renderSvg(data: string, output: string, style: Record<string, unknown>, script: string | undefined, root: string, options: RenderOptions = {}): Promise<void> {
  const runner = options.runtime ?? await loadRunner(options.runner);
  await runner.runScript({
    script: script ?? options.renderer ?? resource('render.py'),
    args: ['--data', data, '--output', output, '--style', JSON.stringify(style)],
    root,
    cacheDir: options.cacheDir,
  });
}
