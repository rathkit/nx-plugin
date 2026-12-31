# @rathkit/nx-plugin

An [Nx](https://nx.dev) plugin for [Rathkit Pack](https://github.com/rathkit/pack) (`rkp`), a JavaScript and TypeScript bundler written in Rust with zero dependencies.

**Status: beta.** Targets and options can change between 0.x releases. On npm under the `next` tag.

## Peer dependencies

`nx` and `@nx/devkit` are **peer dependencies**, because that is what an Nx plugin is: it runs inside the Nx of your workspace and uses its API,
so it must not bring a copy of its own. So is `@rathkit/pack`, the package that gives the `rkp` program. `@rathkit/nx-plugin` itself has no
dependencies (`pnpm check:zero-deps` enforces it).

| Peer | Versions | Why |
| --- | --- | --- |
| `nx` | 23 and 24 (the current and the previous major) | the plugin API, the task runner |
| `@nx/devkit` | the same as `nx` | the generators |
| `@rathkit/pack` | any (0.x is beta) | the `rkp` program the executors run |

`@rathkit/pack` is an optional peer, so a package manager does not install it by itself (left to itself it would pick the `latest` tag, which
is not a usable version of Pack). `nx add` and the generators add the Pack version that the plugin was tested with, or a later one
of its line; by hand, name it as below.

## Install

```
nx add @rathkit/nx-plugin
```

or by hand: `pnpm add -D @rathkit/nx-plugin@next '@rathkit/pack@^0.8.0-beta.0'` and add `"@rathkit/nx-plugin"` to `plugins` in `nx.json` (at the root of a
pnpm workspace, add `-w`).

## What it does

- **Inferred tasks** (`createNodes`): a project with a `rathkit.config.{mjs,js,cjs}` next to its `package.json` or `project.json` gets `build`, `serve` and
  `watch`, with inputs, outputs, caching and `dependsOn: ["^build"]` set. See [docs/spike-9.1.md](docs/spike-9.1.md) for how the inputs are chosen.
- **Executors** `@rathkit/nx-plugin:build` and `@rathkit/nx-plugin:serve` for targets written by hand in `project.json`.
- **Libraries**: a project whose `package.json` has `main`, `module`, `types` or `exports` (and no `index.html`) builds in library mode: ES module
  (`.mjs`) and CommonJS (`.cjs`) files, declaration files when `typescript` and a `tsconfig.json` are found, packages left external, and a
  `package.json` in the output folder with `main`, `module`, `types` and `exports` written by rkp. The output folder is the package to publish (`pnpm publish dist`).
  The project's own `package.json` is never edited by a build. For the other projects of the workspace to consume the library, point its own fields at `dist`:

  ```json
  { "files": ["dist"], "main": "./dist/index.cjs", "types": "./dist/index.d.ts",
    "exports": { ".": { "types": "./dist/index.d.ts", "import": "./dist/index.mjs", "require": "./dist/index.cjs" } } }
  ```

  A library is not served; `build` and `watch` are inferred, and the apps that use it get `dependsOn: ["^build"]`.

## Generators

| Command | What it makes |
| --- | --- |
| `pnpm create nx-workspace acme --preset=@rathkit/nx-plugin@next` | A new workspace with one React application (`--appName`, `--framework=none` for a page and a TypeScript file). |
| `nx g @rathkit/nx-plugin:application apps/web` | An application: a page, its script and styles, `build` (minified) and `serve` (with hot updates). `--framework=react` (the default) or `none`, `--port`. |
| `nx g @rathkit/nx-plugin:library libs/ui` | A library: ES module, CommonJS and declaration files. `--publishable` leaves out `"private": true`. |
| `nx g @rathkit/nx-plugin:configuration my-project` | Lets rkp build a project that is there already (`--library` gives its `package.json` the fields a library needs, if it has none of them). |
| `nx g @rathkit/nx-plugin:convert` | Lets rkp do the builds that `@nx/vite`, `@nx/webpack`, `@nx/rspack` and `@nx/esbuild` do. All such projects, or the one that is named. |

A new project is a package of the workspace when the package manager links them (`pnpm-workspace.yaml` or `workspaces`; the folder is added
to the list if nothing there covers it), and takes the scope of the root `package.json`. An application uses a library after
`"@acme/ui": "workspace:*"` is among its dependencies. In a workspace that links nothing, the project gets a `project.json`, and a library a line in
the `paths` of `tsconfig.base.json`. `--name` gives another name, `--dry-run` shows the files without writing them.

### Converting a workspace

`nx g @rathkit/nx-plugin:convert` finds the projects whose `build` has an executor of those packages, or is inferred by one of their plugins, and
writes the same build for rkp into the project's own targets: `build`, and `serve` for a page. Output folders, ports, configurations and file names
with hashes are taken over. No file is removed, so `git diff` shows the whole change.

- **Vite**: rkp goes on reading the `vite.config` file, with its plugins. This needs Pack 0.8 or newer: 0.7 writes nothing for a page that the
  config does not name.
- **webpack and rspack**: the options of the target, or of Nx's app plugin in the config file, are taken over. A project with a page gets an
  `index.html` of its own that names the styles and the script, and the files that go beside the page are copied to `public`.
- **esbuild**: the options and `esbuildOptions` are taken over.

For each project the generator prints what it did not take over, such as other webpack plugins, `fileReplacements` or `generatePackageJson`. A
project it cannot convert is left as it was, and the reason is printed.

### Module federation

Hosts and remotes that Nx's generators made are converted too, and need Pack 0.8 or newer:

- **Nx 24** (`@nx/react:consumer` and `provider`) with the Vite bundler: the options stay in the `vite.config` file. Projects made for rspack or
  rsbuild are not converted.
- **Nx 23** (`@nx/react:host` and `remote`), for webpack and rspack: the options of `module-federation.config` and what Nx adds to them (the
  address of each remote, the packages that are shared) are written to `module-federation.json` in the project, which is what rkp reads from then
  on. `nx serve` of a host serves its remotes too.

A change reloads the page; there are no hot updates with module federation. Applications that are rendered on a server are not converted.

## Targets written by hand

Without the plugin (or to override it), use the executors in a `project.json`. Options are in `src/executors/*/schema.json`; `args` passes any other
`rkp` flag as written. `nx.json` can set the shared parts once:

```json
{
  "targetDefaults": {
    "@rathkit/nx-plugin:build": {
      "cache": true,
      "dependsOn": ["^build"],
      "inputs": ["default", "^default", "!{projectRoot}/dist/**/*", { "externalDependencies": ["@rathkit/pack"] }],
      "outputs": ["{options.outputPath}"]
    }
  }
}
```

```json
{
  "name": "web",
  "targets": {
    "build": { "executor": "@rathkit/nx-plugin:build", "options": { "outputPath": "{projectRoot}/dist", "minify": true } },
    "serve": { "executor": "@rathkit/nx-plugin:serve", "options": { "port": 4200 } }
  }
}
```

The program is found from the `rkpBin` option, then the `RATHKIT_PACK_BIN` variable, then the installed `@rathkit/pack`, then `rkp` on `PATH`.
`outputPath` is deleted before a build (`"clean": false` keeps it).

## Develop

Node and pnpm versions are in `package.json` (`engines`, `packageManager`) and `.node-version`. Use pnpm, never npm or yarn.

```
pnpm install
pnpm check       # zero-deps check and the tests
```

The tests build real Nx workspaces in `.test-workspaces` (override with `RATHKIT_NX_TEST_DIR`), install `nx` and `@nx/devkit`
from the network, and need an `rkp` program: set `RATHKIT_PACK_BIN` to a release build of `rathkit/pack`
(`cargo build --release`); without it they are skipped. `RATHKIT_NX_VERSION` picks the Nx version (default 24.0.6); `RATHKIT_PACK_SPEC` picks how `@rathkit/pack` is
installed into the workspaces (default: the `npm/pack` folder of the checkout).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers the issue-first rule, signed commits with a sign-off ([DCO](DCO)), the
[AI policy](AI_POLICY.md), the [code of conduct](CODE_OF_CONDUCT.md), [governance](GOVERNANCE.md) and [members](MEMBERS.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
