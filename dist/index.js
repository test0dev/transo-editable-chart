// src/index.ts
import { readFile as readFile3 } from "node:fs/promises";
import path2 from "node:path";
import { parse as parse2 } from "yaml";

// src/web/api.ts
import { readdir, realpath as realpath2, stat as stat2 } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

// src/web/editor-connections.ts
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { dirname } from "node:path";

// src/chart/render.ts
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
function resource(file) {
  const candidate = ["../", "../../"].map((prefix) => fileURLToPath(new URL(`${prefix}skills/generating-editable-charts/scripts/${file}`, import.meta.url))).find((path3) => existsSync(path3));
  if (!candidate) throw new Error(`Packaged chart resource was not found: ${file}`);
  return candidate;
}
async function loadRunner(path3 = resource("run.mjs")) {
  const url = pathToFileURL(path3);
  url.searchParams.set("revision", createHash("sha256").update(await readFile(path3)).digest("hex"));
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

// src/web/editor-connections.ts
var EditorConnections = class {
  constructor(options) {
    this.options = options;
  }
  pages = /* @__PURE__ */ new Map();
  closed = false;
  open(project, runtimeId, res) {
    if (this.closed) throw new Error("Chart editor is shutting down.");
    if (res.destroyed) return;
    const id = runtimeId ?? randomUUID();
    const previous = this.pages.get(id);
    if (previous && previous.project !== project) throw new Error("This editor belongs to another project.");
    previous?.response.end();
    let timer;
    const watcher = watch(dirname(project), { recursive: true }, (_, file) => {
      if (file && !/\.(?:chart\.json|svg|csv|json)$/i.test(file)) return;
      clearTimeout(timer);
      timer = setTimeout(() => res.write("data: changed\n\n"), 120);
    });
    const page = { project, response: res, edits: 0 };
    this.pages.set(id, page);
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 2e4);
    heartbeat.unref();
    res.once("close", () => {
      clearInterval(heartbeat);
      clearTimeout(timer);
      watcher.close();
      if (this.pages.get(id) === page) this.pages.delete(id);
      if (!page.edits) void page.runtime?.close();
    });
    watcher.on("error", () => res.end());
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write(": connected\n\n");
    if (runtimeId) void this.prepare(page);
  }
  async prepare(page) {
    const res = page.response;
    const fail = (error) => {
      if (res.destroyed || res.writableEnded) return;
      const message = error instanceof Error ? error.message : String(error);
      res.end(`event: runtime-error
data: ${JSON.stringify({ error: message })}

`);
    };
    try {
      const runtime = await openEditorRuntime(this.options, fail);
      page.runtime = runtime;
      if (res.destroyed || res.writableEnded) {
        void runtime.close();
        return;
      }
      await runtime.ready;
      if (!res.destroyed && !res.writableEnded) res.write("event: runtime-ready\ndata: {}\n\n");
    } catch (error) {
      fail(error);
    }
  }
  async render(project, id, edit) {
    if (id === void 0) return edit(this.options);
    const page = typeof id === "string" && this.pages.get(id);
    if (!page || page.project !== project || !page.runtime || page.response.writableEnded) {
      throw new Error("The chart editor is disconnected. Reopen the project and retry.");
    }
    ++page.edits;
    try {
      return await edit({ ...this.options, runtime: page.runtime });
    } finally {
      if (--page.edits === 0 && (page.response.destroyed || page.response.writableEnded)) void page.runtime.close();
    }
  }
  close() {
    this.closed = true;
    for (const { response } of this.pages.values()) response.end();
  }
};

// src/chart/project.ts
import { constants, existsSync as existsSync2 } from "node:fs";
import { access, mkdir, mkdtemp, readFile as readFile2, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { createHash as createHash2, randomUUID as randomUUID2 } from "node:crypto";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import lockfile from "proper-lockfile";
var schemaPaths = ["../../skills/generating-editable-charts/references/chart.schema.json", "../skills/generating-editable-charts/references/chart.schema.json"].map((relative2) => fileURLToPath2(new URL(relative2, import.meta.url)));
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
  for (const [name, item] of Object.entries(project.chart)) {
    if (Date.parse(item.updatedAt) < Date.parse(item.createdAt)) throw new Error(`${name}: updatedAt precedes createdAt`);
    for (const input of [item.path, item.scripts].filter((value) => value !== void 0)) {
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
function chartItem(project, name) {
  if (!Object.hasOwn(project.chart, name)) throw new Error(`Unknown chart: ${name}`);
  return project.chart[name];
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
  const name = selected ?? loaded.project.currentDataset;
  const item = chartItem(loaded.project, name);
  let svg = "";
  try {
    svg = await readFile2(await projectPath(loaded.root, item.outputs), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { manifestPath: loaded.manifest, project: loaded.project, dataset: { name, ...await table(loaded.root, item) }, svg };
}
async function readDataset(manifest, name) {
  return serialized(manifest, async () => snapshot(await load(manifest), name));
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
  const temporary = `${destination}.${randomUUID2()}.tmp`;
  try {
    await writeFile(temporary, contents);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}
async function selectDataset(manifest, name) {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    chartItem(loaded.project, name);
    loaded.project.currentDataset = name;
    await atomicWrite(loaded.manifest, `${JSON.stringify(loaded.project, null, 2)}
`);
    return snapshot(loaded);
  });
}
async function updateChart(manifest, name, update, options = {}) {
  return serialized(manifest, async () => {
    const loaded = await load(manifest);
    const item = chartItem(loaded.project, name);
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
      return snapshot(loaded, name);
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
      await writeFile(stagingData, data);
      const stagingSvg = path.join(work, "render.svg");
      await renderSvg(stagingData, stagingSvg, item.style, item.scripts ? await projectPath(loaded.root, item.scripts) : void 0, loaded.root, options);
      const svg = await readFile2(stagingSvg, "utf8");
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
      return snapshot(loaded, name);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}
async function renderChart(manifest, name, options = {}) {
  return updateChart(manifest, name, {}, options);
}

// src/web/api.ts
function respond(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}
function contains(root, path3) {
  const remainder = relative(root, path3);
  return remainder === "" || !isAbsolute(remainder) && remainder !== ".." && !remainder.startsWith(`..${sep}`);
}
function checkOrigin(req) {
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) throw new Error("Cross-origin requests are not allowed.");
  if (req.headers["sec-fetch-site"] === "cross-site") throw new Error("Cross-site requests are not allowed.");
}
async function readBody(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("Expected application/json.");
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > 8 * 1024 * 1024) throw new Error("Request exceeds the 8 MB limit.");
    parts.push(part);
  }
  const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON object.");
  return body;
}
function createChartApi(options) {
  const editors = new EditorConnections(options);
  async function allowedPath(input, workspaceRoot) {
    if (typeof input !== "string" || !input.endsWith(".chart.json")) throw new Error("Choose a *.chart.json project.");
    const path3 = await realpath2(input);
    if (workspaceRoot && !contains(await realpath2(workspaceRoot), path3)) {
      throw new Error("Project is outside the current workspace.");
    }
    if (workspaceRoot && options.roots === void 0) return path3;
    const roots = await Promise.all((options.roots ?? []).map((root) => realpath2(root)));
    if (!roots.some((root) => contains(root, path3))) throw new Error("Project is outside the configured project roots.");
    return path3;
  }
  async function projects(workspaceRoot) {
    const result = [];
    async function walk(directory, depth) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const path3 = resolve(directory, entry.name);
        if (entry.isFile() && entry.name.endsWith(".chart.json")) {
          result.push({ name: basename(entry.name, ".chart.json"), path: await allowedPath(path3, workspaceRoot) });
        } else if (entry.isDirectory() && depth > 0) await walk(path3, depth - 1);
      }
    }
    for (const root of options.catalogRoots ?? options.roots ?? []) {
      if ((await stat2(root)).isFile()) result.push({ name: basename(root, ".chart.json"), path: await allowedPath(root, workspaceRoot) });
      else await walk(root, 1);
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }
  async function handle(req, res, workspaceRoot = options.workspaceRoot) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = url.pathname;
    if (!["/api/project", "/api/projects", "/api/events"].includes(route)) return false;
    try {
      checkOrigin(req);
      if (route === "/api/events" && req.method === "GET") {
        const project = await allowedPath(url.searchParams.get("project"), workspaceRoot);
        editors.open(project, url.searchParams.get("runtimeId"), res);
        return true;
      }
      if (route === "/api/projects" && req.method === "GET") {
        respond(res, 200, { projects: await projects(workspaceRoot) });
        return true;
      }
      if (route !== "/api/project" || req.method !== "POST") {
        respond(res, 405, { error: "Method not allowed." });
        return true;
      }
      const body = await readBody(req);
      const projectPath2 = await allowedPath(body.projectPath, workspaceRoot);
      let snapshot2;
      switch (body.action) {
        case "load":
          snapshot2 = await readDataset(projectPath2);
          break;
        case "read": {
          if (typeof body.dataset !== "string") throw new Error("Dataset name is required.");
          snapshot2 = await readDataset(projectPath2, body.dataset);
          break;
        }
        case "select": {
          if (typeof body.dataset !== "string") throw new Error("Dataset name is required.");
          snapshot2 = await selectDataset(projectPath2, body.dataset);
          break;
        }
        case "save": {
          if (typeof body.dataset !== "string") throw new Error("Dataset name is required.");
          if (typeof body.expectedUpdatedAt !== "string") throw new Error("The chart version is required. Reload the project before saving.");
          if (body.rows !== void 0 && (!Array.isArray(body.rows) || body.rows.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) throw new Error("Rows must be an array of objects.");
          if (body.style !== void 0 && (!body.style || typeof body.style !== "object" || Array.isArray(body.style))) throw new Error("Style must be an object.");
          if (body.expectedDataSha256 !== void 0 && typeof body.expectedDataSha256 !== "string") throw new Error("Invalid dataset revision.");
          const dataset = body.dataset;
          const update = {
            expectedUpdatedAt: body.expectedUpdatedAt,
            expectedDataSha256: body.expectedDataSha256,
            rows: body.rows,
            style: body.style
          };
          snapshot2 = await editors.render(projectPath2, body.runtimeId, (options2) => updateChart(projectPath2, dataset, update, options2));
          break;
        }
        case "render": {
          if (typeof body.dataset !== "string") throw new Error("Dataset name is required.");
          const dataset = body.dataset;
          snapshot2 = await editors.render(projectPath2, body.runtimeId, (options2) => renderChart(projectPath2, dataset, options2));
          break;
        }
        default:
          throw new Error("Unknown chart operation.");
      }
      respond(res, 200, snapshot2);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      respond(res, message.includes("Stale chart update") ? 409 : 400, { error: message });
    }
    return true;
  }
  return Object.assign(handle, { close: () => editors.close() });
}

// src/runtime.ts
import { realpathSync } from "node:fs";
import { fileURLToPath as fileURLToPath3 } from "node:url";
function resolvePluginResources(config, packageUrl) {
  const packageRoot = realpathSync(fileURLToPath3(packageUrl));
  const assetRoot = config.assetRoot ?? packageRoot.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  return { assetRoot };
}

// src/index.ts
var BASE = "/generating-editable-charts";
var inject = ["webServer", "workspaceRegistry"];
function apply(ctx, config = {}) {
  const { assetRoot } = resolvePluginResources(config, new URL("../", import.meta.url));
  const api = createChartApi({
    roots: config.projectRoots,
    catalogRoots: [],
    runner: path2.join(assetRoot, "skills/generating-editable-charts/scripts/run.mjs"),
    renderer: path2.join(assetRoot, "skills/generating-editable-charts/scripts/render.py")
  });
  ctx.effect(() => api.close, "editable-charts editor connections");
  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: BASE,
    async handler(req, res) {
      const original = req.url;
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === BASE) {
          res.writeHead(302, { Location: `${BASE}/${url.search}` });
          res.end();
          return;
        }
        const route = url.pathname.slice(BASE.length + 1);
        const scoped = /^session\/([^/]+)\/(.*)$/.exec(route);
        const relative2 = scoped?.[2] ?? route;
        if (relative2.startsWith("api/")) {
          const sessionId = scoped && decodeURIComponent(scoped[1]);
          const workspace = sessionId && ctx.workspaceRegistry.list().find((item) => item.sessionIds.includes(sessionId));
          if (!workspace) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Open the chart from its workspace." }));
            return;
          }
          req.url = `/${relative2}${url.search}`;
          if (await api(req, res, workspace.path)) return;
          res.writeHead(404).end();
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405).end();
          return;
        }
        const webRoot = path2.join(assetRoot, "dist/web");
        const asset = path2.resolve(webRoot, decodeURIComponent(relative2 || "index.html"));
        if (!asset.startsWith(`${webRoot}${path2.sep}`)) {
          res.writeHead(403).end();
          return;
        }
        const content = await readFile3(asset);
        const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
        res.writeHead(200, {
          "Content-Type": `${types[path2.extname(asset)] ?? "application/octet-stream"}; charset=utf-8`,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff"
        });
        res.end(req.method === "HEAD" ? void 0 : content);
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      } finally {
        req.url = original;
      }
    }
  }), "editable-charts HTTP routes");
  ctx.inject(["skills"], async (scope) => {
    const skillDir = path2.join(assetRoot, "skills/generating-editable-charts");
    const skillPath = path2.join(skillDir, "SKILL.md");
    const document = await readFile3(skillPath, "utf8");
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(document);
    if (!match) throw new Error("Bundled chart Skill has no YAML frontmatter");
    const metadata = parse2(match[1]);
    scope.effect(() => scope.skills.register({
      name: metadata.name,
      description: metadata.description,
      content: match[2],
      source: "bundled",
      path: skillPath,
      resourceBase: { kind: "directory", path: skillDir },
      invocation: { modelInvocable: true, userInvocable: true }
    }), "generating-editable-charts Skill");
  });
}
export {
  apply,
  inject
};
