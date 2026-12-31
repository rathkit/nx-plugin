// The application, library, configuration and preset generators: on a virtual tree, and in real workspaces that are then built.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";
import { NX_VERSION, cacheRoot, createWorkspace, nxRun, packPlugin, rkpBin, sh } from "./helpers/workspace.mjs";

const require = createRequire(import.meta.url);
const { addProjectConfiguration, readJson, readNxJson, updateJson, writeJson } = require("@nx/devkit");
const { createTreeWithEmptyWorkspace } = require("@nx/devkit/testing");
const application = require("../src/generators/application/generator.js");
const library = require("../src/generators/library/generator.js");
const configuration = require("../src/generators/configuration/generator.js");
const preset = require("../src/generators/preset/generator.js");
const quick = { skipFormat: true };

/** A workspace whose packages are linked by the package manager: `patterns` in package.json, or `yaml` as pnpm-workspace.yaml. */
function linked({ patterns, yaml, name = "@org/source" } = {}) {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, "package.json", { name, private: true, ...(patterns ? { workspaces: patterns } : {}) });
  if (yaml) tree.write("pnpm-workspace.yaml", yaml);
  writeJson(tree, "tsconfig.base.json", { compilerOptions: { strict: true } });
  return tree;
}

describe("application and library on a tree", () => {
  test("an application is a package of the workspace, with the workspace's scope", async () => {
    const tree = linked({ patterns: ["packages/*"] });
    await application(tree, { directory: "apps/web", port: 4300, ...quick });
    const manifest = readJson(tree, "apps/web/package.json");
    assert.equal(manifest.name, "@org/web");
    assert.equal(manifest.nx.targets.serve.options.port, 4300);
    assert.deepEqual(readJson(tree, "package.json").workspaces, ["packages/*", "apps/*"]);
    assert.ok(readJson(tree, "package.json").dependencies.react);
    assert.ok(readJson(tree, "package.json").devDependencies["react-refresh"], "components keep their state when they are edited");
    assert.equal(readJson(tree, "package.json").devDependencies["@rathkit/pack"], require("../src/generators/init/generator.js").PACK_VERSION);
    assert.ok(!tree.exists("apps/web/project.json"));
    assert.equal(readJson(tree, "apps/web/tsconfig.json").extends, "../../tsconfig.base.json");
    assert.ok(tree.exists("apps/web/rathkit.config.mjs"));
    assert.ok(readNxJson(tree).plugins.includes("@rathkit/nx-plugin"));
    assert.match(tree.read("apps/web/index.html", "utf-8"), /src="\.\/src\/main\.tsx"/);
  });

  test("without a framework there is no React", async () => {
    const tree = linked({ patterns: ["apps/*"] });
    await application(tree, { directory: "apps/plain", framework: "none", ...quick });
    assert.ok(tree.exists("apps/plain/src/main.ts"));
    assert.equal(readJson(tree, "package.json").dependencies?.react, undefined);
    assert.deepEqual(readJson(tree, "package.json").workspaces, ["apps/*"], "covered already");
    await assert.rejects(application(tree, { directory: "apps/x", framework: "cobol", ...quick }), /no framework "cobol"/);
  });

  test("pnpm-workspace.yaml gets the folder, in the style it is written in, and only when it is missing", async () => {
    const after = async (yaml, directory = "libs/ui") => {
      const tree = linked({ yaml });
      await library(tree, { directory, ...quick });
      return tree.read("pnpm-workspace.yaml", "utf-8");
    };
    assert.equal(await after("packages:\n  - 'packages/*'\n"), "packages:\n  - 'packages/*'\n  - 'libs/*'\n");
    assert.equal(await after("packages:\n- a/* # the first\n\nallowBuilds:\n  nx: true\n"), "packages:\n- a/* # the first\n- 'libs/*'\n\nallowBuilds:\n  nx: true\n");
    assert.equal(await after('packages: ["apps/*"]\nother: 1\n'), "packages: [\"apps/*\", 'libs/*']\nother: 1\n");
    assert.equal(await after("packages: []\n"), "packages: ['libs/*']\n");
    for (const same of ["packages:\n  - libs/*\n", "packages:\n  - 'libs/**'\n", "packages:\n  - libs/ui\n", "packages:\n  - '**'\n"]) assert.equal(await after(same), same);
    assert.equal(await after("packages:\n  - 'libs/*'\n", "libs/shared/ui"), "packages:\n  - 'libs/*'\n  - 'libs/shared/*'\n");
    assert.equal(await after("packages:\n  - 'x/*'\n", "tool"), "packages:\n  - 'x/*'\n  - 'tool'\n");
  });

  test("in a workspace that links nothing, a project.json names the project and a path finds the library", async () => {
    const tree = linked({ name: "ws" });
    await library(tree, { directory: "libs/date-tools", ...quick });
    await application(tree, { directory: "apps/web", framework: "none", ...quick });
    assert.equal(readJson(tree, "libs/date-tools/project.json").name, "date-tools");
    assert.equal(readJson(tree, "apps/web/project.json").targets.build.options.minify, true);
    assert.equal(readJson(tree, "apps/web/package.json").nx, undefined);
    assert.deepEqual(readJson(tree, "tsconfig.base.json").compilerOptions.paths, { "date-tools": ["./libs/date-tools/src/index.ts"] });
    assert.match(tree.read("libs/date-tools/src/lib/date-tools.ts", "utf-8"), /export function dateTools\(\)/);
  });

  test("a library says where its files are; publishable leaves out private", async () => {
    const tree = linked({ patterns: ["libs/*"] });
    await library(tree, { directory: "libs/a", ...quick });
    await library(tree, { directory: "libs/b", name: "@other/b", publishable: true, ...quick });
    assert.equal(readJson(tree, "libs/a/package.json").private, true);
    const b = readJson(tree, "libs/b/package.json");
    assert.equal(b.private, undefined);
    assert.equal(b.name, "@other/b");
    assert.equal(b.exports["."].import, "./dist/index.mjs");
  });

  test("a folder that is taken, outside the workspace, or no name for a package is refused", async () => {
    const tree = linked({ patterns: ["libs/*"] });
    tree.write("libs/taken/readme.md", "mine");
    await assert.rejects(library(tree, { directory: "libs/taken", ...quick }), /already has files/);
    for (const directory of ["../out", ".", "", "/abs", "libs/../.."]) await assert.rejects(library(tree, { directory, ...quick }), /which folder/);
    await assert.rejects(library(tree, { directory: "libs/My Lib", ...quick }), /cannot be the name/);
  });

  test("where tsc builds the projects, the root lists them and their declarations have a folder", async () => {
    const tree = linked({ patterns: ["libs/*"] });
    writeJson(tree, "tsconfig.base.json", { compilerOptions: { composite: true } });
    writeJson(tree, "tsconfig.json", { extends: "./tsconfig.base.json", files: [], references: [] });
    tree.write(".gitignore", "node_modules\n/dist");
    await library(tree, { directory: "libs/a", ...quick });
    await library(tree, { directory: "libs/b", ...quick });
    assert.deepEqual(readJson(tree, "tsconfig.json").references, [{ path: "./libs/a" }, { path: "./libs/b" }]);
    assert.equal(readJson(tree, "libs/a/tsconfig.json").compilerOptions.outDir, "./out-tsc");
    assert.equal(tree.read(".gitignore", "utf-8"), "node_modules\n/dist\ndist\nout-tsc\n");
  });

  test("the preset is a workspace with one application", async () => {
    const tree = linked({ yaml: "packages:\n  - 'packages/*'\n" });
    await preset(tree, { name: "acme", appName: "shop", ...quick });
    assert.ok(tree.exists("apps/shop/src/app.tsx"));
    assert.equal(tree.read("pnpm-workspace.yaml", "utf-8"), "packages:\n  - 'packages/*'\n  - 'apps/*'\n");
  });
});

describe("configuration on a tree", () => {
  const project = (files, targets = {}) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, "package.json", { name: "ws" });
    addProjectConfiguration(tree, "p", { root: "libs/p", targets });
    for (const [file, text] of Object.entries(files)) tree.write(`libs/p/${file}`, text);
    return tree;
  };

  test("lets rkp build a project; a library gets its fields, unless it has some", async () => {
    const tree = project({ "src/index.ts": "", "package.json": '{"name":"p","files":["dist","x"]}' });
    await configuration(tree, { project: "p", library: true, ...quick });
    assert.ok(tree.exists("libs/p/rathkit.config.mjs"));
    assert.equal(readJson(tree, "libs/p/package.json").main, "./dist/index.cjs");
    assert.deepEqual(readJson(tree, "libs/p/package.json").files, ["dist", "x"]);
    updateJson(tree, "libs/p/package.json", () => ({ name: "p", main: "./mine.js" }));
    await configuration(tree, { project: "p", library: true, ...quick });
    assert.deepEqual(readJson(tree, "libs/p/package.json"), { name: "p", main: "./mine.js" });
  });

  test("says why it cannot", async () => {
    await assert.rejects(configuration(project({ "src/main.ts": "" }, { build: { executor: "@nx/js:tsc" } }), { project: "p", ...quick }), /already has a build target \(@nx\/js:tsc\)/);
    await assert.rejects(configuration(project({}), { project: "p", ...quick }), /nothing to start from/);
    await assert.rejects(configuration(project({ "index.html": "", "src/index.ts": "", "package.json": "{}" }), { project: "p", library: true, ...quick }), /is an application/);
  });
});

const skip = rkpBin() ? false : "no rkp binary: set RATHKIT_PACK_BIN";
const generate = (ws, ...args) => {
  const run = ws.nx("g", ...args, "--no-interactive");
  assert.equal(run.status, 0, run.out);
};
const scripts = (ws, dir) => readdirSync(ws.path(dir), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => readFileSync(ws.path(dir, f), "utf8")).join("\n");

describe("generated projects in a real workspace", { skip }, () => {
  test("packages linked by pnpm: a library, and an application that uses it, build and pass the type check", () => {
    const ws = createWorkspace("generated", { "tsconfig.base.json": { compilerOptions: { strict: true, composite: true, emitDeclarationOnly: true, module: "nodenext", moduleResolution: "nodenext" } } });
    generate(ws, "@rathkit/nx-plugin:library", "libs/date-tools");
    generate(ws, "@rathkit/nx-plugin:application", "apps/web", "--framework=react");
    updateFile(ws, "apps/web/package.json", (json) => ({ ...json, dependencies: { "date-tools": "workspace:*" } }));
    sh(ws.root, "pnpm", ["install", "--no-frozen-lockfile"]);
    const app = readFileSync(ws.path("apps/web/src/app.tsx"), "utf8");
    require("node:fs").writeFileSync(ws.path("apps/web/src/app.tsx"), `import { dateTools } from 'date-tools';\n${app.replace("Welcome to", "{dateTools() + '!'} Welcome to")}`);
    const build = ws.nx("run", "web:build");
    assert.equal(build.status, 0, build.out);
    assert.ok(existsSync(ws.path("apps/web/dist/index.html")));
    assert.match(scripts(ws, "apps/web/dist"), /date-tools/);
    for (const file of ["index.mjs", "index.cjs", "index.d.ts"]) assert.ok(existsSync(ws.path("libs/date-tools/dist", file)), file);
    for (const dir of ["libs/date-tools", "apps/web"]) sh(ws.root, "pnpm", ["exec", "tsc", "--noEmit", "--composite", "false", "--emitDeclarationOnly", "false", "-p", dir]);
  });

  test("configuration takes the project as its first word, from the root of the workspace", () => {
    const ws = createWorkspace("configured", {
      "apps/site/package.json": { name: "site", private: true, type: "module" },
      "apps/site/index.html": '<!doctype html><html><body><script type="module" src="./src/main.ts"></script></body></html>\n',
      "apps/site/src/main.ts": 'console.log("configured");\n',
      "libs/tools/package.json": { name: "tools", version: "1.0.0", type: "module" },
      "libs/tools/src/index.ts": "export const tools = 1;\n",
    });
    generate(ws, "@rathkit/nx-plugin:configuration", "site");
    generate(ws, "@rathkit/nx-plugin:configuration", "tools", "--library");
    const build = ws.nx("run-many", "-t", "build");
    assert.equal(build.status, 0, build.out);
    assert.match(scripts(ws, "apps/site/dist"), /configured/);
    assert.ok(existsSync(ws.path("libs/tools/dist/index.mjs")));
  });

  test("nothing linked: the application takes the library from its source", () => {
    const ws = createWorkspace("generated-paths", { "pnpm-workspace.yaml": "allowBuilds:\n  nx: false\nstrictDepBuilds: false\nautoInstallPeers: false\n", "tsconfig.base.json": { compilerOptions: { strict: true } } });
    generate(ws, "@rathkit/nx-plugin:lib", "libs/date-tools");
    generate(ws, "@rathkit/nx-plugin:app", "apps/web", "--framework=none");
    require("node:fs").appendFileSync(ws.path("apps/web/src/main.ts"), "import { dateTools } from 'date-tools';\nconsole.log(dateTools());\n");
    const build = ws.nx("run-many", "-t", "build");
    assert.equal(build.status, 0, build.out);
    assert.match(scripts(ws, "apps/web/dist"), /date-tools/);
  });
});

describe("create-nx-workspace --preset=@rathkit/nx-plugin", { skip }, () => {
  test("makes a workspace whose application builds", () => {
    const top = join(cacheRoot, `preset-nx${NX_VERSION.replace(/\..*/, "")}`);
    rmSync(top, { recursive: true, force: true });
    mkdirSync(top, { recursive: true });
    sh(top, "pnpm", ["dlx", `create-nx-workspace@${NX_VERSION}`, "acme", `--preset=@rathkit/nx-plugin@file:${packPlugin()}`, "--appName=shop", "--nxCloud=skip", "--pm=pnpm", "--no-interactive"]);
    const root = join(top, "acme");
    const build = nxRun(root, ["run-many", "-t", "build"]);
    assert.equal(build.status, 0, build.out);
    assert.ok(existsSync(join(root, "apps/shop/dist/index.html")), build.out);
  });
});

const updateFile = (ws, file, change) => require("node:fs").writeFileSync(ws.path(file), JSON.stringify(change(JSON.parse(readFileSync(ws.path(file), "utf8"))), null, 2));
