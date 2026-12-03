---
name: generating-editable-charts
description: Creates and edits Matplotlib figures as editable chart projects in Transo DSH. Use for requests to visualize data, compare groups in a figure, show a trend or distribution, or revise an existing plot. Supports supplied measurements and requests to generate example data.
---

# Generating editable charts

Create or update a portable Matplotlib project in the active workspace. Each new chart includes editable data, a runnable Python script, and its rendered SVG. Generate the first chart with the renderer's default presentation unless the user requests a particular style. Natural-language chart requests are sufficient. Preserve saved style values when updating an existing project and use defaults for missing fields.

When the user wants the underlying rows or numbers they can edit later, link the CSV or JSON data file used by the chart. They can edit those values in the chart's Data Table. Plan or generate an Excel workbook (`.xlsx`) only when the user explicitly asks for one.

## Instructions

Use the Skill's Node.js [Pyodide runner](scripts/run.mjs) for both initial generation and later redraws. On first use, it downloads and caches a pinned Pyodide runtime, the Python standard library, Matplotlib, pandas and their dependencies. Each new plotting worker loads Matplotlib and pandas before executing the project script. See the [rendering guide](RENDERING.md) for the command and first-use setup. The editor initializes Pyodide, Matplotlib and pandas before enabling the workspace, then keeps its worker ready until the project page closes. Command-line generation runs once and exits after rendering.

1. Inspect the source columns, units, and requested comparison. Preserve supplied measurements and explain transformations. When the user requests simulated data, save the generated observations, label them as simulated, and plot those same observations.
2. Resolve the requested output folder inside the current workspace, including through symlinks. If no folder is given, use a descriptive project subdirectory. Update the project the user refers to. For new charts, check destination paths before writing. If a name is occupied, preserve the existing files and report the collision unless the user permits another name.
3. Create or update the `*.chart.json` manifest. Follow the [project reference](REFERENCE.md) for relative paths, chart keys, selection, and timestamps. Preserve the other chart entries.
4. For a supported plot, copy the [bundled renderer](scripts/render.py) into the project as `scripts/<chart>.py`. For a custom figure, use the [rendering guide](RENDERING.md) for the script arguments, default style values, and SVG settings metadata. Apply each advertised setting during rendering so the editor's settings drawer can update it. Set the manifest’s `scripts` field and execute the delivered script through the runner with the current data and style to create `outputs/<chart>.svg`.
5. Validate the manifest against the [v1 schema](references/chart.schema.json). Verify that the selected chart exists, timestamps are in order, inputs are readable, and each chart has a distinct SVG output. Check the rendered values, labels, legends, and units against the source before delivery.
6. Briefly answer the user’s question and end with a verified, clickable Markdown link to the manifest. In DSH use the actual workspace-relative path. When packaging a project, include the entire directory so its relative paths resolve.

## Examples

- “Simulate five days of wait times at a neighborhood store. Plot the trend for the manager and save it in reports/queue-week.” Save the simulated observations, script, and SVG there. If the manifest is named `queue-week.chart.json`, finish with `[Open the wait-time chart](reports/queue-week/queue-week.chart.json)`.
- “Show months on the x-axis of that chart and keep every daily point.” Update the tick labels in the existing project, keep the daily observations, redraw the SVG, and link to the same manifest.
