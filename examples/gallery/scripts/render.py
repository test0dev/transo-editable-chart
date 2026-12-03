"""Render a portable example with its original Matplotlib artists and SVG edit bindings."""
import argparse
import csv
import hashlib
import json
import math
import re
from functools import partial
from pathlib import Path

CHART_TYPES = json.loads(Path(__file__).with_name("chart-types.json").read_text())
PALETTES = ["viridis", "magma", "cividis", "Blues", "RdBu_r", "RdYlBu_r", "YlGn", "plasma", "inferno"]
DEFAULT_COLORS = ["#317E78", "#CB6346", "#476C89", "#866787", "#9A7536"]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def series_color(style, key):
    return style["colors"].get(key, DEFAULT_COLORS[int(digest(key.encode())[:8], 16) % len(DEFAULT_COLORS)])


def number(value, label):
    try:
        result = float(value)
    except (ValueError, TypeError):
        raise ValueError(f"{label}需要有限数值") from None
    if not math.isfinite(result):
        raise ValueError(f"{label}需要有限数值")
    return result


def setting_number(style, section, key, default, *, positive=False):
    value = style.get(section, {}).get(key, default)
    if value is None:
        return default
    if type(value) not in (int, float) or not math.isfinite(value) or (positive and value <= 0):
        raise ValueError(f"{section}.{key} must be a finite{' positive' if positive else ''} number")
    return value


def line_options(style, width=2, marker="none"):
    spec = style.get("line", {})
    return {"linewidth": setting_number(style, "line", "width", width, positive=True),
            "linestyle": spec.get("style", "-"), "marker": spec.get("marker", marker)}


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


def validate(headers, rows, style):
    definition = CHART_TYPES[style["type"]]
    numbers = set(style["numbers"])
    mapping = style["mapping"]
    if not numbers.issubset(headers):
        raise ValueError("CSV 缺少数值列：" + "、".join(sorted(numbers.difference(headers))))
    for role, field_type in definition["fields"].items():
        field = mapping[role]
        if field not in headers or (field in numbers) != (field_type == "number"):
            raise ValueError(f"{role.upper()} 不能映射到「{field}」")
    if definition.get("uniqueCoordinates") and mapping["x"] == mapping["y"]:
        raise ValueError("X 和 Y 请选择不同字段")
    if not isinstance(style["title"], str) or not style["title"].strip():
        raise ValueError("图标题不能为空")
    axes = "xyz" if "z" in definition["fields"] else "xy"
    for axis in axes:
        spec = style["axes"][axis]
        if not isinstance(spec["title"], str):
            raise ValueError("轴标题需要为文本")
        for key in ("min", "max", "step"):
            if spec[key] is not None:
                if type(spec[key]) not in (int, float):
                    raise ValueError(f"{axis.upper()} 轴范围和刻度需要数值")
                number(spec[key], axis.upper())
        if spec["min"] is not None and spec["max"] is not None and spec["min"] >= spec["max"]:
            raise ValueError(f"{axis.upper()} 轴下限必须小于上限")
        if spec["step"] is not None and spec["step"] <= 0:
            raise ValueError(f"{axis.upper()} 轴刻度间隔必须大于 0")
    if any(not isinstance(v, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", v) for v in style["colors"].values()):
        raise ValueError("颜色需要形如 #317E78")
    if "palette" in definition["editors"] and style["palette"] not in PALETTES:
        raise ValueError("请选择支持的色带")
    records, seen = [], {}
    for line, row in enumerate(rows, 2):
        record = dict(zip(headers, row))
        for field in headers:
            if not record[field].strip():
                raise ValueError(f"第 {line} 行「{field}」不能为空")
            if field in numbers:
                record[field] = number(record[field], f"第 {line} 行「{field}」")
        if definition.get("uniqueCoordinates"):
            cell = record[mapping["x"]], record[mapping["y"]]
            if cell in seen:
                raise ValueError(f"第 {line} 行和第 {seen[cell]} 行的热图坐标重复：{' / '.join(map(str, cell))}")
            seen[cell] = line
        records.append(record)
    return records


class SvgEditors:
    """Tie each exported artist to its editable source, using the chart type's capabilities."""
    def __init__(self, definition, mapping):
        self.definition = definition
        self.column = mapping[definition["valueRole"]]
        self.targets = {}

    def tag(self, artist, gid, editor, label, **binding):
        if editor in self.definition["editors"]:
            artist.set_gid(gid)
            self.targets[gid] = dict(editor=editor, label=label, **binding)

    def value(self, artist, row, *, prefix="data-value"):
        self.tag(artist, f"{prefix}-{row}", "value", self.column, row=row, column=self.column)


def categorical_ticks(ax, axis, categories, field, style, editors):
    aliases = style.get("aliases", {}).get(field, {})
    setter = ax.set_xticks if axis == "x" else ax.set_yticks
    ticks = setter(range(len(categories)), [aliases.get(c) or c for c in categories])
    for index, tick in enumerate(ticks):
        category = categories[index]
        editors.tag(tick.label1, f"tick-{axis}-{index}", "categoryLabel", "类别刻度",
                    path=["aliases", field, category], fallback=category)


def numeric_axis(ax, axis, spec):
    from matplotlib.ticker import MultipleLocator
    get_range = getattr(ax, f"get_{axis}lim")
    set_range = getattr(ax, f"set_{axis}lim")
    lo, hi = get_range()
    lo = lo if spec["min"] is None else spec["min"]
    hi = hi if spec["max"] is None else spec["max"]
    if lo >= hi:
        raise ValueError(f"{axis.upper()} 轴下限必须小于上限（含自动范围）")
    set_range(lo, hi)
    step = spec["step"]
    if step is not None:
        if (hi - lo) / step > 200:
            raise ValueError(f"{axis.upper()} 轴刻度过密，请增大间隔")
        getattr(ax, axis + "axis").set_major_locator(MultipleLocator(step))


def draw_bar(ax, style, records, editors):
    mapping = style["mapping"]
    x, y = mapping["x"], mapping["y"]
    heights = [r[y] for r in records]
    bars = ax.bar(range(len(records)), heights, width=setting_number(style, "bar", "width", .58, positive=True), color=series_color(style, "bars"), label=y)
    labels = ax.bar_label(bars, labels=[f"{v:g}" for v in heights], padding=4, fontsize=9)
    for i, (bar, label) in enumerate(zip(bars, labels)):
        editors.value(label, i)
        editors.tag(bar, f"bar-{i}", "seriesColor", "柱子颜色", path=["colors", "bars"],
                    fallback=series_color(style, "bars"))
    ax.margins(y=.16)
    categorical_ticks(ax, "x", [r[x] for r in records], x, style, editors)
    return [("bars", bars, y, "柱子颜色")]


def draw_line(ax, style, records, editors):
    mapping = style["mapping"]
    x, y = mapping["x"], mapping["y"]
    group = mapping["group"]
    keys = list(dict.fromkeys(r[group] for r in records))
    legend = []
    for key in keys:
        points = sorted(((i, r) for i, r in enumerate(records) if r[group] == key), key=lambda p: p[1][x])
        color = series_color(style, key)
        line, = ax.plot([r[x] for _, r in points], [r[y] for _, r in points], label=key,
                        color=color, markersize=5, **line_options(style, marker="o"))
        for i, row in points:
            marker, = ax.plot(row[x], row[y], marker="o", markersize=9, alpha=0, linestyle="none")
            editors.value(marker, i)
        legend.append((key, line, key, f"{key} 颜色"))
    return legend


def draw_histogram_colorbar(ax, style, records, editors):
    import matplotlib as mpl
    import numpy as np
    from matplotlib.patches import Rectangle
    from matplotlib.ticker import MaxNLocator

    mapping = style["mapping"]
    values = [row[mapping["value"]] for row in records]
    counts, edges = np.histogram(values, bins=style.get("bins", 30))
    cmap = mpl.colormaps[style["palette"]].resampled(len(counts))
    norm = mpl.colors.BoundaryNorm(edges, cmap.N, clip=True)

    grid = ax.get_subplotspec().subgridspec(1, 2, width_ratios=(2, 1))
    ax.set_subplotspec(grid[0])
    histogram = ax.figure.add_subplot(grid[1])

    # Neighboring centers share a cell edge, including after a coordinate is edited.
    intervals = {}
    for axis in ("x", "y"):
        centers = np.unique([row[mapping[axis]] for row in records])
        if len(centers) == 1:
            bounds = np.array([centers[0] - .5, centers[0] + .5])
        else:
            half_steps = np.diff(centers) / 2
            bounds = np.r_[centers[0] - half_steps[0], centers[:-1] + half_steps, centers[-1] + half_steps[-1]]
        intervals[axis] = dict(zip(centers, zip(bounds[:-1], np.diff(bounds))))
        getattr(ax, f"set_{axis}lim")(bounds[0], bounds[-1])
    ax.set_aspect("equal")
    for i, (row, value) in enumerate(zip(records, values)):
        left, width = intervals["x"][row[mapping["x"]]]
        bottom, height = intervals["y"][row[mapping["y"]]]
        tile = Rectangle((left, bottom), width, height, facecolor=cmap(norm(value)), linewidth=0)
        editors.value(ax.add_patch(tile), i)

    mids = edges[:-1] + np.diff(edges) / 2
    bars = histogram.barh(mids, counts, height=np.diff(edges) * .82, color=cmap(norm(mids)))
    for i, bar in enumerate(bars):
        editors.tag(bar, f"histogram-bin-{i}", "palette", "直方图色带", path=["palette"])
    histogram.set_ylim(edges[0], edges[-1])
    histogram.xaxis.set_major_locator(MaxNLocator(nbins=4, integer=True))
    histogram.set_xlabel("网格数")
    label = histogram.set_ylabel(style.get("paletteTitle") or mapping["value"])
    editors.tag(label, "palette-title", "paletteTitle", "色标标题", path=["paletteTitle"], fallback=mapping["value"])
    histogram.spines[:].set_visible(False)
    histogram.tick_params(length=0, labelsize=9)
    histogram.set_axisbelow(True)
    histogram.grid(axis="x", linewidth=.65, color="#E2E9E5")
    return []


def draw_heatmap(ax, style, records, editors):
    import numpy as np
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    mapping = style["mapping"]
    x, y = mapping["x"], mapping["y"]
    xs = list(dict.fromkeys(r[x] for r in records))
    ys = list(dict.fromkeys(r[y] for r in records))
    xi, yi = {v: i for i, v in enumerate(xs)}, {v: i for i, v in enumerate(ys)}
    matrix = np.full((len(ys), len(xs)), np.nan)
    for i, row in enumerate(records):
        tile = Rectangle((xi[row[x]] - .5, yi[row[y]] - .5), 1, 1,
                         facecolor="none", edgecolor="none", zorder=4)
        editors.value(ax.add_patch(tile), i)
        matrix[yi[row[y]], xi[row[x]]] = row[mapping["value"]]
    cmap = plt.get_cmap(style["palette"]).with_extremes(bad="#E3E9E6")
    image = ax.imshow(matrix, aspect="auto", cmap=cmap, interpolation="nearest",
                      vmin=setting_number(style, "heatmap", "min", None), vmax=setting_number(style, "heatmap", "max", None))
    for (i, j), value in np.ndenumerate(matrix):
        if np.isnan(value):
            ax.text(j, i, "—", ha="center", va="center", color="#63746C")
        else:
            rgb = cmap(image.norm(value))[:3]
            ink = "white" if np.dot(rgb, [.2126, .7152, .0722]) < .52 else "#15251E"
            ax.text(j, i, f"{value:g}", ha="center", va="center", color=ink, fontsize=9)
    categorical_ticks(ax, "x", xs, x, style, editors)
    categorical_ticks(ax, "y", ys, y, style, editors)
    colorbar = ax.figure.colorbar(image, ax=ax, pad=.035, fraction=.05)
    colorbar.solids.set_rasterized(False)
    editors.tag(colorbar.solids, "palette", "palette", "热图色带", path=["palette"])
    colorbar.set_label(style.get("paletteTitle") or mapping["value"])
    editors.tag(colorbar.ax.yaxis.label, "palette-title", "paletteTitle", "色标标题",
                path=["paletteTitle"], fallback=mapping["value"])
    colorbar.outline.set_visible(False)
    return []


def draw_boxplot(ax, style, records, editors):
    category = style["mapping"]["x"]
    column = editors.column
    groups = {}
    for row_index, record in enumerate(records):
        groups.setdefault(record[category], []).append((row_index, record[column]))

    samples = [[value for _, value in rows] for rows in groups.values()]
    artists = ax.boxplot(samples, positions=range(len(groups)), widths=.38, patch_artist=True,
                         manage_ticks=False, showfliers=False, medianprops={"color": "#23332F", "linewidth": 1.7})
    for position, ((key, rows), box) in enumerate(zip(groups.items(), artists["boxes"])):
        color = series_color(style, key)
        box.set_facecolor(color)
        editors.tag(box, f"box-{key.encode().hex()}", "seriesColor", f"{key} 箱体颜色",
                    path=["colors", key], fallback=color)
        # Put neighboring weights in different lanes so nearby dots can be selected separately.
        ordered = sorted(rows, key=lambda observation: observation[1])
        for index, (row_index, value) in enumerate(ordered):
            x = position + .24 + (index % 5) * .045
            point, = ax.plot(x, value, "o", markersize=5, color=color, markeredgecolor="#455550",
                             markeredgewidth=.5)
            editors.value(point, row_index)
    categorical_ticks(ax, "x", list(groups), category, style, editors)
    ax.set_xlim(-.5, len(groups) - .5)
    return []


def grouped_rows(records, field):
    groups = {}
    for index, row in enumerate(records):
        groups.setdefault(row[field], []).append((index, row))
    return groups


def legend_item(key, artist, label=None):
    return key, artist, label or key, f"{label or key} 颜色"


def value_point(ax, x, y, color, index, editors):
    point, = ax.plot(x, y, "o", color=color, markersize=4.5, zorder=3)
    editors.value(point, index)


def draw_series_bars(ax, style, records, editors, *, stacked):
    m = style["mapping"]
    categories = list(dict.fromkeys(r[m["x"]] for r in records))
    slots = {category: index for index, category in enumerate(categories)}
    groups = grouped_rows(records, m["group"])
    total_width = setting_number(style, "bar", "width", .72 if stacked else .78, positive=True)
    width = total_width if stacked else total_width / len(groups)
    positive = [0.] * len(slots)
    negative = positive.copy()
    legend = []
    for group_index, (key, rows) in enumerate(groups.items()):
        indices = [slots[r[m["x"]]] for _, r in rows]
        if len(set(indices)) != len(indices):
            raise ValueError(f"「{key}」内的 X 类别不能重复")
        values = [r[m["y"]] for _, r in rows]
        offset = 0 if stacked else (group_index - (len(groups) - 1) / 2) * width
        bottoms = [(positive if v >= 0 else negative)[i] for i, v in zip(indices, values)]
        bars = ax.bar([i + offset for i in indices], values, bottom=bottoms, width=width,
                      color=series_color(style, key))
        if stacked:
            for i, v in zip(indices, values):
                (positive if v >= 0 else negative)[i] += v
            targets = bars
        else:
            targets = ax.bar_label(bars, fmt="%g", padding=3, fontsize=8)
        for (row_index, _), target in zip(rows, targets):
            editors.value(target, row_index)
        legend.append(legend_item(key, bars))
    ax.margins(y=.15)
    categorical_ticks(ax, "x", categories, m["x"], style, editors)
    return legend


def draw_barh(ax, style, records, editors):
    m = style["mapping"]
    errors = [r[m["error"]] for r in records]
    if min(errors) < 0:
        raise ValueError(f"「{m['error']}」不能小于 0")
    bars = ax.barh(range(len(records)), [r[m["x"]] for r in records], xerr=errors, height=setting_number(style, "bar", "width", .58, positive=True),
                   color=series_color(style, "bars"), error_kw={"ecolor": "#344741", "capsize": 4})
    for i, bar in enumerate(bars):
        editors.value(bar, i)
    categorical_ticks(ax, "y", [r[m["y"]] for r in records], m["y"], style, editors)
    ax.invert_yaxis()
    return [legend_item("bars", bars, m["x"])]


def draw_timeline(ax, style, records, editors, *, intervals):
    from matplotlib.patches import Patch
    m = style["mapping"]
    groups = grouped_rows(records, m["y"])
    legend = []
    for lane, (key, rows) in enumerate(groups.items()):
        color = series_color(style, key)
        for index, r in rows:
            start = r[m["x"]]
            if intervals:
                duration = r[m["duration"]]
                if duration <= 0:
                    raise ValueError(f"第 {index + 2} 行持续时间必须大于 0")
                artist = ax.broken_barh([(start, duration)], (lane - .3, .6), facecolors=color)
            else:
                artist, = ax.eventplot([start], orientation="horizontal", lineoffsets=lane,
                                       linelengths=.65, linewidths=2.5, colors=color)
            editors.value(artist, index)
        legend.append(legend_item(key, Patch(color=color)))
    ax.set_ylim(-.6, len(groups) - .4)
    categorical_ticks(ax, "y", list(groups), m["y"], style, editors)
    return legend


def draw_scatter(ax, style, records, editors):
    m = style["mapping"]
    legend = []
    for key, rows in grouped_rows(records, m["group"]).items():
        color = series_color(style, key)
        for i, r in rows:
            size = r[m["size"]]
            if size <= 0:
                raise ValueError(f"第 {i + 2} 行点面积必须大于 0")
            point = ax.scatter(r[m["x"]], r[m["y"]], s=size, color=color, alpha=.72,
                               marker=style.get("line", {}).get("marker", "o"), edgecolors="white", linewidths=.8)
            editors.value(point, i)
        handle, = ax.plot([], [], linestyle="none", marker=style.get("line", {}).get("marker", "o"), color=color)
        legend.append(legend_item(key, handle))
    ax.margins(.1)
    return legend


def draw_steps(ax, style, records, editors):
    m = style["mapping"]
    legend = []
    for key, rows in grouped_rows(records, m["group"]).items():
        if key not in ("pre", "mid", "post"):
            raise ValueError("阶梯模式请选择 pre、mid 或 post")
        ordered = sorted(rows, key=lambda item: item[1][m["x"]])
        xs = [r[m["x"]] for _, r in ordered]
        ys = [r[m["y"]] for _, r in ordered]
        color = series_color(style, key)
        line, = ax.step(xs, ys, where=key, color=color, **line_options(style))
        for (index, _), x, y in zip(ordered, xs, ys):
            value_point(ax, x, y, color, index, editors)
        legend.append(legend_item(key, line))
    return legend


def draw_band(ax, style, records, editors):
    m = style["mapping"]
    ordered = sorted(enumerate(records), key=lambda item: item[1][m["x"]])
    xs = [r[m["x"]] for _, r in ordered]
    ys = [r[m["y"]] for _, r in ordered]
    other = [r[m["other"]] for _, r in ordered]
    color = series_color(style, m["y"])
    ax.fill_between(xs, ys, other, color=color, alpha=.2)
    first, = ax.plot(xs, ys, color=color, **line_options(style, width=1.7))
    second, = ax.plot(xs, other, color=series_color(style, m["other"]), **line_options(style, width=1.7))
    for (index, _), x, y in zip(ordered, xs, ys):
        value_point(ax, x, y, color, index, editors)
    return [legend_item(m["y"], first), legend_item(m["other"], second)]


def draw_stackarea(ax, style, records, editors):
    m = style["mapping"]
    groups = grouped_rows(records, m["group"])
    xs = sorted({r[m["x"]] for r in records})
    ordered = []
    layers = []
    for key, rows in groups.items():
        by_x = {r[m["x"]]: (index, r[m["y"]]) for index, r in rows}
        if len(by_x) != len(rows) or len(by_x) != len(xs):
            raise ValueError(f"「{key}」在每个 X 坐标都需要恰好一个值")
        points = [by_x[x] for x in xs]
        values = [v for _, v in points]
        if min(values) < 0:
            raise ValueError(f"「{key}」的堆积面积值不能为负数")
        ordered.append(points)
        layers.append(values)
    colors = [series_color(style, key) for key in groups]
    areas = ax.stackplot(xs, *layers, colors=colors, alpha=.88)
    top = [0.] * len(xs)
    for color, points in zip(colors, ordered):
        for j, (index, value) in enumerate(points):
            top[j] += value
            value_point(ax, xs[j], top[j], color, index, editors)
    ax.margins(x=.02, y=.08)
    return [legend_item(key, area) for key, area in zip(groups, areas)]


def draw_stem(ax, style, records, editors):
    m = style["mapping"]
    xs = [r[m["x"]] for r in records]
    ys = [r[m["y"]] for r in records]
    color = series_color(style, "signal")
    stem = ax.stem(xs, ys, markerfmt=" ", basefmt="-")
    stem.stemlines.set_color(color)
    stem.baseline.set(color="#6D7975", linewidth=1)
    for i, (x, y) in enumerate(zip(xs, ys)):
        value_point(ax, x, y, color, i, editors)
    return [legend_item("signal", stem.stemlines, m["y"])]


def draw_spatial_pair(flat, style, records, editors, *, surface):
    import matplotlib as mpl
    import matplotlib.tri as tri
    import numpy as np

    fig = flat.figure
    space = fig.add_subplot(122, projection="3d")
    mapping = style["mapping"]
    x, y, z = (np.array([r[mapping[axis]] for r in records]) for axis in ("x", "y", "z"))
    cmap = mpl.colormaps[style["palette"]]
    low, high = z.min(), z.max()
    if low == high:
        margin = max(abs(low) * .05, .1)
        low, high = low - margin, high + margin
    norm = mpl.colors.Normalize(low, high)
    if surface:
        if len(set(zip(x, y))) != len(records):
            raise ValueError("波面的每个 X/Y 坐标只能有一个高度")
        if len(records) < 3:
            raise ValueError("波面至少需要三个不共线的 X/Y 坐标")
        try:
            mesh = tri.Triangulation(x, y)
        except (RuntimeError, ValueError) as exc:
            raise ValueError("波面需要能构成三角形的 X/Y 坐标，请检查是否共线") from exc
        flat.tricontourf(mesh, z, levels=np.linspace(low, high, 17), cmap=cmap, norm=norm)
        space.plot_trisurf(mesh, z, cmap=cmap, norm=norm, linewidth=.25, edgecolor="#41555055")
    else:
        flat.plot(x, y, color="#617A77", linewidth=1.1)
        space.plot(x, y, z, color="#617A77", linewidth=1.2)
    for index, (xi, yi, zi) in enumerate(zip(x, y, z)):
        options = dict(color=cmap(norm(zi)), markersize=3.2 if surface else 5,
                       markeredgecolor="white", markeredgewidth=.4)
        point, = flat.plot(xi, yi, "o", **options)
        editors.value(point, index)
        if not surface:
            point3d, = space.plot([xi], [yi], [zi], "o", **options)
            editors.value(point3d, index, prefix="space-value")

    title = fig.suptitle(style["title"], fontsize=16, fontweight="bold")
    editors.tag(title, "chart-title", "title", "图标题", path=["title"])
    flat.set_title("2D · 等高线" if surface else "2D · XY 投影", fontsize=11)
    space.set_title("3D · 曲面" if surface else "3D · 空间轨迹", fontsize=11)
    flat.set_aspect("equal", adjustable="box")
    flat.spines[["top", "right"]].set_visible(False)
    flat.tick_params(length=3, labelsize=8)
    space.tick_params(pad=0, labelsize=8)
    space.view_init(elev=setting_number(style, "view", "elev", 29), azim=setting_number(style, "view", "azim", -55))
    space.set_box_aspect((1, 1, .72), zoom=.86)
    for view, ax, axes in (("flat", flat, "xy"), ("space", space, "xyz")):
        for axis in axes:
            spec = style["axes"][axis]
            label = getattr(ax, f"set_{axis}label")(spec["title"] or mapping[axis], labelpad=2, fontsize=9)
            editors.tag(label, f"{view}-{axis}-title", "axisTitle", f"{axis.upper()} 轴标题",
                        path=["axes", axis, "title"], fallback=mapping[axis])
            numeric_axis(ax, axis, spec)
            dimension = getattr(ax, axis + "axis")
            # Axes3D draws each axis in three groups (pane, grid, ticks). Its spine is unique.
            anchor = dimension.line if view == "space" else dimension
            editors.tag(anchor, f"{view}-scale-{axis}", "scale", f"{axis.upper()} 轴刻度",
                        axis=axis, axisLine=view == "space")
    bar = fig.colorbar(mpl.cm.ScalarMappable(norm=norm, cmap=cmap), ax=[flat, space],
                       location="bottom", shrink=.62, pad=.09, aspect=45)
    bar.solids.set_rasterized(False)
    bar.outline.set_visible(False)
    bar.ax.tick_params(labelsize=8, length=2)
    bar.set_label(style["axes"]["z"]["title"] or mapping["z"], fontsize=9)
    editors.tag(bar.ax.xaxis.label, "colorbar-title", "axisTitle", "Z 轴标题",
                path=["axes", "z", "title"], fallback=mapping["z"])
    editors.tag(bar.solids, "palette", "palette", "两图配色", path=["palette"])


RENDERERS = {
    "histogramColorbar": draw_histogram_colorbar,
    "bar": draw_bar, "line": draw_line, "heatmap": draw_heatmap, "boxplot": draw_boxplot,
    "groupedbar": partial(draw_series_bars, stacked=False), "stackedbar": partial(draw_series_bars, stacked=True),
    "barh": draw_barh, "interval": partial(draw_timeline, intervals=True),
    "scatter": draw_scatter, "step": draw_steps, "band": draw_band, "stackarea": draw_stackarea,
    "event": partial(draw_timeline, intervals=False), "stem": draw_stem,
    "spatialCurve": partial(draw_spatial_pair, surface=False), "spatialSurface": partial(draw_spatial_pair, surface=True),
}


def build_figure(style, records, editors):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager

    installed = set(font_manager.get_font_names())
    fonts = [f for f in ("DejaVu Sans", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC") if f in installed]
    plt.rcParams.update({"svg.fonttype": "none", "svg.hashsalt": "transo-image", "font.family": fonts,
                         "font.size": 10, "text.color": "#23332F", "axes.labelcolor": "#415550",
                         "axes.unicode_minus": False, "text.parse_math": False})
    kind, mapping = style["type"], style["mapping"]
    width = setting_number(style, "figure", "width", 7.8, positive=True)
    height = setting_number(style, "figure", "height", 4.1, positive=True)
    fig = plt.figure(figsize=(width, height), layout="constrained")
    settings = {}
    if kind in ("line", "step", "band"):
        options = line_options(style, width=1.7 if kind == "band" else 2, marker="o" if kind == "line" else "none")
        settings.update({"line.width": options["linewidth"], "line.style": options["linestyle"], "line.marker": options["marker"]})
    if kind == "scatter":
        settings["line.marker"] = style.get("line", {}).get("marker", "o")
    if kind in ("bar", "barh", "groupedbar", "stackedbar"):
        settings["bar.width"] = setting_number(style, "bar", "width", .78 if kind == "groupedbar" else .72 if kind == "stackedbar" else .58, positive=True)
    if kind == "histogramColorbar":
        settings["bins"] = style.get("bins", 30)
    if kind == "heatmap":
        settings.update({"heatmap.min": setting_number(style, "heatmap", "min", None), "heatmap.max": setting_number(style, "heatmap", "max", None)})
    fig.chart_settings = settings
    fig.chart_series_colors = []
    try:
        if "z" in editors.definition["fields"]:
            RENDERERS[kind](fig.add_subplot(121), style, records, editors)
            settings.update({"view.elev": setting_number(style, "view", "elev", 29), "view.azim": setting_number(style, "view", "azim", -55)})
            settings["grid.visible"] = style.get("grid", {}).get("visible", True)
            if "grid" in style:
                for axes in fig.axes[:2]:
                    axes.grid(settings["grid.visible"])
            figure_settings(fig, style, settings)
            return fig
        ax = fig.add_subplot()
        title_options = {"pad": 16} if "palette" in editors.definition["editors"] else {"y": 1.09, "pad": 7}
        title = ax.set_title(style["title"], loc="left", fontsize=16, fontweight="bold", **title_options)
        editors.tag(title, "chart-title", "title", "图标题", path=["title"])
        for axis in ("x", "y"):
            title = style["axes"][axis]["title"] or mapping[axis]
            label = getattr(ax, f"set_{axis}label")(title, labelpad=7)
            editors.tag(label, f"{axis}-axis-title", "axisTitle", f"{axis.upper()} 轴标题",
                        path=["axes", axis, "title"], fallback=mapping[axis])
            if editors.definition["fields"][axis] == "number":
                editors.tag(getattr(ax, axis + "axis"), f"scale-{axis}", "scale", f"{axis.upper()} 轴刻度", axis=axis)
        ax.tick_params(length=0, pad=6, colors="#425651")
        ax.spines[:].set_visible(False)
        if "palette" not in editors.definition["editors"]:
            ax.set_axisbelow(True)
            ax.grid(axis="x" if editors.definition["fields"]["y"] == "category" else "y", color="#DFE7E3", linewidth=.8)
            ax.spines["bottom"].set_visible(True)
            ax.spines["bottom"].set_color("#BFCBC5")
        series = RENDERERS[kind](ax, style, records, editors)
        for axis in ("x", "y"):
            if editors.definition["fields"][axis] == "number":
                numeric_axis(ax, axis, style["axes"][axis])
        fig.chart_series_colors = [{"key": key, "label": style.get("legendLabels", {}).get(key) or label,
                                    "color": series_color(style, key)} for key, _, label, _ in series]
        if series:
            settings["legend.visible"] = style.get("legend", {}).get("visible", True)
        if series and settings["legend.visible"]:
            keys, handles, labels, color_labels = zip(*series)
            display_labels = [style.get("legendLabels", {}).get(key) or name for key, name in zip(keys, labels)]
            legend = ax.legend(handles, display_labels, loc="lower left", bbox_to_anchor=(0, 1), ncols=4, frameon=False,
                               fontsize=9, borderaxespad=0)
            for key, label, handle in zip(keys, color_labels, legend.legend_handles):
                editors.tag(handle, f"series-{key.encode().hex()}", "seriesColor", label,
                            path=["colors", key], fallback=series_color(style, key))
            for key, name, text in zip(keys, labels, legend.get_texts()):
                editors.tag(text, f"legend-label-{key.encode().hex()}", "seriesLabel", "图例文字",
                            path=["legendLabels", key], fallback=name)
        settings["grid.visible"] = style.get("grid", {}).get("visible", "palette" not in editors.definition["editors"])
        if "grid" in style:
            for axes in fig.axes[:2] if kind == "histogramColorbar" else [ax]:
                if settings["grid.visible"]:
                    axes.grid(True, color="#DFE7E3", linewidth=.8)
                else:
                    axes.grid(False)
        figure_settings(fig, style, settings)
        return fig
    except BaseException:
        plt.close(fig)
        raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--style", required=True, type=json.loads)
    args = parser.parse_args()
    style = args.style
    with args.data.open(encoding="utf-8-sig", newline="") as source:
        headers, *rows = csv.reader(source, strict=True)
    records = validate(headers, rows, style)
    editors = SvgEditors(CHART_TYPES[style["type"]], style["mapping"])
    fig = build_figure(style, records, editors)
    import matplotlib.pyplot as plt
    try:
        description = {"dataSha256": digest(args.data.read_bytes()), "targets": editors.targets, "settings": fig.chart_settings, "seriesColors": fig.chart_series_colors}
        fig.savefig(args.output, format="svg", dpi=150,
                    metadata={"Date": None, "Description": json.dumps(description, ensure_ascii=False)})
    finally:
        plt.close(fig)


if __name__ == "__main__":
    main()
