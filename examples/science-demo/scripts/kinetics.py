"""Plot both conditions from the source time-series data."""
import argparse
import csv
import json
import hashlib
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

plt.rcParams.update({'svg.fonttype': 'none', 'svg.hashsalt': 'transo-image', 'font.size': 10,
                     'text.color': '#23332F', 'axes.labelcolor': '#415550', 'axes.unicode_minus': False,
                     'text.parse_math': False})
targets = {}


def bind(artist, gid, editor, label, **binding):
    """Keep each visible SVG control tied to an explicit source field."""
    if hasattr(artist, 'get_text') and not artist.get_text():
        return
    artist.set_gid(gid)
    targets[gid] = {'editor': editor, 'label': label, **binding}


def numeric_axis(ax, axis, spec):
    from matplotlib.ticker import MultipleLocator
    get_range = getattr(ax, f"get_{axis}lim")
    set_range = getattr(ax, f"set_{axis}lim")
    lo, hi = get_range()
    lo = lo if spec.get("min") is None else spec.get("min")
    hi = hi if spec.get("max") is None else spec.get("max")
    if lo >= hi:
        raise ValueError(f"{axis.upper()} 轴下限必须小于上限（含自动范围）")
    set_range(lo, hi)
    step = spec.get("step")
    if step is not None:
        if step <= 0 or (hi - lo) / step > 200:
            raise ValueError(f"{axis.upper()} 轴刻度过密，请增大间隔")
        getattr(ax, axis + "axis").set_major_locator(MultipleLocator(step))


def set_scale(ax, axis, style):
    numeric_axis(ax, axis, style.get("axes", {}).get(axis, {}))
    bind(getattr(ax, axis + "axis"), f"scale-{axis}", "scale", f"{axis.upper()} 轴刻度", axis=axis)


def editable_legend(ax, series, style):
    if not style.get('legend', {}).get('visible', True):
        return
    labels = [style.get('legendLabels', {}).get(key) or label for key, _, label, _ in series]
    legend = ax.legend([item[1] for item in series], labels, loc='lower left',
                       bbox_to_anchor=(0, 1), ncols=4, frameon=False, fontsize=font_size * .9, borderaxespad=0)
    for (key, _, label, color), handle, text in zip(series, legend.legend_handles, legend.get_texts()):
        suffix = key.encode().hex()
        bind(handle, f'legend-color-{suffix}', 'seriesColor', f'{label} 颜色',
             path=['colors', key], fallback=matplotlib.colors.to_hex(color))
        bind(text, f'legend-label-{suffix}', 'seriesLabel', '图例文字',
             path=['legendLabels', key], fallback=label)


parser = argparse.ArgumentParser()
parser.add_argument('--data', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--style', required=True)
args = parser.parse_args()
style = json.loads(args.style)
figure = style.get('figure', {})
width = float(figure.get('width', 7.8))
height = float(figure.get('height', 4.1))
font_size = float(figure.get('fontSize', 10))
font_family = figure.get('fontFamily', 'DejaVu Sans')
if not (0 < width <= 50 and 0 < height <= 50 and 0 < font_size <= 72):
    raise ValueError('Use canvas dimensions up to 50 inches and font size up to 72 points.')
plt.rcParams.update({'font.family': font_family, 'font.size': font_size})
settings = {'figure.width': width, 'figure.height': height,
            'figure.fontFamily': font_family, 'figure.fontSize': font_size}
with open(args.data, encoding='utf-8-sig', newline='') as source:
    rows = list(csv.DictReader(source))
fig, ax = plt.subplots(figsize=(width, height), layout='constrained')
ax.tick_params(length=0, pad=6, colors='#425651')
ax.spines[:].set_visible(False)
ax.set_axisbelow(True)
grid_visible = style.get('grid', {}).get('visible', True)
settings.update({'grid.visible': grid_visible, 'legend.visible': style.get('legend', {}).get('visible', True)})
ax.grid(grid_visible, axis='y', **({'color': '#DFE7E3', 'linewidth': .8} if grid_visible else {}))
ax.spines['bottom'].set_visible(True)
ax.spines['bottom'].set_color('#BFCBC5')
line_style = style.get('line', {})
settings.update({'line.width': line_style.get('width', 2),
                 'line.style': line_style.get('style', '-'),
                 'line.marker': line_style.get('marker', 'o')})
legend_series = []
series_colors = []
for condition_index, condition in enumerate(dict.fromkeys(row['条件'] for row in rows)):
    series = sorted(((index, row) for index, row in enumerate(rows) if row['条件'] == condition), key=lambda entry: float(entry[1]['时间 (h)']))
    color = style.get('colors', {}).get(condition, ['#476C89', '#CB6346'][condition_index % 2])
    line, = ax.plot([float(row['时间 (h)']) for _, row in series], [float(row['荧光强度 (AU)']) for _, row in series], label=condition, color=color, marker=settings['line.marker'], markersize=5,
                    linewidth=settings['line.width'], linestyle=settings['line.style'])
    legend_series.append((condition, line, condition, color))
    series_colors.append({'key': condition, 'label': condition, 'color': matplotlib.colors.to_hex(color)})
    for row_index, row in series if len(rows) <= 200 else []:
        point, = ax.plot([float(row['时间 (h)'])], [float(row['荧光强度 (AU)'])], marker='o', markersize=9, alpha=0, linestyle='none', color=color)
        bind(point, f'point-{row_index}', 'value', f'{condition} fluorescence', row=row_index, column='荧光强度 (AU)', colorPath=['colors', condition])
bind(ax.set_title(style.get('title', ''), loc='left', fontsize=font_size * 1.6, fontweight='bold', y=1.09, pad=7), 'chart-title', 'title', 'Chart title', path=['title'])
bind(ax.set_xlabel(style.get('xlabel', 'Time (h)')), 'x-axis-title', 'axisTitle', 'X axis label', path=['xlabel'])
bind(ax.set_ylabel(style.get('ylabel', 'Fluorescence (AU)')), 'y-axis-title', 'axisTitle', 'Y axis label', path=['ylabel'])
editable_legend(ax, legend_series, style)
for axis in ('x', 'y'):
    set_scale(ax, axis, style)
fig.savefig(args.output, format='svg', metadata={'Date': None, 'Description': json.dumps({'mapping': {'x': '时间 (h)', 'y': '荧光强度 (AU)', 'group': '条件'}, 'targets': targets, 'seriesColors': series_colors, 'settings': settings, 'dataSha256': hashlib.sha256(Path(args.data).read_bytes()).hexdigest()}, ensure_ascii=False)})
plt.close(fig)
