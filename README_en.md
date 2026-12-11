# Editable Charts

An editable Matplotlib chart plugin for DeepSeek Harness, supporting direct visual editing, data table editing, style customization, and SVG/PNG export.

## Features

- **Direct Visual Editing**: Double-click chart titles, axis labels, tick labels, or data points to edit in place; click bars, legend swatches, or heatmap colorbars to customize colors.
- **Data Table Editing**: Edit underlying CSV/JSON values in the built-in data table and automatically re-render the preview.
- **Style & Layout Settings**: Adjust figure size, fonts, line widths, axes, and chart-specific parameters with live updates.
- **AI Chart Generation**: Includes a built-in skill to generate editable chart projects from natural language in chat.
- **SVG & PNG Export**: Export vector SVG or raster PNG images with configurable DPI.

## Development & Verification

```sh
pnpm install
pnpm hooks
pnpm build
pnpm typecheck
pnpm test
pnpm verify
```
