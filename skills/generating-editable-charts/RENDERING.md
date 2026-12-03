# Rendering a chart

The project root is the directory containing the manifest. The v1 `scripts` field is an optional string such as `scripts/heatmap.py`. From the project root, pass the project's script, data, output path and JSON style to the Skill's Node.js runner. Create the output directory first. Replace the Skill location below with its actual installed path.

```sh
node /path/to/skill/scripts/run.mjs scripts/heatmap.py --data dataset/heatmap.csv --output outputs/heatmap.svg --style '{"title":"Gene expression"}'
```

The working directory is the project root. Select Matplotlib's `Agg` backend before importing pyplot. Load the data and style arguments on each invocation, save to the supplied output using `format="svg"`, close the figure, and exit nonzero with an actionable error if rendering fails. Use column names from the actual input. Avoid absolute paths embedded in scripts.

The chart package installs the runner's JavaScript dependencies with `npm ci`. If you distribute only this Skill directory, install its dependencies there once with `npm install --prefix /path/to/skill --no-save --package-lock=false proper-lockfile@4.1.2 ws@8.23.1`. Initial generation and editor redraws use this same runner. On first use, it downloads the pinned Pyodide runtime, Python standard library, Matplotlib, pandas and their dependencies into the per-user cache. Each command-line invocation runs once in a fresh interpreter and exits after rendering. The editor shows a loading state while it initializes Pyodide and imports Matplotlib and pandas, then enables the chart workspace. It keeps that interpreter ready while the project page remains open, including during idle periods, and releases it when the page closes or leaves the project. Each redraw rereads the project script and data. Matplotlib and pandas are available when imported by a project helper module. Store helper modules and input assets with the project. Import any other supported packages directly in the entry script so the runner can prepare them. Cache directories are separated by runtime version and shared across projects and process restarts. Set `CHART_CACHE_DIR` to select a writable cache directory. To render offline, prepare the runtime and script dependencies by running the script once while online. The editor also initializes its interpreter when opening an existing SVG or data table, using cached files when available.

## Bundled renderer

For supported defaults, copy the bundled `scripts/render.py` to the new project as `scripts/<chart>.py`. Run that copy with the arguments above and reference it in the manifest. For a v1 manifest that omits `scripts`, the plugin runs this same bundled script when the chart needs redrawing. The renderer uses `style.type`, defaulting to `line`. Supported defaults are `line`, `bar`, `barh`, `scatter`, `heatmap`, `hist`, `pie`, `boxplot`, `violinplot`, `step`, `stem`, and `area`. Set `style.x` and `style.y` to the desired column names (`y` can be an array of columns). Without explicit mappings, the first column provides x and all later columns provide y; set explicit mappings when some later columns contain text. Set `title`, `xlabel`, `ylabel`, `colors`, or `colormap` as needed. For grouped series, a pivot, or a specialized Matplotlib type, provide a custom script so the mapping is explicit.

All chart types Matplotlib can render to SVG can be delivered through a custom Python script. This includes line, scatter, bar, distributions, error bars, heatmaps, contours, vector fields, polar plots, and 3D figures. For 3D plots the SVG is a rendered view of the selected camera angle. Read the [Matplotlib plot types](https://matplotlib.org/stable/plot_types/index.html) and [gallery](https://matplotlib.org/stable/gallery/index.html) for APIs appropriate to the requested figure. Check availability in the installed Matplotlib version. Use a custom script for types outside the bundled renderer's defaults.

## Default presentation and settings

Use the renderer's defaults for the first figure unless the user asks for specific styling. When updating an existing project, preserve its saved values and fall back to defaults for missing fields. A natural-language request can go directly to generation. The default canvas for new custom scripts is 7.8 × 4.1 inches with a 10-point DejaVu Sans base font. PNG export defaults to 150 DPI. The editor derives PNG pixel dimensions from the rendered SVG's physical canvas size multiplied by the selected DPI.

Read optional nested fields from the supplied `style` argument on every render. Use the following field names for parameters the script actually supports.

| Style fields | Rendering behavior |
| --- | --- |
| `figure.width`, `figure.height` | Figure size in inches, passed to `figsize` or `set_size_inches` |
| `figure.fontFamily`, `figure.fontSize` | Font family and base font size in points, including consistently scaled titles and annotations |
| `line.width`, `line.style`, `line.marker` | Line width in points, Matplotlib linestyle, and marker |
| `grid.visible`, `legend.visible` | Boolean switches applied to the grid and legend |
| `bar.width`, `bins` | Bar width and histogram bin count or `"auto"`, for applicable plots |
| `heatmap.min`, `heatmap.max` | Color normalization limits, with `null` selecting automatic limits |
| `view.elev`, `view.azim` | 3D camera elevation and azimuth in degrees |
| `export.dpi` | PNG export resolution, read by the editor |

Write an optional `settings` object beside `targets` and `dataSha256` in the SVG description. Its keys are dotted style paths and its values are the effective scalar values used by that render. For example, `{"figure.width": 7.8, "figure.height": 4.1, "grid.visible": true}` advertises three working controls. Include only parameters that the script applies. Existing target metadata supplies series-color and axis controls. If a hidden legend removes a series-color target, retain the available color choices in a `seriesColors` array of `{"key": "signal", "label": "Signal", "color": "#217f78"}` entries. Each key corresponds to `style.colors[key]` and each color must match the rendered series. Validate dimensions, font sizes, ranges and any type-specific parameters before saving the SVG.

The editor's gear opens a settings drawer for supported parameters.

## Minimal custom script

```python
import argparse
import csv
import hashlib
from pathlib import Path
import json
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.rcParams["svg.fonttype"] = "none"
targets = {}

def bind(artist, gid, editor, label, **binding):
    artist.set_gid(gid)
    targets[gid] = {"editor": editor, "label": label, **binding}

parser = argparse.ArgumentParser()
parser.add_argument("--data", required=True)
parser.add_argument("--output", required=True)
parser.add_argument("--style", required=True)
args = parser.parse_args()
style = json.loads(args.style)
figure = style.get("figure", {})
width = float(figure.get("width", 7.8))
height = float(figure.get("height", 4.1))
font_size = float(figure.get("fontSize", 10))
font_family = figure.get("fontFamily", "DejaVu Sans")
if not (0 < width <= 50 and 0 < height <= 50 and 0 < font_size <= 72):
    raise ValueError("Use canvas dimensions up to 50 inches and font size up to 72 points.")
plt.rcParams.update({"font.family": font_family, "font.size": font_size})
settings = {"figure.width": width, "figure.height": height,
            "figure.fontFamily": font_family, "figure.fontSize": font_size,
            "grid.visible": style.get("grid", {}).get("visible", True)}
with open(args.data, encoding="utf-8-sig", newline="") as source:
    rows = list(csv.DictReader(source))
fig, ax = plt.subplots(figsize=(width, height), layout="constrained")
ax.grid(settings["grid.visible"], axis="y")
color = style.get("colors", {}).get("signal", "#217f78")
for row_index, row in enumerate(rows):
    point = ax.scatter([float(row["time"])], [float(row["signal"])], color=color)
    bind(point, f"point-{row_index}", "value", "Signal", row=row_index, column="signal")
bind(ax.set_title(style.get("title", "Chart")), "chart-title", "title", "Chart title", path=["title"])
bind(ax.set_xlabel(style.get("xlabel", "Time")), "x-axis-title", "axisTitle", "X axis label", path=["xlabel"])
bind(ax.set_ylabel(style.get("ylabel", "Signal")), "y-axis-title", "axisTitle", "Y axis label", path=["ylabel"])
fig.savefig(args.output, format="svg", metadata={"Date": None, "Description": json.dumps({"targets": targets, "settings": settings, "dataSha256": hashlib.sha256(Path(args.data).read_bytes()).hexdigest()})})
plt.close(fig)
```

For JSON input, use `json.load` to obtain the row-object array. Preserve all source columns in the editable data even when a plot uses only some of them.

## SVG editing metadata

The editor reads JSON from the SVG's `dc:description`, written by Matplotlib's `Description` metadata field. Its `targets` object maps visible SVG element IDs to controls. Include `dataSha256`, computed with `hashlib.sha256(Path(args.data).read_bytes()).hexdigest()`, so the editor can detect source changes and require a redraw before trusting row bindings. Call `artist.set_gid(id)` to preserve each ID in the output and use `svg.fonttype = "none"` so text stays selectable.

Each target has an `editor` and a visible, human-readable `label`. Use the same gestures and artist bindings as the reference workspace.

| Gesture | Artist | Binding |
| --- | --- | --- |
| Double-click | Figure or axis title | `title` or `axisTitle` with the style path |
| Double-click | Category tick or legend text | `categoryLabel` or `seriesLabel`, a style path under `aliases` or `legendLabels`, and the original label as `fallback` |
| Double-click | Numeric tick label | Tag the Matplotlib axis with `scale` and `axis: "x"` or `"y"`. Apply the saved `axes[axis]` min, max and step when rendering. |
| Single-click | Bar body or legend swatch | `seriesColor` with the color path and a hex color as `fallback` |
| Double-click | Bar-top number, line point or heatmap tile | `value` with the zero-based source `row` and exact `column` |
| Single-click | Colorbar solids | `palette` with the colormap path. Use `set_rasterized(False)` before setting its SVG id. |
| Double-click | Colorbar title | `paletteTitle` with its style path and default label |

Read each bound style path when rendering so edits survive reopening. Keep original row indices when sorting or grouping data. Give line points a larger transparent marker and heatmap cells a transparent rectangle over the full cell. For a waterfall, bind each individual change to its source row. Use style controls for bins and summaries that combine several rows.

Only advertise targets for visible elements with a truthful source mapping. The same metadata format is supported by existing Transo SVGs. Projects carrying older SVGs can still open through the editor, while newly rendered SVGs provide the explicit bindings above.

The bundled renderer uses individually tagged observations for up to 200 row/series combinations. Larger line and scatter plots retain batch rendering and color controls, and larger heatmaps retain palette controls. Edit their source values through Data Table and redraw. Apply a similar display-size limit in custom scripts so large datasets retain normal plotting performance.
