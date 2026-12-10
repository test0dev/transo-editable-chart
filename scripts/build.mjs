import { build, transform } from 'esbuild'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve as resolvePath } from 'node:path'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

const CLIENT_PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
]

const cssInjectPlugin = {
  name: 'transo-chart-css-inject',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.css$/ }, (args) => ({
      path: resolvePath(args.resolveDir, args.path),
      namespace: 'tec-css',
    }))
    pluginBuild.onLoad({ filter: /.*/, namespace: 'tec-css' }, async (args) => {
      const rawCss = await readFile(args.path, 'utf8')
      const minified = await transform(rawCss, { loader: 'css', minify: true })
      const tagId = `${pkg.name}/${basename(args.path)}`
      const contents = [
        `const css = ${JSON.stringify(minified.code)};`,
        `const tagId = ${JSON.stringify(tagId)};`,
        "if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']') === null) {",
        "  const tag = document.createElement('style');",
        `  tag.dataset.plugin = ${JSON.stringify(pkg.name)};`,
        '  tag.dataset.pluginCss = tagId;',
        '  tag.textContent = css;',
        '  document.head.appendChild(tag);',
        '}',
      ].join('\n')
      return { contents, loader: 'js', resolveDir: dirname(args.path) }
    })
  },
}

await rm('lib', { recursive: true, force: true })
await mkdir('lib', { recursive: true })

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
})

const client = await build({
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  jsx: 'automatic',
  target: 'es2022',
  minify: true,
  define: {
    'process.env': '{}',
    'process.env.NODE_ENV': '"production"',
  },
  external: CLIENT_PLATFORM_MODULES,
  plugins: [cssInjectPlugin],
  write: false,
})

await writeFile(
  'lib/client.js',
  `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory(require){const module={exports:{}};const exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports;}});\n`,
)

await copyFile('skills/generating-editable-charts/references/chart.schema.json', 'lib/chart.schema.json')
