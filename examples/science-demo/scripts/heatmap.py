"""Pivot the original long-form gene expression table into a matrix."""
import argparse
import json
import hashlib
from pathlib import Path
import pandas as pd
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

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


def categorical_ticks(ax, axis, categories, field, style):
    labels = [str(value) for value in categories]
    aliases = style.get('aliases', {}).get(field, {})
    ticks = getattr(ax, f'set_{axis}ticks')(range(len(labels)), [aliases.get(label) or label for label in labels])
    for index, (tick, label) in enumerate(zip(ticks, labels)):
        bind(tick.label1, f'tick-{axis}-{index}', 'categoryLabel', '类别刻度',
             path=['aliases', field, label], fallback=label)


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
frame = pd.read_csv(args.data, encoding='utf-8-sig', dtype={'基因': str, '样本': str}, keep_default_na=False)
frame['表达量 (TPM)'] = pd.to_numeric(frame['表达量 (TPM)'], errors='raise')
rows = frame.to_dict('records')
genes = list(dict.fromkeys(row['基因'] for row in rows))
samples = list(dict.fromkeys(row['样本'] for row in rows))
lookup = {(row['基因'], row['样本']): (index, float(row['表达量 (TPM)'])) for index, row in enumerate(rows)}
matrix = frame.pivot_table(index='基因', columns='样本', values='表达量 (TPM)', aggfunc='last', sort=False)
matrix = matrix.reindex(index=genes, columns=samples).to_numpy()
fig, ax = plt.subplots(figsize=(width, height), layout='constrained')
ax.spines[:].set_visible(False)
ax.tick_params(length=0, pad=6)
heatmap = style.get('heatmap', {})
settings.update({'heatmap.min': heatmap.get('min'), 'heatmap.max': heatmap.get('max')})
if heatmap.get('min') is not None and heatmap.get('max') is not None and heatmap['min'] >= heatmap['max']:
    raise ValueError('The heatmap minimum must be below the maximum.')
image = ax.imshow(matrix, cmap=style.get('colormap', 'viridis'), aspect='auto',
                  vmin=heatmap.get('min'), vmax=heatmap.get('max'))
categorical_ticks(ax, 'x', samples, '样本', style)
categorical_ticks(ax, 'y', genes, '基因', style)
bind(ax.set_title(style.get('title', 'Gene expression'), loc='left', fontsize=font_size * 1.6, fontweight='bold', pad=16), 'chart-title', 'title', 'Chart title', path=['title'])
bind(ax.set_xlabel(style.get('xlabel', 'Sample')), 'x-axis-title', 'axisTitle', 'X axis label', path=['xlabel'])
bind(ax.set_ylabel(style.get('ylabel', 'Gene')), 'y-axis-title', 'axisTitle', 'Y axis label', path=['ylabel'])
for gene_index, gene in enumerate(genes if len(rows) <= 200 else []):
    for sample_index, sample in enumerate(samples):
        if (gene, sample) not in lookup:
            continue
        row_index, value = lookup[(gene, sample)]
        red, green, blue, _ = image.cmap(image.norm(value))
        text_color = 'white' if 0.299 * red + 0.587 * green + 0.114 * blue < 0.5 else '#222222'
        ax.text(sample_index, gene_index, f'{value:g}', ha='center', va='center', fontsize=font_size * .8, color=text_color)
        tile = ax.add_patch(Rectangle((sample_index - .5, gene_index - .5), 1, 1, facecolor='none', edgecolor='none', zorder=4))
        bind(tile, f'cell-{row_index}', 'value', f'{gene} / {sample}', row=row_index, column='表达量 (TPM)')
colorbar = fig.colorbar(image, ax=ax, pad=.035, fraction=.05)
colorbar.solids.set_rasterized(False)
bind(colorbar.solids, 'chart-palette', 'palette', '热图色带', path=['colormap'], fallback='viridis')
colorbar.set_label(style.get('paletteTitle') or 'Expression (TPM)')
bind(colorbar.ax.yaxis.label, 'palette-title', 'paletteTitle', '色标标题', path=['paletteTitle'], fallback='Expression (TPM)')
colorbar.outline.set_visible(False)
fig.savefig(args.output, format='svg', metadata={'Date': None, 'Description': json.dumps({'mapping': {'x': '样本', 'y': '基因', 'value': '表达量 (TPM)'}, 'targets': targets, 'settings': settings, 'dataSha256': hashlib.sha256(Path(args.data).read_bytes()).hexdigest()}, ensure_ascii=False)})
plt.close(fig)
