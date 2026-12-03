import { build } from 'esbuild'
import { build as buildWeb } from 'vite'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'

await mkdir('dist', { recursive: true })
await build({ entryPoints: ['src/index.ts'], outfile: 'dist/index.js', bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external' })
const client = await build({ entryPoints: ['src/client/index.tsx'], bundle: true, platform: 'browser', format: 'cjs', jsx: 'transform', tsconfigRaw: { compilerOptions: { jsx: 'react', esModuleInterop: true } }, target: 'es2022', external: ['react'], write: false })
await writeFile('dist/client.js', `window.__ModuleLoader__.load({id:'@transo/transo-editable-chart',factory(require){const module={exports:{}};const exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports;}});\n`)
await buildWeb()
await copyFile('skills/generating-editable-charts/references/chart.schema.json', 'dist/chart.schema.json')
