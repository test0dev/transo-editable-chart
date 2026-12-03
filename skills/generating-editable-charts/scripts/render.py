"""Render CSV/JSON tables using Matplotlib with a headless SVG output."""
import argparse
import csv
import json
import hashlib
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

plt.rcParams.update({'svg.fonttype': 'none', 'svg.hashsalt': 'transo-image', 'font.size': 10,
                     'text.color': '#23332F', 'axes.labelcolor': '#415550', 'axes.unicode_minus': False,
                     'text.parse_math': False})


def setting_number(style, section, key, default, *, positive=False):
    value = style.get(section, {}).get(key, default)
    if value is None:
        return default
    if type(value) not in (int, float) or not math.isfinite(value) or (positive and value <= 0):
        raise ValueError(f"{section}.{key} must be a finite{' positive' if positive else ''} number")
    return value


def figure_settings(fig, style, settings):
    from matplotlib.text import Text
    size = setting_number(style, "figure", "fontSize", 10, positive=True)
    family = style.get("figure", {}).get("fontFamily")
    if family is not None and (not isinstance(family, str) or not family.strip()):
        raise ValueError("figure.fontFamily must name a font family")
    for text in fig.findobj(Text):
        if size != 10:
            text.set_fontsize(text.get_fontsize() * size / 10)
        if family is not None:
            text.set_fontfamily(family)
    settings.update({"figure.width": float(fig.get_figwidth()), "figure.height": float(fig.get_figheight()),
                     "figure.fontSize": size, "figure.fontFamily": family or "DejaVu Sans"})


def bind(targets, artist, gid, editor, label, **binding):
    """Attach an SVG element to an explicit source field."""
    if hasattr(artist, "get_text") and not artist.get_text():
        return
    artist.set_gid(gid)
    targets[gid] = {"editor": editor, "label": label, **binding}



def numeric_axis(ax, axis, spec):
    from matplotlib.ticker import MultipleLocator
    get_range = getattr(ax, f"get_{axis}lim")
    set_range = getattr(ax, f"set_{axis}lim")
    lo, hi = get_range()
    lo = lo if spec.get("min") is None else spec.get("min")
    hi = hi if spec.get("max") is None else spec.get("max")
    if lo >= hi:
        raise ValueError(f"The {axis.upper()}-axis minimum must be below the maximum, including when a limit is set automatically.")
    set_range(lo, hi)
    step = spec.get("step")
    if step is not None:
        if step <= 0 or (hi - lo) / step > 200:
            raise ValueError(f"Use a positive {axis.upper()}-axis tick interval with at most 200 intervals across the range.")
        getattr(ax, axis + "axis").set_major_locator(MultipleLocator(step))


def set_scale(ax, axis, style, targets):
    numeric_axis(ax, axis, style.get("axes", {}).get(axis, {}))
    bind(targets, getattr(ax, axis + "axis"), f"scale-{axis}", "scale", f"{axis.upper()}-axis ticks", axis=axis)


def categorical_ticks(ax, axis, categories, field, style, targets):
    labels = [str(value) for value in categories]
    aliases = style.get('aliases', {}).get(field, {})
    ticks = getattr(ax, f'set_{axis}ticks')(range(len(labels)), [aliases.get(label) or label for label in labels])
    for index, (tick, label) in enumerate(zip(ticks, labels)):
        bind(targets, tick.label1, f'tick-{axis}-{index}', 'categoryLabel', 'Category tick label',
             path=['aliases', field, label], fallback=label)


def editable_legend(ax, series, style, targets):
    labels = [style.get('legendLabels', {}).get(key) or label for key, _, label, _ in series]
    legend = ax.legend([item[1] for item in series], labels, loc='lower left',
                       bbox_to_anchor=(0, 1), ncols=4, frameon=False, fontsize=9, borderaxespad=0)
    for (key, _, label, color), handle, text in zip(series, legend.legend_handles, legend.get_texts()):
        suffix = key.encode().hex()
        bind(targets, handle, f'legend-color-{suffix}', 'seriesColor', f'{label} color',
             path=['colors', key], fallback=matplotlib.colors.to_hex(color))
        bind(targets, text, f'legend-label-{suffix}', 'seriesLabel', 'Legend label',
             path=['legendLabels', key], fallback=label)


def read_rows(filename):
    source = Path(filename)
    if source.suffix == ".json":
        rows = json.loads(source.read_text(encoding="utf-8"))
    else:
        with source.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
    if not rows or not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError("The chart needs at least one data row")
    return rows


def numbers(rows, column):
    try:
        result = [float(row[column]) for row in rows]
    except (KeyError, TypeError, ValueError):
        raise ValueError(f"Column '{column}' must contain numbers") from None
    if not all(math.isfinite(value) for value in result):
        raise ValueError(f"Column '{column}' must contain finite numbers")
    return result


def render(data, output, style):
    rows = read_rows(data)
    columns = list(rows[0])
    kind = style.get("type", "line")
    x_column = style.get("x", columns[0])
    y_columns = style.get("y", columns[1:])
    if isinstance(y_columns, str):
        y_columns = [y_columns]
    if not y_columns:
        y_columns = columns
    targets = {}
    editable_points = len(rows) * len(y_columns) <= 200
    color_keys = [str(index) for index in range(len(y_columns))] if isinstance(style.get("colors"), list) else y_columns
    colors = style.get("colors", ["#217f78", "#db7856", "#4b78a3", "#9472a6"])
    if isinstance(colors, dict):
        colors = [colors.get(column, f"C{index % 10}") for index, column in enumerate(y_columns)]
    if not colors:
        colors = ["#217f78"]
    width = setting_number(style, "figure", "width", 7.8, positive=True)
    height = setting_number(style, "figure", "height", 4.1, positive=True)
    fig, ax = plt.subplots(figsize=(width, height), layout="constrained")
    settings = {}
    line = style.get("line", {})
    line_options = {"linewidth": setting_number(style, "line", "width", 1.5, positive=True),
                    "linestyle": line.get("style", "-"), "marker": line.get("marker", "o" if kind in ("line", "plot") else "none")}
    if kind in ("line", "plot", "step"):
        settings.update({"line.width": line_options["linewidth"], "line.style": line_options["linestyle"], "line.marker": line_options["marker"]})
    if kind == "scatter":
        settings["line.marker"] = line.get("marker", "o")
    if kind in ("bar", "barh"):
        settings["bar.width"] = setting_number(style, "bar", "width", .58 if kind == "bar" else .8, positive=True)
    if kind in ("hist", "histogram"):
        settings["bins"] = style.get("bins", "auto")
    if kind in ("heatmap", "imshow"):
        settings.update({"heatmap.min": setting_number(style, "heatmap", "min", None), "heatmap.max": setting_number(style, "heatmap", "max", None)})
    series = []
    numeric_axes = set()
    x = [row[x_column] for row in rows]
    if kind in ("heatmap", "imshow"):
        values = [numbers(rows, column) for column in y_columns]
        image = ax.imshow(list(map(list, zip(*values))), aspect="auto", cmap=style.get("colormap", "viridis"), vmin=settings["heatmap.min"], vmax=settings["heatmap.max"])
        categorical_ticks(ax, "x", y_columns, "columns", style, targets)
        categorical_ticks(ax, "y", x, x_column, style, targets)
        for row_index, row in enumerate(rows if editable_points else []):
            for column_index, column in enumerate(y_columns):
                red, green, blue, _ = image.cmap(image.norm(float(row[column])))
                text_color = "white" if 0.299 * red + 0.587 * green + 0.114 * blue < 0.5 else "#222222"
                ax.text(column_index, row_index, str(row[column]), ha="center", va="center", fontsize=8, color=text_color)
                tile = ax.add_patch(Rectangle((column_index - .5, row_index - .5), 1, 1, facecolor="none", edgecolor="none", zorder=4))
                bind(targets, tile, f"cell-{row_index}-{column_index}", "value", column, row=row_index, column=column)
        colorbar = fig.colorbar(image, ax=ax, pad=.035, fraction=.05)
        colorbar.solids.set_rasterized(False)
        bind(targets, colorbar.solids, "chart-palette", "palette", "Heatmap color palette", path=["colormap"], fallback="viridis")
        colorbar.set_label(style.get("paletteTitle") or "Value")
        bind(targets, colorbar.ax.yaxis.label, "palette-title", "paletteTitle", "Colorbar title", path=["paletteTitle"], fallback="Value")
    elif kind in ("hist", "histogram"):
        numeric_axes.update(("x", "y"))
        for index, column in enumerate(y_columns):
            _, _, patches = ax.hist(numbers(rows, column), bins=style.get("bins", "auto"), alpha=0.65, label=column, color=colors[index % len(colors)])
            series.append((color_keys[index], patches, column, colors[index % len(colors)]))
            for patch_index, patch in enumerate(patches):
                bind(targets, patch, f"hist-{index}-{patch_index}", "seriesColor", column, path=["colors", color_keys[index]])
    elif kind in ("box", "boxplot", "violin", "violinplot"):
        numeric_axes.add("y")
        values = [numbers(rows, column) for column in y_columns]
        if kind in ("box", "boxplot"):
            ax.boxplot(values, tick_labels=y_columns)
        else:
            ax.violinplot(values, showmeans=True)
            ax.set_xticks(range(1, len(y_columns) + 1), y_columns)
    elif kind == "pie":
        wedges, _, _ = ax.pie(numbers(rows, y_columns[0]), labels=[str(value) for value in x], autopct="%1.1f%%")
        for row_index, wedge in enumerate(wedges):
            bind(targets, wedge, f"pie-{row_index}", "value", y_columns[0], row=row_index, column=y_columns[0])
    elif kind == "barh":
        numeric_axes.add("x")
        categorical_ticks(ax, "y", x, x_column, style, targets)
        bars = ax.barh(range(len(x)), numbers(rows, y_columns[0]), color=colors[0], height=settings["bar.width"])
        series.append((color_keys[0], bars, y_columns[0], colors[0]))
        for row_index, bar in enumerate(bars):
            bind(targets, bar, f"bar-{row_index}", "value", y_columns[0], row=row_index, column=y_columns[0], colorPath=["colors", color_keys[0]])
    elif kind in ("line", "plot", "scatter", "bar", "area", "step", "stem"):
        try:
            coordinates = [float(value) for value in x]
            if kind != "bar":
                numeric_axes.add("x")
        except (ValueError, TypeError):
            coordinates = list(range(len(x)))
            if kind != "bar":
                categorical_ticks(ax, "x", x, x_column, style, targets)
        numeric_axes.add("y")
        for index, column in enumerate(y_columns):
            y = numbers(rows, column)
            color = colors[index % len(colors)]
            if kind == "scatter" and not editable_points:
                points = ax.scatter(coordinates, y, label=column, color=color, marker=settings["line.marker"])
                series.append((color_keys[index], points, column, color))
                bind(targets, points, f"series-{index}", "seriesColor", column, path=["colors", color_keys[index]])
            elif kind == "scatter":
                for row_index, (x_value, y_value) in enumerate(zip(coordinates, y)):
                    point = ax.scatter([x_value], [y_value], label=column if row_index == 0 else None, color=color, marker=settings["line.marker"])
                    bind(targets, point, f"point-{index}-{row_index}", "value", column, row=row_index, column=column, colorPath=["colors", color_keys[index]])
                series.append((color_keys[index], point, column, color))
            elif kind == "bar":
                width = settings["bar.width"] / len(y_columns)
                positions = [position - settings["bar.width"] / 2 + width / 2 + index * width for position in range(len(x))]
                bars = ax.bar(positions, y, width=width, label=column, color=color)
                labels = ax.bar_label(bars, labels=[f"{v:g}" for v in y], padding=4, fontsize=9) if editable_points else []
                for row_index, bar in enumerate(bars):
                    bind(targets, bar, f"bar-{index}-{row_index}", "seriesColor", "Bar color",
                         path=["colors", color_keys[index]], fallback=matplotlib.colors.to_hex(color))
                for row_index, label in enumerate(labels):
                    bind(targets, label, f"value-{index}-{row_index}", "value", column, row=row_index, column=column)
                series.append((color_keys[index], bars, column, color))
                ax.margins(y=.16)
            elif kind == "area":
                area = ax.fill_between(coordinates, y, label=column, color=color, alpha=0.6)
                series.append((color_keys[index], area, column, color))
                bind(targets, area, f"series-{index}", "seriesColor", column, path=["colors", color_keys[index]])
            elif kind == "step":
                line, = ax.step(coordinates, y, label=column, color=color, where="mid", **line_options)
                series.append((color_keys[index], line, column, color))
                bind(targets, line, f"series-{index}", "seriesColor", column, path=["colors", color_keys[index]])
            elif kind == "stem":
                ax.stem(coordinates, y, label=column)
            else:
                line, = ax.plot(coordinates, y, label=column, color=color, markersize=5, **line_options)
                series.append((color_keys[index], line, column, color))
                bind(targets, line, f"series-{index}", "seriesColor", column, path=["colors", color_keys[index]])
                for row_index, (x_value, y_value) in enumerate(zip(coordinates, y) if editable_points else []):
                    point, = ax.plot([x_value], [y_value], color=color, marker="o", markersize=9, alpha=0, linestyle="none")
                    bind(targets, point, f"point-{index}-{row_index}", "value", column, row=row_index, column=column, colorPath=["colors", color_keys[index]])
    else:
        raise ValueError(f"'{kind}' needs a custom Matplotlib script. Provide the chart's scripts path.")
    if kind == 'bar':
        ax.tick_params(length=0, pad=6, colors='#425651')
        ax.spines[:].set_visible(False)
        ax.set_axisbelow(True)
        ax.grid(axis='y', color='#DFE7E3', linewidth=.8)
        ax.spines['bottom'].set_visible(True)
        ax.spines['bottom'].set_color('#BFCBC5')
        categorical_ticks(ax, 'x', x, x_column, style, targets)
    for axis in sorted(numeric_axes):
        set_scale(ax, axis, style, targets)
    if series:
        settings["legend.visible"] = style.get("legend", {}).get("visible", True)
        if settings["legend.visible"]:
            editable_legend(ax, series, style, targets)
    bind(targets, ax.set_title(style.get("title", ""), loc="left", fontsize=16, fontweight="bold", y=1.09, pad=7), "chart-title", "title", "Chart title", path=["title"])
    bind(targets, ax.set_xlabel(style.get("xlabel", x_column if kind != "heatmap" else "")), "x-axis-title", "axisTitle", "X axis label", path=["xlabel"])
    bind(targets, ax.set_ylabel(style.get("ylabel", "")), "y-axis-title", "axisTitle", "Y axis label", path=["ylabel"])
    if len(y_columns) > 1 and kind == "stem":
        settings["legend.visible"] = style.get("legend", {}).get("visible", True)
        if settings["legend.visible"]:
            ax.legend(frameon=False)
    settings["grid.visible"] = style.get("grid", {}).get("visible", kind == "bar")
    ax.grid(settings["grid.visible"], axis="y", **({"color": "#DFE7E3", "linewidth": .8} if settings["grid.visible"] else {}))
    figure_settings(fig, style, settings)
    series_colors = [{"key": key, "label": style.get("legendLabels", {}).get(key) or label,
                      "color": matplotlib.colors.to_hex(color)} for key, _, label, color in series]
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output, format="svg", metadata={"Date": None, "Description": json.dumps({"settings": settings, "seriesColors": series_colors, "targets": targets, "dataSha256": hashlib.sha256(Path(data).read_bytes()).hexdigest()}, ensure_ascii=False)})
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--style", default="{}", help="JSON style object")
    args = parser.parse_args()
    render(args.data, args.output, json.loads(args.style))
