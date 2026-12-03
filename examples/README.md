# 可编辑图表示例

在仓库根目录运行 `npm ci` 和 `npm run dev`，然后打开[本地 Web 编辑器](http://127.0.0.1:6112/)。通过项目选择器打开下列示例。Vite 的本地 Node 服务通过 Pyodide 执行 Python 脚本，并将生成的 SVG 保存到项目中。首次绘图会下载固定版本的 Pyodide 运行时、Python 标准库、Matplotlib、pandas 及其依赖，并存入本地缓存。每个绘图工作线程都会显式加载 Matplotlib 和 pandas。

| 项目 | 内容 | 绘图依赖 |
| --- | --- | --- |
| `gallery` | 19 张可编辑图表，包括折线图、柱状图、分布图、热图和三维视图 | Matplotlib 和 NumPy |
| `science-demo` | RNA 浓度、双条件荧光时间序列和基因表达 | Matplotlib；热图使用 pandas 将源表转换为矩阵 |
| `waterfall` | 展示累计变化的瀑布图，支持编辑数值和系列颜色 | Matplotlib |

## 验证重新绘图

1. 选择 `science-demo` 项目，再选择 `heatmap`。
2. 打开 **Data Table**，修改一个表达量数值。保存单元格后返回 **Preview**。pandas 会重新构建矩阵，Matplotlib 随后生成 SVG，热图中的对应数值也会更新。
3. 双击图表标题并保存新标题。点击色条，选择其他色带。
4. 刷新页面。编辑器会从已保存的项目文件中恢复选中的数据集、修改后的数据、标题和色带。
5. 选择 `gallery` 项目中的折线图，通过坐标轴上方的图例修改系列颜色。选择 `waterfall`，验证仅依赖 Matplotlib 的自定义脚本。

编辑操作会修改 `examples/` 下的文件。可以将项目目录复制到其他位置，并把 `CHART_ROOT` 设置为该位置，在副本上试用。每份清单应与其 `dataset/`、`scripts/` 和 `outputs/` 目录一起保存。图集的绘图脚本还会读取同目录下的 `scripts/chart-types.json`。

仓库中的 SVG 可以直接预览，打开项目和数据表会跳过运行时下载。验证缓存时，先把 `CHART_CACHE_DIR` 指向一个空目录，启动服务并修改热图数值，确认 SVG 更新。随后停止服务、断开网络，使用同一缓存目录重新启动服务，再次修改数值。重新生成的 SVG 应保持可编辑，刷新页面后修改仍应保留。
