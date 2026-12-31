// The convert generator: on a tree, and in a real workspace whose projects are then built by rkp.
// Nx's own bundler packages need not be there: their targets are only read, and their config files run with stand-ins.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { cacheRoot, createWorkspace, freePort, nxBackground, rkpBin, sh, waitFor } from "./helpers/workspace.mjs";

const require = createRequire(import.meta.url);
const { readJson, readProjectConfiguration } = require("@nx/devkit");
const { FsTree } = require("nx/src/generators/tree");
const convert = require("../src/generators/convert/generator.js");
const quick = { skipFormat: true, skipPackageJson: true };

const folders = [];
after(() => folders.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A tree over files that are on the disk (a config file is run, so it has to be there). */
function treeOf(files) {
  mkdirSync(cacheRoot, { recursive: true });
  const root = mkdtempSync(join(cacheRoot, "convert-"));
  folders.push(root);
  for (const [file, content] of Object.entries({ "package.json": { name: "ws", private: true }, "nx.json": {}, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof content === "string" ? content : JSON.stringify(content));
  }
  return new FsTree(root, false);
}
const targetsOf = (tree, name) => readProjectConfiguration(tree, name).targets;
const page = '<!doctype html>\n<html>\n  <head>\n    <title>Shop</title>\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n';

const webpackApp = (root, more = {}) => ({
  [`${root}/project.json`]: {
    name: root.split("/").pop(),
    sourceRoot: `${root}/src`,
    projectType: "application",
    targets: {
      build: {
        executor: "@nx/webpack:webpack",
        outputs: ["{options.outputPath}"],
        defaultConfiguration: "production",
        options: { outputPath: `dist/${root}`, index: `${root}/src/index.html`, baseHref: "/", main: `${root}/src/main.ts`, assets: [`${root}/src/favicon.ico`, `${root}/src/assets`], styles: [`${root}/src/styles.css`], scripts: [], webpackConfig: `${root}/webpack.config.js`, ...more },
        configurations: {
          development: { optimization: false, sourceMap: true },
          production: { optimization: true, outputHashing: "all", sourceMap: false, fileReplacements: [{ replace: `${root}/src/environments/environment.ts`, with: `${root}/src/environments/environment.prod.ts` }] },
        },
      },
      serve: { executor: "@nx/webpack:dev-server", options: { buildTarget: "shop:build", port: 4301 } },
      lint: { executor: "nx:noop" },
    },
  },
  [`${root}/webpack.config.js`]: "const { composePlugins, withNx } = require('@nx/webpack');\nconst { withReact } = require('@nx/react');\nmodule.exports = composePlugins(withNx(), withReact());\n",
  [`${root}/src/index.html`]: page,
  [`${root}/src/main.ts`]: "document.getElementById('root')!.textContent = 'from the shop';\n",
  [`${root}/src/styles.css`]: "body { color: teal }\n",
  [`${root}/src/favicon.ico`]: "icon",
  [`${root}/src/assets/.gitkeep`]: "",
  [`${root}/src/assets/deep/a.txt`]: "a",
});

const nodeApp = (root, options = {}) => ({
  [`${root}/project.json`]: {
    name: root.split("/").pop(),
    projectType: "application",
    targets: {
      build: {
        executor: "@nx/esbuild:esbuild",
        outputs: ["{options.outputPath}"],
        defaultConfiguration: "production",
        options: { platform: "node", outputPath: `dist/${root}`, format: ["cjs"], bundle: false, main: `${root}/src/main.ts`, tsConfig: `${root}/tsconfig.app.json`, assets: [`${root}/src/assets`], esbuildOptions: { sourcemap: true, outExtension: { ".js": ".js" } }, ...options },
        configurations: { development: {}, production: { esbuildOptions: { sourcemap: false, outExtension: { ".js": ".js" } } } },
      },
    },
  },
  [`${root}/tsconfig.app.json`]: { compilerOptions: { target: "es2022", module: "esnext", moduleResolution: "bundler" } },
  [`${root}/src/main.ts`]: "import { sep } from 'node:path';\nconst say: string = 'api ' + sep.length;\nconsole.log(say);\n",
  [`${root}/src/assets/data.json`]: "{}",
});

/** A host and a remote as `@nx/react:host` of Nx 23 writes them, with configs in TypeScript. */
function federated() {
  const config = (name) => `import { composePlugins, withNx } from '@nx/webpack';\nimport { withModuleFederation } from '@nx/module-federation/webpack';\nimport config from './${name}';\nexport default composePlugins(withNx(), withModuleFederation(config, { dts: false }));\n`;
  const files = { ...webpackApp("apps/host", { webpackConfig: "apps/host/webpack.config.ts" }), ...webpackApp("apps/my_shop", { webpackConfig: "apps/my_shop/webpack.config.ts" }) };
  for (const name of ["host", "my_shop"]) {
    delete files[`apps/${name}/webpack.config.js`];
    files[`apps/${name}/webpack.config.ts`] = config("module-federation.config");
    files[`apps/${name}/project.json`].targets.serve.executor = "@nx/react:module-federation-dev-server";
  }
  files["apps/host/project.json"].targets.build.configurations.production.webpackConfig = "apps/host/webpack.config.prod.ts";
  files["apps/my_shop/project.json"].targets.serve.dependsOn = ["host:serve"];
  files["apps/host/webpack.config.prod.ts"] = config("module-federation.prod");
  files["apps/host/module-federation.prod.ts"] = "import base from './module-federation.config';\nexport default { ...base, remotes: [['my-shop', 'https://shop.example.com']] };\n";
  files["apps/host/module-federation.config.ts"] = "import type { ModuleFederationConfig } from '@nx/module-federation';\nconst config: ModuleFederationConfig = { name: 'host', remotes: ['my-shop', ['far', 'https://example.com/far/']], shared: (name, given) => (name === 'left-out' ? false : name === 'react' ? { ...given, eager: true } : undefined), additionalShared: ['extra'] };\nexport default config;\n";
  files["apps/my_shop/module-federation.config.ts"] = "export default { name: 'my_shop', exposes: { './Module': './src/remote-entry.ts' } };\n";
  files["apps/host/src/main.ts"] = "import { version } from 'react';\nimport 'left-out';\nimport { ui } from '@ws/ui';\nimport('my-shop/Module').then(({ shop }) => { document.getElementById('root')!.textContent = [ui, version, shop].join(' '); });\n";
  files["apps/my_shop/src/main.ts"] = "import('./remote-entry');\n";
  files["apps/my_shop/src/remote-entry.ts"] = "import { version } from 'react';\nexport const shop = 'from my shop ' + version;\n";
  files["package.json"] = { name: "ws", private: true, dependencies: { react: "19.3.1", "left-out": "1.0.0" } };
  files["tsconfig.base.json"] = { compilerOptions: { module: "esnext", moduleResolution: "bundler", target: "es2022", paths: { "@ws/ui": ["./libs/ui/src/index.ts"], "my-shop/Module": ["./apps/my_shop/src/remote-entry.ts"] } } };
  files["libs/ui/src/index.ts"] = "export const ui = 'with ui';\n";
  return files;
}

describe("convert on a tree", () => {
  test("@nx/webpack: a page is written, the files beside it go to public, configurations keep what differs", async () => {
    const tree = treeOf(webpackApp("apps/shop"));
    const { results } = await convert(tree, quick);
    const { build, serve, lint } = targetsOf(tree, "shop");
    assert.equal(build.executor, "@rathkit/nx-plugin:build");
    assert.equal(build.options.outputPath, "dist/apps/shop");
    assert.equal(build.options.entry, "index.html");
    assert.equal(build.defaultConfiguration, "production");
    assert.deepEqual(build.configurations.development, { sourcemap: true });
    assert.deepEqual(build.configurations.production, { minify: true, args: ["--entry-names=[name]-[hash]", "--asset-names=[name]-[hash]"] });
    assert.deepEqual(serve, { executor: "@rathkit/nx-plugin:serve", continuous: true, dependsOn: ["^build"], options: { entry: "index.html", hmr: true, port: 4301 } });
    assert.deepEqual(lint, { executor: "nx:noop" }, "other targets stay");
    const html = tree.read("apps/shop/index.html", "utf-8");
    assert.match(html, /<head>\n\s*<base href="\/" \/>/);
    assert.match(html, /<link rel="stylesheet" href="\.\/src\/styles\.css" \/>\n\s*<\/head>/);
    assert.match(html, /<script type="module" src="\.\/src\/main\.ts"><\/script>\n\s*<\/body>/);
    assert.equal(tree.read("apps/shop/public/favicon.ico", "utf-8"), "icon");
    assert.equal(tree.read("apps/shop/public/assets/deep/a.txt", "utf-8"), "a");
    assert.ok(!tree.exists("apps/shop/public/assets/.gitkeep"));
    assert.ok(tree.exists("apps/shop/src/index.html") && tree.exists("apps/shop/webpack.config.js"), "nothing is removed");
    assert.equal(results.shop.tool, "webpack");
    assert.equal(results.shop.notes.length, 1, results.shop.notes.join("\n"));
    assert.match(results.shop.notes[0], /apps\/shop\/public now: 2 files/);
  });

  test("@nx/rspack: the same project becomes the same targets", async () => {
    const files = webpackApp("apps/shop");
    const converted = async (own) => {
      const tree = treeOf(own);
      await convert(tree, quick);
      return { targets: targetsOf(tree, "shop"), page: tree.read("apps/shop/index.html", "utf8") };
    };
    const project = JSON.parse(JSON.stringify(files["apps/shop/project.json"]).replaceAll("@nx/webpack:webpack", "@nx/rspack:rspack").replaceAll("@nx/webpack:", "@nx/rspack:").replaceAll("webpackConfig", "rspackConfig").replaceAll("webpack.config", "rspack.config"));
    const { "apps/shop/webpack.config.js": config, ...others } = files;
    const rspack = await converted({ ...others, "apps/shop/project.json": project, "apps/shop/rspack.config.js": config.replace("@nx/webpack", "@nx/rspack") });
    assert.equal(rspack.targets.build.executor, "@rathkit/nx-plugin:build");
    assert.equal(rspack.targets.serve.executor, "@rathkit/nx-plugin:serve");
    assert.match(rspack.page, /<script type="module" src=/);
    assert.deepEqual(rspack, await converted(files));
  });
  test("what is not taken over is said", async () => {
    const files = webpackApp("apps/shop", { polyfills: "apps/shop/src/polyfills.ts", scripts: ["old.js"] });
    files["apps/shop/src/environments/environment.ts"] = "export const production = false;\n";
    files["apps/shop/webpack.config.js"] = "const { composePlugins, withNx } = require('@nx/webpack');\nclass Copies { apply() {} }\nmodule.exports = { plugins: [new Copies()], resolve: { alias: { old: 'new' } }, made: composePlugins(withNx(), (config) => config) };\n";
    const tree = treeOf(files);
    const { results } = await convert(tree, { ...quick, project: "shop" });
    const said = results.shop.notes.join("\n");
    for (const part of [/"scripts" are not taken over: old\.js/, /"polyfills" is not taken over/, /"fileReplacements" are not taken over: apps\/shop\/src\/environments\/environment\.ts/, /no longer run: Copies/, /has settings of its own/]) assert.match(said, part);
    assert.deepEqual(targetsOf(tree, "shop").build.options.alias, { old: "new" });
  });

  test("the app plugin of a config that Nx finds by itself", async () => {
    const files = webpackApp("apps/shop");
    files["apps/shop/project.json"] = { name: "shop", targets: {} };
    files["nx.json"] = { plugins: [{ plugin: "@nx/webpack/plugin", options: { buildTargetName: "pack", serveTargetName: "start" } }] };
    files["apps/shop/webpack.config.js"] = "const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');\nconst { join } = require('node:path');\nmodule.exports = { output: { path: join(__dirname, '../../dist/shop') }, devServer: { port: 4305 }, plugins: [new NxAppWebpackPlugin({ index: './src/index.html', main: './src/main.ts', styles: ['./src/styles.css'], optimization: process.env.NODE_ENV === 'production', outputHashing: 'all' })] };\n";
    const tree = treeOf(files);
    await convert(tree, quick);
    const targets = targetsOf(tree, "shop");
    assert.deepEqual([targets.pack.options.outputPath, targets.pack.options.minify, targets.pack.dependsOn], ["dist/shop", true, ["^pack"]]);
    assert.equal(targets.start.options.port, 4305);
  });

  test("@nx/esbuild: format, name of the file, assets and packages", async () => {
    const tree = treeOf(nodeApp("apps/api", { external: ["pg"], esbuildConfig: "x.js", generatePackageJson: true }));
    const { results } = await convert(tree, quick);
    const { build } = targetsOf(tree, "api");
    const { inputs, ...rest } = build;
    assert.ok(inputs.length > 3);
    assert.deepEqual(rest, {
      executor: "@rathkit/nx-plugin:build",
      cache: true,
      dependsOn: ["^build"],
      outputs: ["{options.outputPath}"],
      defaultConfiguration: "production",
      options: { entry: "src/main.ts", outputPath: "dist/apps/api", format: "cjs", outputFileName: "main.js", external: ["pg"], tsconfig: "apps/api/tsconfig.app.json", sourcemap: true, assets: [{ input: "apps/api", glob: "src/assets/**/*", output: "." }], args: ["--platform=node", "--packages=external"] },
      configurations: { development: {}, production: { sourcemap: false } },
    });
    assert.equal(results.api.notes.length, 3, results.api.notes.join("\n"));
  });

  test("a project that cannot be converted is left as it was", async () => {
    const files = { ...webpackApp("apps/shop"), ...nodeApp("apps/api") };
    files["apps/shop/index.html"] = page;
    const tree = treeOf(files);
    const { results } = await convert(tree, quick);
    assert.match(results.shop.failed, /apps\/shop\/index\.html is there already/);
    assert.equal(targetsOf(tree, "shop").build.executor, "@nx/webpack:webpack");
    assert.ok(!tree.exists("apps/shop/public/favicon.ico"));
    assert.equal(results.api.tool, "esbuild", "the others are converted");
    await assert.rejects(convert(tree, { ...quick, project: "shop" }), /"shop" was not converted/);
    await assert.rejects(convert(tree, { ...quick, project: "api" }), /no build with @nx\/vite/);
    await assert.rejects(convert(tree, { ...quick, project: "none" }), /there is no project "none"/);
  });

  test("module federation of Nx 23: the options go to a JSON file, and the host starts its remotes", async () => {
    const tree = treeOf(federated());
    const { results } = await convert(tree, quick);
    assert.equal(results.host.failed ?? results.my_shop.failed, undefined);
    assert.deepEqual(readJson(tree, "apps/host/module-federation.json"), {
      name: "host",
      remotes: { "my-shop": "my_shop@http://localhost:4301/remoteEntry.js", far: "far@https://example.com/far/remoteEntry.js" },
      shared: { react: { singleton: true, eager: true }, "@ws/ui": { singleton: true }, extra: { singleton: true } },
      dts: false,
    });
    assert.equal(readJson(tree, "apps/host/module-federation.production.json").remotes["my-shop"], "my_shop@https://shop.example.com/remoteEntry.js");
    assert.deepEqual(readJson(tree, "apps/my_shop/module-federation.json"), { name: "my_shop", filename: "remoteEntry.js", exposes: { "./Module": "./src/remote-entry.ts" }, shared: { react: { singleton: true } }, dts: false });
    const host = targetsOf(tree, "host");
    assert.equal(host.build.options.federation, "apps/host/module-federation.json");
    assert.equal(host.build.configurations.production.federation, "apps/host/module-federation.production.json");
    assert.equal(host.build.configurations.development.federation, undefined);
    assert.deepEqual(host.serve.dependsOn, ["^build", { projects: ["my_shop"], target: "serve" }]);
    assert.deepEqual([host.serve.options.hmr, host.serve.options.federation], [undefined, "apps/host/module-federation.json"]);
    assert.equal(targetsOf(tree, "my_shop").serve.dependsOn, undefined, "it does not start its host any more");
    assert.match(results.host.notes.join("\n"), /no longer from the module-federation\.config file[^]*no hot updates/);

    const files = federated();
    files["apps/host/module-federation.config.ts"] = files["apps/host/module-federation.config.ts"].replace("'my-shop'", "'nowhere'");
    assert.match((await convert(treeOf(files), quick)).results.host.failed, /its remote "nowhere" is not a project/);
  });

  test("a workspace without such builds is not changed", async () => {
    const tree = treeOf({ "apps/a/project.json": { name: "a", targets: { build: { executor: "nx:noop" } } } });
    await convert(tree, { skipFormat: true });
    assert.deepEqual(tree.listChanges(), []);
    assert.equal(readJson(tree, "package.json").devDependencies, undefined);
  });
});

describe("converted projects in a real workspace", { skip: rkpBin() ? false : "RATHKIT_PACK_BIN is not set" }, () => {
  test("Vite, webpack and esbuild projects are built by rkp, where they were before", () => {
    const vite = {
      "apps/site/project.json": { name: "site", targets: { build: { executor: "@nx/vite:build", outputs: ["{options.outputPath}"], defaultConfiguration: "production", options: { outputPath: "dist/apps/site" }, configurations: { development: { mode: "development" }, production: { mode: "production" } } }, serve: { executor: "@nx/vite:dev-server", options: { buildTarget: "site:build" } } } },
      "apps/site/vite.config.mts": "import { defineConfig } from 'vite';\nexport default defineConfig({ root: import.meta.dirname, server: { port: 4302 }, define: { __NAME__: JSON.stringify('site') }, build: { outDir: '../../dist/apps/site', emptyOutDir: true } });\n",
      "apps/site/index.html": page.replace("</body>", '<script type="module" src="/src/main.ts"></script></body>'),
      "apps/site/src/main.ts": "declare const __NAME__: string;\ndocument.title = 'from the ' + __NAME__;\n",
      "libs/tools/project.json": { name: "tools", targets: { build: { executor: "@nx/vite:build", options: { outputPath: "dist/libs/tools" } } } },
      "libs/tools/vite.config.mts": "export default { root: import.meta.dirname, build: { outDir: '../../dist/libs/tools', emptyOutDir: true, lib: { entry: 'src/index.ts', name: 'tools', fileName: 'index', formats: ['es'] } } };\n",
      "libs/tools/src/index.ts": "export const tools = (): string => 'from the tools';\n",
    };
    const ws = createWorkspace("convert", { ...vite, ...webpackApp("apps/shop"), ...nodeApp("apps/api") }, { extraDev: { vite: "8.0.0" } });
    const made = ws.nx("g", "@rathkit/nx-plugin:convert", "--no-interactive");
    assert.equal(made.status, 0, made.out);
    for (const [name, tool] of [["site", "vite"], ["tools", "vite"], ["shop", "webpack"], ["api", "esbuild"]]) assert.match(made.out, new RegExp(`${name}: rkp does the build of ${tool} now`));
    const targets = (dir) => JSON.parse(readFileSync(ws.path(dir, "project.json"), "utf8")).targets;
    assert.deepEqual(targets("apps/site").serve.options, { entry: "index.html", config: "apps/site/vite.config.mts", hmr: true, port: 4302 });
    assert.equal(targets("libs/tools").build.options.minify, undefined);

    const build = ws.nx("run-many", "-t", "build");
    assert.equal(build.status, 0, build.out);
    const text = (dir) => readdirSync(ws.path(dir), { recursive: true }).filter((f) => /\.m?js$/.test(f)).map((f) => readFileSync(ws.path(dir, f), "utf8")).join("\n");
    assert.match(text("dist/apps/site"), /from the/);
    assert.ok(existsSync(ws.path("dist/apps/site/index.html")));
    assert.match(text("dist/libs/tools"), /from the tools/);
    assert.match(text("dist/apps/shop"), /from the shop/);
    assert.ok(readdirSync(ws.path("dist/apps/shop")).some((f) => /^main-\w+\.js$/.test(f)), "names have a hash in production");
    for (const file of ["index.html", "favicon.ico", "assets/deep/a.txt"]) assert.ok(existsSync(ws.path("dist/apps/shop", file)), file);
    assert.equal(sh(ws.root, "node", ["dist/apps/api/main.js"]), "api 1\n");
    assert.ok(existsSync(ws.path("dist/apps/api/src/assets/data.json")));
    assert.ok(!existsSync(ws.path("dist/apps/api/main.js.map")));

    const second = ws.nx("run-many", "-t", "build");
    assert.match(second.out, /4 out of 4|4\/4 hit/, second.out);
  });

  test("a federated host and its remote build, and serving the host serves both", async () => {
    const files = federated();
    delete files["package.json"];
    files["apps/host/src/main.ts"] = files["apps/host/src/main.ts"].replace("import 'left-out';\n", "");
    const [first, second] = [await freePort(), await freePort()];
    for (const [name, port] of [["host", first], ["my_shop", second]]) {
      files[`apps/${name}/tsconfig.json`] = { extends: "../../tsconfig.base.json", include: ["src"] };
      files[`apps/${name}/project.json`].targets.serve.options.port = port;
    }
    files["apps/host/module-federation.config.ts"] = files["apps/host/module-federation.config.ts"].replace(", ['far', 'https://example.com/far/']", "").replace(", additionalShared: ['extra']", "");
    files["libs/ui/project.json"] = { name: "ui", sourceRoot: "libs/ui/src", projectType: "library" };
    const ws = createWorkspace("convert-federation", files, { extraDev: { react: "19.3.1" } });
    const made = ws.nx("g", "@rathkit/nx-plugin:convert", "--no-interactive");
    assert.equal(made.status, 0, made.out);
    assert.match(made.out, /host: rkp does the build of webpack now/);
    const options = JSON.parse(readFileSync(ws.path("apps/host/module-federation.json"), "utf8"));
    assert.deepEqual(options.shared, { "@ws/ui": { singleton: true } }, "the library is shared, and the remote is no library");
    assert.equal(options.remotes["my-shop"], `my_shop@http://localhost:${second}/remoteEntry.js`);

    const build = ws.nx("run-many", "-t", "build");
    assert.equal(build.status, 0, build.out);
    for (const file of ["host/index.html", "my_shop/index.html", "my_shop/remoteEntry.js"]) assert.ok(existsSync(ws.path("dist/apps", file)), file);
    const text = (dir) => readdirSync(ws.path(dir)).filter((f) => f.endsWith(".js")).map((f) => readFileSync(ws.path(dir, f), "utf8")).join("\n");
    assert.doesNotMatch(text("dist/apps/host"), /from my shop/, "the code of the remote is not in the host, though tsconfig has a path to it");
    const addresses = [...text("dist/apps/host").matchAll(/["'`]([^"'`]*:\/\/[^"'`]*\/remoteEntry\.js)["'`]/g)].map(([, address]) => address.replace("my_shop@", ""));
    assert.deepEqual([...new Set(addresses)], ["https://shop.example.com/remoteEntry.js"], "the address of production, and no other");

    const server = nxBackground(ws.root, ["serve", "host"]);
    try {
      const get = async (port, file) => { const answer = await fetch(`http://localhost:${port}/${file}`); return answer.ok && answer.text(); };
      assert.match(await waitFor(() => get(second, "remoteEntry.js"), { what: `the remote\n${server.output()}` }), /my_shop/);
      assert.match(await waitFor(() => get(first, ""), { what: "the host" }), /<script type="module"/);
    } finally {
      await server.stop();
    }
  });
});
