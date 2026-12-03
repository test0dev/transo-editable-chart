"""Adapt the original Transo waterfall rendering algorithm to the v1 CLI."""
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


def categorical_ticks(ax, axis, categories, field, style):
    labels = [str(value) for value in categories]
    aliases = style.get('aliases', {}).get(field, {})
    ticks = getattr(ax, f'set_{axis}ticks')(range(len(labels)), [aliases.get(label) or label for label in labels])
    for index, (tick, label) in enumerate(zip(ticks, labels)):
        bind(tick.label1, f'tick-{axis}-{index}', 'categoryLabel', '类别刻度',
             path=['aliases', field, label], fallback=label)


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
settings['bar.width'] = style.get('bar', {}).get('width', .8)
total = 0
colors = style.get('colors', {})
for index, row in enumerate(rows):
    value = float(row['change'])
    bar, = ax.bar(index, value, bottom=total, width=settings['bar.width'], color=colors.get('bars', '#317e78'))
    bind(bar, f'bar-{index}', 'seriesColor', '柱子颜色', path=['colors', 'bars'], fallback='#317e78')
    text = ax.text(index, total + value, f'{value:g}', ha='center', va='bottom')
    bind(text, f'value-{index}', 'value', 'Change', row=index, column='change')
    total += value
categorical_ticks(ax, 'x', [row['sample'] for row in rows], 'sample', style)
bind(ax.set_title(style.get('title', ''), loc='left', fontsize=font_size * 1.6, fontweight='bold', y=1.09, pad=7), 'chart-title', 'title', 'Chart title', path=['title'])
bind(ax.set_xlabel(style.get('xlabel', 'sample')), 'x-axis-title', 'axisTitle', 'X axis label', path=['xlabel'])
bind(ax.set_ylabel(style.get('ylabel', 'change')), 'y-axis-title', 'axisTitle', 'Y axis label', path=['ylabel'])
ax.margins(y=0.2)
set_scale(ax, 'y', style)
editable_legend(ax, [('bars', bar, 'change', colors.get('bars', '#317e78'))], style)
fig.savefig(args.output, format='svg', metadata={'Date': None, 'Description': json.dumps({'mapping': {'x': 'sample', 'y': 'change'}, 'targets': targets, 'settings': settings, 'dataSha256': hashlib.sha256(Path(args.data).read_bytes()).hexdigest()}, ensure_ascii=False)})
plt.close(fig)
