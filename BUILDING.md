# Building the chart plugin for Transo Desktop

## Before committing chart code

Work in the chart repository. On a fresh checkout, run `npm ci` with Node.js 24. The first rendering test downloads the pinned Pyodide runtime, Python standard library, Matplotlib, pandas and their dependencies as described in the [local editor setup](README.md#local-web-editor). After your final code edit, the build must succeed before you commit. If you change the code again, build the new revision before committing it.

```sh
npm run typecheck
npm test
```

`npm test` runs `npm run build` through the `pretest` script before it executes the tests. To run just the build, use `npm run build`. Commit the generated `lib/` directory alongside the source and dependency lockfile so Git installs can load the prebuilt plugin. Push the validated chart commit before another repository pins it.

## How Desktop picks up a chart version

The existing DSH integration still selects the original chart repository and package. Migrating it to `@transo/transo-editable-chart` requires a separate DSH change.

1. **Select the version.** On a Transo DSH feature branch, check out the published chart commit in `plugins/generating-editable-charts`. Stage that submodule path in the DSH repository and include the pointer update in its PR. Later pushes to the chart repository leave that selection in place.
2. **Install the workspace.** The DSH CLI depends on `@transo/transo-editable-chart` via `workspace:*`. pnpm resolves that name to the checked-out submodule. If an upgrade changes the workspace dependency graph, regenerate the DSH lockfile with `pnpm install` and include the update in the same PR.
3. **Build the App.** Desktop's bundle step runs the chart package's own `build` script first. Desktop then packages the resulting Host entry, client entry and web editor together with the Skill, JavaScript runner and Python plotting scripts. The runner downloads its pinned WebAssembly runtime, Python standard library and plotting packages into the user cache during the first editor initialization or command-line render. A failed chart build stops the Desktop build.
4. **Open a chart.** The Desktop profile enables the plugin by package name. Keep the entry in [cordis.patch.yml](cordis.patch.yml) as `./lib/index.js` so Cordis loads the code from the selected package. The plugin registers the `generating-editable-charts` Skill and the editor for workspace `*.chart.json` files. The chart plugin runs Matplotlib scripts through Pyodide. Verify that opening the editor shows a loading state until the packaged worker has downloaded and initialized the pinned Pyodide runtime, standard library, Matplotlib and pandas in its writable cache. Keep the project page open, wait more than 30 seconds, and verify a data edit reuses the initialized worker. Close the page and verify its worker is released. Then restart the App offline and verify initialization and data edits work through the retained disk cache.

To build the local unsigned App on an Apple Silicon Mac, run these commands from the Transo DSH checkout that contains the integration. The submodule update checks out the commits recorded by that DSH revision.

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm --filter @deepseek-ai/dsh-desktop run package:mac:arm64:unsigned --dir
```

The resulting App is at `apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/Transo.app`, relative to the DSH repository root.
