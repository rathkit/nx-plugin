// The convert generator: on a tree, and in a real workspace whose projects are then built by rkp.
// Nx's own bundler packages need not be there: their targets are only read, and their config files run with stand-ins.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { cacheRoot, createWorkspace, rkpBin, sh } from "./helpers/workspace.mjs";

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

    const host = webpackApp("apps/host");
    host["apps/host/webpack.config.js"] = "const { withModuleFederation } = require('@nx/module-federation/webpack');\nmodule.exports = withModuleFederation({ name: 'host', remotes: [] });\n";
    assert.match((await convert(treeOf(host), quick)).results.host.failed, /module federation/);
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
});
