// src/host/index.ts
import { existsSync as existsSync3 } from "node:fs";
import { readFile as readFile5 } from "node:fs/promises";
import path3 from "node:path";
import { parse as parse2 } from "yaml";

// src/runtime.ts
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
function resolvePluginResources(config, packageUrl) {
  const packageRoot = realpathSync(fileURLToPath(packageUrl));
  const assetRoot = config.assetRoot ?? packageRoot.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  return { assetRoot };
}

// src/shared/protocol.ts
var PLUGIN_ID = "transo-editable-chart";
var ROUTES = {
  projects: "/api/transo-editable-chart/projects",
  project: "/api/transo-editable-chart/project",
  runtime: "/api/transo-editable-chart/runtime",
  warmup: "/api/transo-editable-chart/runtime/warmup",
  events: "/api/transo-editable-chart/events"
};

// src/chart/project.ts
import { constants, existsSync as existsSync2 } from "node:fs";
import { access, mkdir, mkdtemp, readFile as readFile2, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { createHash as createHash2, randomUUID } from "node:crypto";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import lockfile from "proper-lockfile";

// src/chart/render.ts
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath as fileURLToPath2, pathToFileURL } from "node:url";
function resolveBundledResource(file) {
  const candidate = ["../", "../../"].map((prefix) => fileURLToPath2(new URL(`${prefix}skills/generating-editable-charts/scripts/${file}`, import.meta.url))).find((path4) => existsSync(path4));
  if (!candidate) throw new Error(`Packaged chart resource was not found: ${file}`);
  return candidate;
}
function resource(file) {
  return resolveBundledResource(file);
}
async function loadRunner(path4 = resource("run.mjs")) {
  const url = pathToFileURL(path4);
  url.searchParams.set("revision", createHash("sha256").update(await readFile(path4)).digest("hex"));
  return import(url.href);
}
async function openEditorRuntime(options = {}, onFailure) {
  const runner = await loadRunner(options.runner);
  return runner.createEditorRuntime({ cacheDir: options.cacheDir, onFailure });
}
async function renderSvg(data, output, style, script, root, options = {}) {
  const runner = options.runtime ?? await loadRunner(options.runner);
  await runner.runScript({
    script: script ?? options.renderer ?? resource("render.py"),
    args: ["--data", data, "--output", output, "--style", JSON.stringify(style)],
    root,
    cacheDir: options.cacheDir
  });
}

// src/chart/project.ts
var schemaPaths = ["../../skills/generating-editable-charts/references/chart.schema.json", "../skills/generating-editable-charts/references/chart.schema.json"].map((relative2) => fileURLToPath3(new URL(relative2, import.meta.url)));
var schemaPath = schemaPaths.find((candidate) => existsSync2(candidate));
if (!schemaPath) throw new Error("Packaged chart schema was not found");
var schema = JSON.parse(await readFile2(schemaPath, "utf8"));
var ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
var validate = ajv.compile(schema);
var pending = /* @__PURE__ */ new Map();
async function projectPath(root, relative2) {
  const candidate = path.resolve(root, relative2);
  const inside = (location) => location.startsWith(`${root}${path.sep}`);
  if (!inside(candidate)) throw new Error(`Path escapes project: ${relative2}`);
  let ancestor = candidate;
  while (true) {
    try {
      const resolved = await realpath(ancestor);
      if (resolved !== root && !inside(resolved)) throw new Error(`Symlink escapes project: ${relative2}`);
      return path.join(resolved, path.relative(ancestor, candidate));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      ancestor = path.dirname(ancestor);
    }
  }
}
async function load(manifest) {
  const canonical = await realpath(manifest);
  const root = path.dirname(canonical);
  const project = JSON.parse(await readFile2(canonical, "utf8"));
  if (!validate(project)) throw new Error(`Invalid chart project: ${ajv.errorsText(validate.errors)}`);
  if (!Object.hasOwn(project.chart, project.currentDataset)) throw new Error(`Unknown currentDataset: ${project.currentDataset}`);
  const outputs = /* @__PURE__ */ new Set();
  for (const [name2, item] of Object.entries(project.chart)) {
    if (Date.parse(item.updatedAt) < Date.parse(item.createdAt)) throw new Error(`${name2}: updatedAt precedes createdAt`);
    for (const input of [item.path, item.scripts].filter((value) => value !== void 0)) {
      const resolved = await projectPath(root, input);
      await access(resolved, constants.R_OK);
      if (!(await stat(resolved)).isFile()) throw new Error(`${name2}: input is not a file: ${input}`);
    }
    const output = await projectPath(root, item.outputs);
    if (outputs.has(output)) throw new Error(`Duplicate output path: ${item.outputs}`);
    outputs.add(output);
  }
  return { manifest: canonical, root, project };
}
function chartItem(project, name2) {
  if (!Object.hasOwn(project.chart, name2)) throw new Error(`Unknown chart: ${name2}`);
  return project.chart[name2];
}
function validateRows(value) {
  if (!Array.isArray(value)) throw new Error("Dataset must be an array of row objects");
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Each dataset row must be an object");
  }
  JSON.stringify(value, (_key, cell) => {
    if (["undefined", "function", "symbol", "bigint"].includes(typeof cell)) throw new Error("Dataset cells must contain JSON values");
    if (typeof cell === "number" && !Number.isFinite(cell)) throw new Error("Dataset cells must contain finite numbers");
    return cell;
  });
}
async function table(root, item) {
  const bytes = await readFile2(await projectPath(root, item.path));
  const sha256 = createHash2("sha256").update(bytes).digest("hex");
  const text = bytes.toString("utf8");
  if (item.path.endsWith(".json")) {
    const rows = JSON.parse(text);
    validateRows(rows);
    return { sha256, columns: [...new Set(rows.flatMap((row) => Object.keys(row)))], rows };
  }
  const records = parse(text, { bom: true, skip_empty_lines: true });
  const columns = records.shift() ?? [];
  if (!columns.length || columns.some((column) => !column) || new Set(columns).size !== columns.length) throw new Error("CSV requires unique, nonempty column names");
  return { sha256, columns, rows: records.map((record) => {
    if (record.length !== columns.length) throw new Error("CSV row length does not match its header");
    return Object.fromEntries(columns.map((column, index) => [column, record[index]]));
  }) };
}
async function snapshot(loaded, selected) {
  const name2 = selected ?? loaded.project.currentDataset;
  const item = chartItem(loaded.project, name2);
  let svg = "";
  try {
    svg = await readFile2(await projectPath(loaded.root, item.outputs), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { manifestPath: loaded.manifest, project: loaded.project, dataset: { name: name2, ...await table(loaded.root, item) }, svg };
}
async function readDataset(manifest, name2) {
  return serialized(manifest, async () => snapshot(await load(manifest), name2));
}
async function serialized(manifest, operation) {
  const key = await realpath(manifest);
  const previous = pending.get(key) ?? Promise.resolve();
  const current = previous.catch(() => void 0).then(async () => {
    const release = await lockfile.lock(key, {
      realpath: false,
      stale: 12e4,
      update: 5e3,
      retries: { retries: 120, factor: 1, minTimeout: 500, maxTimeout: 500 }
    });
    try {
      return await operation();
    } finally {
      await release();
    }
  });
  pending.set(key, current);
  try {
    return await current;
  } finally {
    if (pending.get(key) === current) pending.delete(key);
  }
}
async function atomicWrite(destination, contents) {
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}
async function selectDataset(manifest, name2) {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    chartItem(loaded.project, name2);
    loaded.project.currentDataset = name2;
    await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}
`);
    return snapshot(loaded);
  });
}
async function updateChart(manifest, name2, update, options = {}) {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    const item = chartItem(loaded.project, name2);
    if (update.expectedUpdatedAt !== void 0 && update.expectedUpdatedAt !== item.updatedAt) throw new Error("Stale chart update. Reload the chart before saving your changes.");
    const dataPath = await projectPath(loaded.root, item.path);
    const output = await projectPath(loaded.root, item.outputs);
    const oldManifest = await readFile2(loaded.manifest);
    const oldData = await readFile2(dataPath);
    if (update.expectedDataSha256 !== void 0 && createHash2("sha256").update(oldData).digest("hex") !== update.expectedDataSha256) {
      throw new Error("Stale chart update. The dataset changed on disk. Reload before saving.");
    }
    if (update.rows === void 0 && update.style && Object.keys(update.style).length === 1 && Object.hasOwn(update.style, "export")) {
      const settings = update.style.export;
      if (!settings || typeof settings.dpi !== "number" || !Number.isFinite(settings.dpi) || settings.dpi <= 0) {
        throw new Error("PNG DPI must be a positive number.");
      }
      item.style = { ...item.style, export: settings };
      item.updatedAt = new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();
      await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}
`);
      return snapshot(loaded, name2);
    }
    let oldOutput;
    try {
      oldOutput = await readFile2(output);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const work = await mkdtemp(path.join(os.tmpdir(), "editable-chart-"));
    try {
      const stagingData = path.join(work, path.basename(dataPath));
      let data = oldData.toString("utf8");
      if (update.rows !== void 0) {
        validateRows(update.rows);
        const columns = update.rows.length ? [...new Set(update.rows.flatMap((row) => Object.keys(row)))] : (await table(loaded.root, item)).columns;
        if (item.path.endsWith(".csv") && update.rows.some((row) => Object.values(row).some((cell) => cell !== null && typeof cell === "object"))) throw new Error("CSV cells must be scalar values. Use JSON to preserve nested objects and arrays.");
        data = item.path.endsWith(".json") ? `${JSON.stringify(update.rows, null, 2)}
` : stringify(update.rows, { header: true, columns });
      }
      if (update.style !== void 0) {
        if (!update.style || typeof update.style !== "object" || Array.isArray(update.style)) throw new Error("Style must be an object");
        if (update.style.title !== void 0 && typeof update.style.title !== "string") throw new Error("Style title must be a string");
        item.style = { ...item.style, ...update.style };
      }
      const scriptToRun = item.scripts ? await projectPath(loaded.root, item.scripts) : void 0;
      const effectiveScriptPath = scriptToRun ?? options.renderer ?? resolveBundledResource("render.py");
      const cacheKey = options.cache ? await options.cache.computeKey({ scriptPath: effectiveScriptPath, dataText: data, style: item.style }).catch(() => void 0) : void 0;
      let svg = cacheKey !== void 0 && !options.bypassCache ? await options.cache?.get(cacheKey) : void 0;
      if (svg === void 0) {
        await writeFile(stagingData, data);
        const stagingSvg = path.join(work, "render.svg");
        await renderSvg(stagingData, stagingSvg, item.style, scriptToRun, loaded.root, options);
        svg = await readFile2(stagingSvg, "utf8");
        if (!svg.includes("<svg")) throw new Error("Renderer did not produce an SVG document");
        if (cacheKey !== void 0) {
          await options.cache?.set(cacheKey, svg);
        }
      }
      if (!svg.includes("<svg")) throw new Error("Renderer did not produce an SVG document");
      item.updatedAt = new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();
      await mkdir(path.dirname(output), { recursive: true });
      try {
        if (update.rows !== void 0) await atomicWrite(dataPath, data);
        await atomicWrite(output, svg);
        await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}
`);
      } catch (error) {
        await atomicWrite(dataPath, oldData);
        if (oldOutput) await atomicWrite(output, oldOutput);
        else await rm(output, { force: true });
        await atomicWrite(loaded.manifest, oldManifest);
        throw error;
      }
      return snapshot(loaded, name2);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}
async function renderChart(manifest, name2, options = {}) {
  return updateChart(manifest, name2, {}, { bypassCache: true, ...options });
}

// src/host/workspace.ts
import { watch } from "node:fs";
import { readdir, readFile as readFile3, realpath as realpath2, stat as stat2 } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
var MAX_DEPTH = 8;
var MAX_PROJECTS = 200;
var SELF_WRITE_TTL_MS = 2e3;
var WATCH_DEBOUNCE_MS = 150;
var IGNORED_DIRS = /* @__PURE__ */ new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "lib",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode"
]);
var WorkspaceError = class extends Error {
  code;
  status;
  constructor(code, message, status = 400) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
    this.status = status;
  }
};
function isChartManifestFile(filePath) {
  return filePath.toLowerCase().endsWith(".chart.json");
}
function toPosix(p) {
  return sep === "/" ? p : p.split(sep).join("/");
}
function isWithinRoot(rootReal, candidateReal) {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return candidateReal.startsWith(prefix);
}
function sanitizeRelativeInput(input) {
  const trimmed = input.trim().replaceAll("\\", "/");
  if (trimmed === "" || trimmed.includes("\0")) {
    throw new WorkspaceError("invalid-path", "Project path is required.", 400);
  }
  const stripped = trimmed.replace(/^\/+/u, "");
  if (stripped === "" || stripped === "." || stripped === "..") {
    throw new WorkspaceError("invalid-path", "Invalid project path.", 400);
  }
  return stripped;
}
var ChartWorkspaceManager = class {
  selfWrites = /* @__PURE__ */ new Map();
  watches = /* @__PURE__ */ new Map();
  allowedRoots;
  constructor(options = {}) {
    this.allowedRoots = options.projectRoots;
  }
  /** Record a write initiated by this plugin so FSEvents echoes are suppressed briefly. */
  recordSelfWrite(manifestAbsPath) {
    const dir = dirname(manifestAbsPath);
    this.selfWrites.set(dir, Date.now() + SELF_WRITE_TTL_MS);
    this.pruneSelfWrites();
  }
  isSelfWriteSuppressed(absOrDirPath) {
    const now = Date.now();
    for (const [dir, expiresAt] of this.selfWrites) {
      if (now > expiresAt) {
        this.selfWrites.delete(dir);
        continue;
      }
      if (isWithinRoot(dir, absOrDirPath)) return true;
    }
    return false;
  }
  pruneSelfWrites() {
    const now = Date.now();
    for (const [dir, expiresAt] of this.selfWrites) {
      if (now > expiresAt) this.selfWrites.delete(dir);
    }
  }
  async resolveRoot(workspaceRoot) {
    if (workspaceRoot.trim() === "") {
      throw new WorkspaceError("no-workspace", "Session has no workspace directory.", 404);
    }
    try {
      const rootReal = await realpath2(workspaceRoot);
      const info = await stat2(rootReal);
      if (!info.isDirectory()) {
        throw new WorkspaceError("not-directory", "Workspace root is not a directory.", 400);
      }
      return rootReal;
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError("workspace-unavailable", `Workspace directory is not accessible: ${workspaceRoot}`, 404);
    }
  }
  /** Resolve a workspace-relative or absolute `*.chart.json` path strictly inside the session workspace. */
  async resolveProjectPath(workspaceRoot, rawPath) {
    const rootReal = await this.resolveRoot(workspaceRoot);
    const trimmed = rawPath.trim();
    if (trimmed === "" || trimmed.includes("\0") || !isChartManifestFile(trimmed)) {
      throw new WorkspaceError("invalid-project", "Choose a *.chart.json project.", 400);
    }
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootReal, sanitizeRelativeInput(trimmed));
    if (!isAbsolute(trimmed) && !isWithinRoot(rootReal, candidate)) {
      throw new WorkspaceError("outside-workspace", "Project is outside the current workspace.", 403);
    }
    let absReal;
    try {
      absReal = await realpath2(candidate);
    } catch {
      throw new WorkspaceError("not-found", `Chart project not found: ${trimmed}`, 404);
    }
    if (!isWithinRoot(rootReal, absReal)) {
      throw new WorkspaceError("outside-workspace", "Project is outside the current workspace.", 403);
    }
    if (this.allowedRoots !== void 0 && this.allowedRoots.length > 0) {
      const resolvedRoots = await Promise.all(
        this.allowedRoots.map((root) => realpath2(root).catch(() => resolve(root)))
      );
      if (!resolvedRoots.some((root) => isWithinRoot(root, absReal))) {
        throw new WorkspaceError("outside-roots", "Project is outside the configured project roots.", 403);
      }
    }
    const info = await stat2(absReal);
    if (!info.isFile()) {
      throw new WorkspaceError("not-file", `Path is not a regular file: ${trimmed}`, 400);
    }
    const relPosix = toPosix(relative(rootReal, absReal));
    return { rootReal, absReal, relPosix };
  }
  /** Scan the session workspace for all `*.chart.json` manifests, newest first. */
  async listProjects(workspaceRoot) {
    const rootReal = await this.resolveRoot(workspaceRoot);
    const projects = [];
    let truncated = false;
    const walk = async (dir, depth) => {
      if (depth > MAX_DEPTH || truncated) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (truncated) return;
        if (entry.name.startsWith(".") && entry.isDirectory()) continue;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          await walk(join(dir, entry.name), depth + 1);
          continue;
        }
        if (!entry.isFile() || !isChartManifestFile(entry.name)) continue;
        const full = join(dir, entry.name);
        let info;
        try {
          info = await stat2(full);
        } catch {
          continue;
        }
        let datasetCount = 0;
        let currentDataset = "";
        try {
          const parsed = JSON.parse(await readFile3(full, "utf8"));
          if (parsed.chart && typeof parsed.chart === "object" && !Array.isArray(parsed.chart)) {
            datasetCount = Object.keys(parsed.chart).length;
          }
          if (typeof parsed.currentDataset === "string") {
            currentDataset = parsed.currentDataset;
          }
        } catch {
        }
        const relPosix = toPosix(relative(rootReal, full));
        const dirPosix = dirname(relPosix);
        projects.push({
          path: relPosix,
          name: basename(entry.name, ".chart.json"),
          directory: dirPosix === "." ? "" : dirPosix,
          mtimeMs: info.mtimeMs,
          datasetCount,
          currentDataset
        });
        if (projects.length >= MAX_PROJECTS) {
          truncated = true;
          return;
        }
      }
    };
    await walk(rootReal, 0);
    projects.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
    return { workspaceRoot: rootReal, projects, truncated };
  }
  /** Subscribe to workspace chart project changes with self-write suppression. */
  async subscribe(workspaceRoot, listener) {
    const rootReal = await this.resolveRoot(workspaceRoot);
    let entry = this.watches.get(rootReal);
    if (entry === void 0) {
      entry = {
        watcher: null,
        subscribers: /* @__PURE__ */ new Set(),
        pendingChangedDirs: /* @__PURE__ */ new Set(),
        pendingTree: false,
        timer: void 0
      };
      this.watches.set(rootReal, entry);
      this.startWatcher(rootReal, entry);
    }
    entry.subscribers.add(listener);
    return {
      workspaceRoot: rootReal,
      unsubscribe: () => {
        const current = this.watches.get(rootReal);
        if (current === void 0) return;
        current.subscribers.delete(listener);
        if (current.subscribers.size === 0) {
          if (current.timer !== void 0) clearTimeout(current.timer);
          current.watcher?.close();
          this.watches.delete(rootReal);
        }
      }
    };
  }
  startWatcher(rootReal, entry) {
    const flush = async () => {
      entry.timer = void 0;
      const treeChanged = entry.pendingTree;
      const changedDirs = [...entry.pendingChangedDirs];
      entry.pendingTree = false;
      entry.pendingChangedDirs.clear();
      if (treeChanged) {
        for (const sub of entry.subscribers) sub({ type: "tree-changed" });
      }
      if (changedDirs.length === 0) return;
      const notified = /* @__PURE__ */ new Set();
      let listed;
      try {
        listed = await this.listProjects(rootReal);
      } catch {
        return;
      }
      for (const project of listed.projects) {
        const projectDir = project.directory === "" ? rootReal : join(rootReal, project.directory);
        const matches = changedDirs.some(
          (changedDir) => isWithinRoot(projectDir, changedDir) || isWithinRoot(changedDir, projectDir)
        );
        if (matches && !notified.has(project.path)) {
          notified.add(project.path);
          for (const sub of entry.subscribers) {
            sub({ type: "project-changed", path: project.path });
          }
        }
      }
    };
    try {
      entry.watcher = watch(rootReal, { recursive: true }, (_eventType, filename) => {
        if (typeof filename !== "string" || filename === "") return;
        const parts = filename.split(/[\\/]+/u);
        if (parts.some((part) => IGNORED_DIRS.has(part) || part.startsWith(".") && part !== ".")) return;
        if (!/\.(?:chart\.json|svg|csv|json|py)$/iu.test(filename)) return;
        if (filename.endsWith(".tmp")) return;
        const absPath = resolve(rootReal, filename);
        if (this.isSelfWriteSuppressed(absPath)) return;
        if (isChartManifestFile(filename)) {
          entry.pendingTree = true;
        }
        entry.pendingChangedDirs.add(dirname(absPath));
        if (entry.timer !== void 0) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          void flush();
        }, WATCH_DEBOUNCE_MS);
      });
      entry.watcher.on("error", () => {
        entry.watcher?.close();
        entry.watcher = null;
      });
    } catch {
      entry.watcher = null;
    }
  }
  dispose() {
    for (const entry of this.watches.values()) {
      if (entry.timer !== void 0) clearTimeout(entry.timer);
      entry.watcher?.close();
      entry.subscribers.clear();
    }
    this.watches.clear();
    this.selfWrites.clear();
  }
};

// src/host/routes.ts
var SSE_HEARTBEAT_MS = 15e3;
var encoder = new TextEncoder();
function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "cache-control": "no-store" } });
}
function errorResponse(error) {
  if (error instanceof WorkspaceError) {
    return json(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message
        }
      },
      error.status
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("Stale chart update")) {
    return json({ ok: false, error: { code: "conflict", message } }, 409);
  }
  return json({ ok: false, error: { code: "chart-error", message } }, 400);
}
function queryParam(request, name2) {
  const url = new URL(request.url, "http://localhost");
  return url.searchParams.get(name2)?.trim() ?? "";
}
function sseResponse(requestSignal, pluginSignal, initialEvent, subscribe) {
  const combined = AbortSignal.any([requestSignal, pluginSignal]);
  let cleanup;
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let heartbeat;
      const close = () => {
        if (closed) return;
        closed = true;
        if (heartbeat !== void 0) clearInterval(heartbeat);
        cleanup?.();
        try {
          controller.close();
        } catch {
        }
      };
      const send = (event) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}

`));
        } catch {
          close();
        }
      };
      if (combined.aborted) {
        close();
        return;
      }
      combined.addEventListener("abort", close, { once: true });
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          close();
        }
      }, SSE_HEARTBEAT_MS);
      heartbeat.unref();
      send(initialEvent);
      cleanup = subscribe(send);
    },
    cancel() {
      cleanup?.();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive"
    }
  });
}
function registerRoutes(connection, deps) {
  const disposers = [];
  const requireWorkspace = async (sessionId) => {
    if (sessionId === "") {
      throw new WorkspaceError("missing-session", "sessionId is required.", 400);
    }
    const root = await deps.resolveWorkspaceRoot(sessionId);
    if (root === void 0 || root.trim() === "") {
      throw new WorkspaceError("no-workspace", "No workspace directory is bound to this session.", 404);
    }
    return root;
  };
  const mount = (routePath, methods, handler) => {
    disposers.push(
      connection.fetch.register({
        path: routePath,
        methods,
        requestBody: "buffered",
        fetch: async (request) => {
          try {
            return await handler(request);
          } catch (error) {
            return errorResponse(error);
          }
        }
      })
    );
  };
  mount(ROUTES.projects, ["GET"], async (request) => {
    const workspaceRoot = await requireWorkspace(queryParam(request, "sessionId"));
    const data = await deps.workspace.listProjects(workspaceRoot);
    return json({ ok: true, data });
  });
  mount(ROUTES.runtime, ["GET"], async () => {
    return json({ ok: true, data: deps.runtime.status() });
  });
  mount(ROUTES.warmup, ["POST"], async (request) => {
    let body = {};
    try {
      const text = await request.text();
      if (text.trim() !== "") {
        body = JSON.parse(text);
      }
    } catch {
      throw new WorkspaceError("invalid-json", "Request body must be valid JSON.", 400);
    }
    let status;
    if (body.restart === true) {
      if (body.wait === true) {
        status = await deps.runtime.restart();
      } else {
        void deps.runtime.restart().catch(() => void 0);
        status = deps.runtime.status();
      }
    } else if (body.wait === true) {
      await deps.runtime.warmup();
      status = deps.runtime.status();
    } else {
      void deps.runtime.warmup().catch(() => void 0);
      status = deps.runtime.status();
    }
    return json({ ok: true, data: status });
  });
  mount(ROUTES.project, ["POST"], async (request) => {
    let body;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Expected a JSON object.");
      }
      body = parsed;
    } catch {
      throw new WorkspaceError("invalid-json", "Request body must be valid JSON.", 400);
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const rawProjectPath = typeof body.projectPath === "string" ? body.projectPath.trim() : "";
    const workspaceRoot = await requireWorkspace(sessionId);
    const { absReal, relPosix } = await deps.workspace.resolveProjectPath(workspaceRoot, rawProjectPath);
    let snapshot2;
    switch (body.action) {
      case "load":
        snapshot2 = await readDataset(absReal);
        break;
      case "read": {
        if (typeof body.dataset !== "string" || body.dataset.trim() === "") {
          throw new WorkspaceError("invalid-body", "Dataset name is required.", 400);
        }
        snapshot2 = await readDataset(absReal, body.dataset);
        break;
      }
      case "select": {
        if (typeof body.dataset !== "string" || body.dataset.trim() === "") {
          throw new WorkspaceError("invalid-body", "Dataset name is required.", 400);
        }
        deps.workspace.recordSelfWrite(absReal);
        snapshot2 = await selectDataset(absReal, body.dataset);
        deps.workspace.recordSelfWrite(absReal);
        break;
      }
      case "save": {
        if (typeof body.dataset !== "string" || body.dataset.trim() === "") {
          throw new WorkspaceError("invalid-body", "Dataset name is required.", 400);
        }
        if (typeof body.expectedUpdatedAt !== "string") {
          throw new WorkspaceError("invalid-body", "The chart version is required. Reload the project before saving.", 400);
        }
        if (body.rows !== void 0 && (!Array.isArray(body.rows) || body.rows.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) {
          throw new WorkspaceError("invalid-body", "Rows must be an array of objects.", 400);
        }
        if (body.style !== void 0 && (!body.style || typeof body.style !== "object" || Array.isArray(body.style))) {
          throw new WorkspaceError("invalid-body", "Style must be an object.", 400);
        }
        if (body.expectedDataSha256 !== void 0 && typeof body.expectedDataSha256 !== "string") {
          throw new WorkspaceError("invalid-body", "Invalid dataset revision.", 400);
        }
        const dataset = body.dataset;
        const update = {
          expectedUpdatedAt: body.expectedUpdatedAt,
          expectedDataSha256: body.expectedDataSha256,
          rows: body.rows,
          style: body.style
        };
        deps.workspace.recordSelfWrite(absReal);
        snapshot2 = await deps.runtime.runWithRuntime(
          (options) => updateChart(absReal, dataset, update, options),
          { useCache: true }
        );
        deps.workspace.recordSelfWrite(absReal);
        break;
      }
      case "render": {
        if (typeof body.dataset !== "string" || body.dataset.trim() === "") {
          throw new WorkspaceError("invalid-body", "Dataset name is required.", 400);
        }
        const dataset = body.dataset;
        deps.workspace.recordSelfWrite(absReal);
        snapshot2 = await deps.runtime.runWithRuntime(
          (options) => renderChart(absReal, dataset, options),
          { useCache: false }
        );
        deps.workspace.recordSelfWrite(absReal);
        break;
      }
      default:
        throw new WorkspaceError("invalid-action", "Unknown chart operation.", 400);
    }
    return json({
      ok: true,
      data: {
        ...snapshot2,
        relativePath: relPosix,
        runtime: deps.runtime.status()
      }
    });
  });
  mount(ROUTES.events, ["GET"], async (request) => {
    const workspaceRoot = await requireWorkspace(queryParam(request, "sessionId"));
    const listeners = /* @__PURE__ */ new Set();
    const workspaceSub = await deps.workspace.subscribe(workspaceRoot, (event) => {
      for (const listener of listeners) listener(event);
    });
    const runtimeUnsub = deps.runtime.subscribe((runtime) => {
      const event = { type: "runtime-status", runtime };
      for (const listener of listeners) listener(event);
    });
    if (deps.runtime.status().state === "idle") {
      void deps.runtime.warmup().catch(() => void 0);
    }
    return sseResponse(
      request.signal,
      deps.signal,
      { type: "hello", workspaceRoot: workspaceSub.workspaceRoot, runtime: deps.runtime.status() },
      (send) => {
        listeners.add(send);
        return () => {
          listeners.delete(send);
          workspaceSub.unsubscribe();
          runtimeUnsub();
        };
      }
    );
  });
  return () => {
    for (const dispose of disposers) {
      void Promise.resolve(dispose()).catch(() => void 0);
    }
  };
}

// src/host/render-cache.ts
import { createHash as createHash3, randomUUID as randomUUID2 } from "node:crypto";
import { mkdir as mkdir2, readdir as readdir2, readFile as readFile4, rename as rename2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { homedir } from "node:os";
import path2 from "node:path";
var CACHE_SCHEMA_VERSION = "svg-cache-v1";
var DEFAULT_MAX_ENTRIES = 120;
var DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
function defaultCacheBaseDir() {
  if (process.platform === "win32") {
    return path2.join(process.env.LOCALAPPDATA ?? path2.join(homedir(), "AppData", "Local"), "Transo", "editable-charts");
  }
  if (process.platform === "darwin") {
    return path2.join(homedir(), "Library", "Caches", "Transo", "editable-charts");
  }
  return path2.join(process.env.XDG_CACHE_HOME ?? path2.join(homedir(), ".cache"), "transo", "editable-charts");
}
function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== void 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}
async function fingerprintScriptDirectory(scriptPath) {
  const hash = createHash3("sha256");
  const mainSource = await readFile4(scriptPath);
  hash.update("main:");
  hash.update(mainSource);
  hash.update("\0");
  const dir = path2.dirname(scriptPath);
  const mainBase = path2.basename(scriptPath);
  try {
    const entries = await readdir2(dir, { withFileTypes: true });
    const siblings = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".py") && entry.name !== mainBase).map((entry) => entry.name).sort();
    for (const name2 of siblings) {
      try {
        const bytes = await readFile4(path2.join(dir, name2));
        hash.update(`helper:${name2}:`);
        hash.update(bytes);
        hash.update("\0");
      } catch {
      }
    }
  } catch {
  }
  return hash.digest("hex");
}
var ChartRenderCache = class {
  memory = /* @__PURE__ */ new Map();
  maxEntries;
  maxBytes;
  diskDir;
  totalBytes = 0;
  memoryHits = 0;
  diskHits = 0;
  misses = 0;
  constructor(options = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const persist = options.persistToDisk ?? true;
    if (persist) {
      const base = options.cacheDir ?? process.env.CHART_CACHE_DIR ?? defaultCacheBaseDir();
      this.diskDir = path2.join(path2.resolve(base), CACHE_SCHEMA_VERSION);
    }
  }
  async computeKey(input) {
    const scriptFingerprint = await fingerprintScriptDirectory(input.scriptPath);
    const hash = createHash3("sha256");
    hash.update(CACHE_SCHEMA_VERSION);
    hash.update("\0");
    hash.update(scriptFingerprint);
    hash.update("\0");
    hash.update(input.dataText, "utf8");
    hash.update("\0");
    hash.update(canonicalJson(input.style), "utf8");
    return hash.digest("hex");
  }
  async get(key) {
    const inMemory = this.memory.get(key);
    if (inMemory !== void 0) {
      this.memory.delete(key);
      this.memory.set(key, inMemory);
      this.memoryHits += 1;
      return inMemory.svg;
    }
    if (this.diskDir !== void 0) {
      const filePath = path2.join(this.diskDir, `${key}.svg`);
      try {
        const svg = await readFile4(filePath, "utf8");
        if (svg.includes("<svg")) {
          this.putMemory(key, svg);
          this.diskHits += 1;
          return svg;
        }
      } catch {
      }
    }
    this.misses += 1;
    return void 0;
  }
  async set(key, svg) {
    if (!svg.includes("<svg")) return;
    this.putMemory(key, svg);
    if (this.diskDir !== void 0) {
      try {
        await mkdir2(this.diskDir, { recursive: true });
        const destination = path2.join(this.diskDir, `${key}.svg`);
        const temp = `${destination}.${randomUUID2()}.tmp`;
        try {
          await writeFile2(temp, svg, "utf8");
          await rename2(temp, destination);
        } finally {
          await rm2(temp, { force: true }).catch(() => void 0);
        }
      } catch {
      }
    }
  }
  clear() {
    this.memory.clear();
    this.totalBytes = 0;
  }
  stats() {
    return {
      entries: this.memory.size,
      maxEntries: this.maxEntries,
      memoryHits: this.memoryHits,
      diskHits: this.diskHits,
      misses: this.misses
    };
  }
  putMemory(key, svg) {
    const bytes = Buffer.byteLength(svg, "utf8");
    if (bytes > this.maxBytes) return;
    const existing = this.memory.get(key);
    if (existing !== void 0) {
      this.totalBytes -= existing.bytes;
      this.memory.delete(key);
    }
    while (this.memory.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey === void 0) break;
      const oldest = this.memory.get(oldestKey);
      if (oldest !== void 0) this.totalBytes -= oldest.bytes;
      this.memory.delete(oldestKey);
    }
    this.memory.set(key, { svg, bytes });
    this.totalBytes += bytes;
  }
};

// src/host/runtime-manager.ts
var ChartRuntimeManager = class {
  constructor(options = {}) {
    this.options = options;
    this.enableRenderCache = options.enableRenderCache ?? true;
    this.cache = new ChartRenderCache({
      cacheDir: options.cacheDir,
      ...options.renderCache
    });
  }
  cache;
  enableRenderCache;
  listeners = /* @__PURE__ */ new Set();
  runtime;
  warming;
  state = "idle";
  errorMessage;
  startedAt;
  readyAt;
  rendersCompleted = 0;
  closed = false;
  status() {
    return {
      state: this.state,
      resident: true,
      ...this.errorMessage === void 0 ? {} : { error: this.errorMessage },
      ...this.startedAt === void 0 ? {} : { startedAt: this.startedAt },
      ...this.readyAt === void 0 ? {} : { readyAt: this.readyAt },
      rendersCompleted: this.rendersCompleted,
      cache: this.cache.stats()
    };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit() {
    const snapshot2 = this.status();
    for (const listener of this.listeners) {
      try {
        listener(snapshot2);
      } catch {
      }
    }
  }
  /**
   * Ensure the resident Python worker is initialized (or currently warming up).
   * Safe to call repeatedly; concurrent callers share the same warmup promise.
   */
  warmup() {
    if (this.closed) {
      return Promise.reject(new Error("Chart runtime manager is closed."));
    }
    if (this.runtime !== void 0 && this.state === "ready") {
      return Promise.resolve(this.runtime);
    }
    if (this.warming !== void 0) {
      return this.warming;
    }
    this.state = "warming";
    this.errorMessage = void 0;
    this.startedAt = Date.now();
    this.readyAt = void 0;
    this.emit();
    let boot;
    boot = (async () => {
      let instance;
      try {
        instance = await openEditorRuntime(this.options, (failure) => {
          if (this.runtime === instance) {
            this.runtime = void 0;
          }
          if (!this.closed && this.state !== "error") {
            this.state = "error";
            this.errorMessage = failure instanceof Error ? failure.message : String(failure);
            this.emit();
          }
        });
        if (this.closed) {
          await instance.close();
          throw new Error("Chart runtime manager is closed.");
        }
        this.runtime = instance;
        await instance.ready;
        if (this.closed) {
          await instance.close();
          throw new Error("Chart runtime manager is closed.");
        }
        this.state = "ready";
        this.readyAt = Date.now();
        this.errorMessage = void 0;
        this.emit();
        return instance;
      } catch (error) {
        if (instance !== void 0) {
          void Promise.resolve(instance.close()).catch(() => void 0);
        }
        if (this.runtime === instance) {
          this.runtime = void 0;
        }
        if (!this.closed) {
          this.state = "error";
          this.errorMessage = error instanceof Error ? error.message : String(error);
          this.emit();
        }
        throw error;
      } finally {
        if (this.warming === boot) {
          this.warming = void 0;
        }
      }
    })();
    this.warming = boot;
    boot.catch(() => void 0);
    return boot;
  }
  /** Force-restart the resident Python worker (for explicit Retry actions). */
  async restart() {
    const previous = this.runtime;
    this.runtime = void 0;
    this.warming = void 0;
    if (previous !== void 0) {
      await Promise.resolve(previous.close()).catch(() => void 0);
    }
    await this.warmup();
    return this.status();
  }
  /**
   * Execute a chart render/save operation using the resident Python worker and SVG cache.
   * When `useCache` is true (default for `save`), cache hits return immediately without
   * waiting for or executing Python. Explicit `render` sets `useCache: false` to force redraw.
   */
  async runWithRuntime(operation, opts = {}) {
    if (this.closed) {
      throw new Error("Chart runtime manager is closed.");
    }
    const useCache = (opts.useCache ?? true) && this.enableRenderCache;
    const lazyResidentRuntime = {
      get ready() {
        return manager.warmup().then(() => void 0);
      },
      runScript: async (scriptOptions) => {
        const active = await this.warmup();
        await active.runScript(scriptOptions);
        this.rendersCompleted += 1;
      },
      close: () => void 0
    };
    const manager = this;
    try {
      return await operation({
        ...this.options,
        runtime: lazyResidentRuntime,
        cache: this.enableRenderCache ? this.cache : void 0,
        bypassCache: !useCache
      });
    } finally {
      this.emit();
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    const active = this.runtime;
    this.runtime = void 0;
    this.warming = void 0;
    if (active !== void 0) {
      await Promise.resolve(active.close()).catch(() => void 0);
    }
    this.listeners.clear();
  }
};

// src/host/index.ts
var name = PLUGIN_ID;
async function resolveSessionWorkspaceRoot(ctx, sessionId) {
  const sessions = ctx.get?.("sessions");
  const liveCwd = sessions?.get?.(sessionId)?.header?.cwd;
  if (typeof liveCwd === "string" && liveCwd.trim() !== "") {
    return liveCwd;
  }
  const persistence = ctx.get?.("sessionPersistence");
  if (typeof persistence?.stat === "function") {
    const stored = await persistence.stat(sessionId).catch(() => void 0);
    const storedCwd = stored?.header?.cwd;
    if (typeof storedCwd === "string" && storedCwd.trim() !== "") {
      return storedCwd;
    }
  }
  const registry = ctx.get?.("workspaceRegistry") ?? ctx.workspaceRegistry;
  const matched = registry?.list?.().find((item) => item.sessionIds.includes(sessionId));
  if (typeof matched?.path === "string" && matched.path.trim() !== "") {
    return matched.path;
  }
  const sandboxPolicy = ctx.get?.("sandboxPolicy");
  if (typeof sandboxPolicy?.workspaceRoot === "string" && sandboxPolicy.workspaceRoot.trim() !== "") {
    return sandboxPolicy.workspaceRoot;
  }
  return void 0;
}
function apply(ctx, config = {}) {
  const logger = ctx.logger?.(PLUGIN_ID);
  const lifetime = new AbortController();
  const packageRootUrl = ["../", "../../"].map((prefix) => new URL(prefix, import.meta.url)).find((candidate) => existsSync3(new URL("skills/generating-editable-charts/SKILL.md", candidate))) ?? new URL("../", import.meta.url);
  const { assetRoot } = resolvePluginResources(config, packageRootUrl);
  const workspace = new ChartWorkspaceManager({ projectRoots: config.projectRoots });
  const runtime = new ChartRuntimeManager({
    runner: path3.join(assetRoot, "skills/generating-editable-charts/scripts/run.mjs"),
    renderer: path3.join(assetRoot, "skills/generating-editable-charts/scripts/render.py"),
    cacheDir: config.cacheDir
  });
  if (config.autoWarmup !== false) {
    void runtime.warmup().catch((error) => {
      logger?.warn("%s resident Python warmup deferred: %s", PLUGIN_ID, error instanceof Error ? error.message : String(error));
    });
  }
  ctx.inject(["connection"], (connCtx) => {
    const connection = connCtx.get?.("connection") ?? connCtx.connection;
    if (connection === void 0 || typeof connection.fetch?.register !== "function") return;
    connCtx.effect(
      () => registerRoutes(connection, {
        workspace,
        runtime,
        resolveWorkspaceRoot: (sessionId) => resolveSessionWorkspaceRoot(ctx, sessionId),
        signal: lifetime.signal
      }),
      `${PLUGIN_ID}: fetch routes`
    );
  });
  ctx.inject(["skills"], async (skillCtx) => {
    const skills = skillCtx.get?.("skills") ?? skillCtx.skills;
    if (skills === void 0 || typeof skills.register !== "function") return;
    const skillDir = path3.join(assetRoot, "skills/generating-editable-charts");
    const skillPath = path3.join(skillDir, "SKILL.md");
    const document = await readFile5(skillPath, "utf8");
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(document);
    if (!match) throw new Error("Bundled chart Skill has no YAML frontmatter");
    const metadata = parse2(match[1]);
    skillCtx.effect(
      () => skills.register({
        name: metadata.name,
        description: metadata.description,
        content: match[2],
        source: "bundled",
        path: skillPath,
        resourceBase: { kind: "directory", path: skillDir },
        invocation: { modelInvocable: true, userInvocable: true }
      }),
      `${PLUGIN_ID}: skill`
    );
  });
  ctx.effect(() => () => {
    lifetime.abort();
    workspace.dispose();
    void runtime.close();
  }, `${PLUGIN_ID}: dispose`);
  logger?.info("%s host mounted (resident Python enabled)", PLUGIN_ID);
}
export {
  apply,
  name
};
