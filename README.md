# Transo Editable Chart

在 Transo DSH 桌面端或本地浏览器中打开 `*.chart.json`，即可查看和编辑 Matplotlib 图表。每张图对应一份 CSV 或 JSON 数据和一张 SVG 预览，也可以附带自定义 Python 绘图脚本。分享项目时，请复制整个项目目录，保留清单与 `dataset/`、`outputs/`、`scripts/` 的相对路径。

<a id="local-web-editor"></a>

## 本地 Web 编辑器

使用 Node.js 24 和 npm，在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

打开本地编辑器，在项目选择器里选 **science-demo → heatmap**。切到 **Data Table**，双击一个表达量数值，修改后按 Enter 保存。回到 **Preview**，即可看到用 pandas 和 Matplotlib 重新绘制的热图。项目选择器还提供包含 19 张图的 `gallery` 和瀑布图 `waterfall`。要直接打开一份清单，可以在链接中指定 `?project=…`。[打开本地编辑器](http://127.0.0.1:6112/) · [示例操作说明](examples/README.md)

### 编辑与导出

- **预览**：选择数据集即可查看已保存的 SVG。重新打开清单时，编辑器会恢复上次选中的数据集。
- **改图**：双击标签、数值刻度或可编辑的数据点可直接修改。点击柱形或图例色块可更改系列颜色，点击热图色标可更换配色。修改会自动保存并触发重绘。
- **改数据**：在 **Data Table** 中双击单元格，或选中后按 Enter 开始编辑。按 Enter 或离开单元格会保存，按 Esc 可取消。如果另一位编辑者已经保存了同一张图，编辑器会保留当前草稿并提示冲突。
- **设置**：点击齿轮打开设置抽屉，调整当前图支持的画布尺寸、字体、线条、坐标轴和图型参数。应用后保存到项目并重新绘图。打开旧项目时沿用已有设置，缺省字段使用默认值。自定义脚本通过 SVG 元数据声明支持的参数，旧脚本可继续使用原有的可编辑项和 PNG 导出。
- **导出**：点击「下载」展开格式菜单，再点击 SVG 或 PNG 即可下载对应文件。PNG 的像素尺寸由 SVG 画布的英寸尺寸乘以 DPI 决定，默认 150 DPI。仅调整 DPI 时直接保存导出设置。例如，宽 8 英寸、高 4 英寸的图在 150 DPI 下导出为 1200 × 600 像素。

### 绘图环境与离线缓存

浏览器把修改发送给本地 Vite 服务。服务在 Node.js 工作线程中通过 Pyodide 执行项目的 Python 绘图脚本，再把 SVG 写回项目目录。Pyodide 是编译为 WebAssembly 的 CPython。Skill 首次生成图表与编辑器重绘共用这一执行入口。项目保留可编辑的 `.py` 脚本。

首次打开编辑器或通过 Skill 生成图表时，执行器联网下载固定版本的 Pyodide 运行时、Python 标准库、Matplotlib、pandas 及其依赖，保存到本机缓存。编辑器先显示加载状态，完成 Pyodide 初始化并导入 Matplotlib 和 pandas 后，再开放图表和数据表操作。项目的辅助模块也可以直接使用这些绘图库。后续打开编辑器或生成图表会复用磁盘缓存，重启服务或切换项目后依然有效。要离线使用，先联网完成一次初始化。自定义脚本还有其他依赖时，也需提前运行该脚本准备依赖。

编辑器页面打开期间，服务保留同一个 Pyodide 工作线程。即使长时间没有操作，下次编辑也可以直接读取最新的脚本和数据并重绘。关闭页面或离开项目时，服务释放该线程。如果此时仍在初始化，服务会取消运行时文件下载和缓存锁等待，保留已经下载完成的文件。如果已经开始保存，则等这次修改写入或回滚后再释放线程。通过 Skill 命令行生成图表时，执行器完成一次绘图后退出。

macOS 的默认缓存目录为 `~/Library/Caches/Transo/editable-charts/`。每个 Pyodide 版本使用独立的子目录，可通过 `CHART_CACHE_DIR` 指定其他缓存位置。npm 依赖与插件安装包只交付执行器及所需的 JavaScript 代码。运行时、标准库和绘图库由执行器首次使用时下载。用户无需配置系统 Python、虚拟环境或 pip。

### 打开自己的项目

将 `CHART_ROOT` 指向单个项目目录或包含多个项目的目录，然后启动编辑器。

```sh
CHART_ROOT=/absolute/path/to/my-projects npm run dev
```

默认由 Vite 在同一进程中提供图表 API。要与独立的图表后端联调，可运行 `CHART_API_TARGET=http://127.0.0.1:6115/chart-base npm run dev`。Vite 会把 `/api/projects` 和 `/api/project` 转发到目标服务的指定路径下。

## 接入 DSH 桌面端

图表插件向 DSH 注册编辑器和 `generating-editable-charts` Skill。Skill 首次生成图表和编辑器重绘都使用同一个 Pyodide 执行入口。现有 DSH 集成仍使用原始图表仓库和包；切换到 `@transo/transo-editable-chart` 需要单独更新 DSH 集成并重新构建桌面应用。[Pyodide 执行入口](skills/generating-editable-charts/scripts/run.mjs) · [构建、提交与桌面端验证指南](BUILDING.md)

本地开发时，可先构建插件，再用桌面应用自带的 `dsh` 命令安装当前目录下的构建版本。在 macOS 上，先退出桌面应用，再从本仓库根目录运行以下命令。

```sh
npm run build
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "@transo/transo-editable-chart@link:$PWD"
```

重新启动桌面应用，打开图表所在的工作区，在文件列表（**Files**）中点击 `*.chart.json`。预览页会显示这份清单中的数据集。桌面端按照当前会话所属的工作区解析文件路径，与本地 Web 编辑器读写同一套项目文件。

## 单独使用 Skill

用户可以直接用自然语言要求图表，首次生成使用默认样式。画布宽高、字号、线宽等参数可在生成后通过设置抽屉调整。

在 DSH 中使用 Skill 生成图表时，源数据、Python 脚本、SVG 和项目清单会写入当前工作区内指定的目录。回复中的清单链接可以直接打开图表。

对于支持读写文件的其他智能体，将整个 Skill 目录复制到该智能体查找 Skill 的位置。无界面运行 DSH 时，项目内的路径为 `.dsh/skills/generating-editable-charts/`。单独复制 Skill 后，按绘图指南安装执行器的依赖。Skill 自带绘图脚本和 v1 清单的 JSON Schema，支持 Matplotlib 可导出为 SVG 的图形，包括子图、三维投影和组合图。[Skill 目录](skills/generating-editable-charts/) · [绘图指南](skills/generating-editable-charts/RENDERING.md)

例如，可以直接问：“帮我看看这份 CSV 里的荧光强度随时间怎么变。每个实验条件画一条线，我想在图上继续改。” 生成后，点击清单链接即可在编辑器中查看。

## 开发检查

```sh
npm run typecheck
npm test
```

项目文件和清单字段见 [v1 项目格式](PRODUCT.md)，验收条件见 [任务清单](TODO.md)。
