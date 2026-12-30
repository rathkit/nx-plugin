'use strict';
const { joinPathFragments, readJson, updateJson } = require('@nx/devkit');
const { addToWorkspace } = require('./layout');

const CONFIG_FILES = ['mjs', 'js', 'cjs'].map((e) => `rathkit.config.${e}`);
const CONFIG_TEXT = '// Options for rkp (Rathkit Pack), run by Nx through @rathkit/nx-plugin. An empty object takes the defaults.\nexport default {};\n';

/** Whether the project in `root` has a config file for rkp, which is what makes it one that rkp builds. */
const hasConfig = (tree, root) => CONFIG_FILES.some((f) => tree.exists(joinPathFragments(root, f)));
const writeConfig = (tree, root) => {
  const file = joinPathFragments(root, 'rathkit.config.mjs');
  tree.write(file, CONFIG_TEXT);
  return file;
};

/** Leaves folders called `name` out of git. */
function ignore(tree, name) {
  if (!tree.exists('.gitignore')) return;
  const text = tree.read('.gitignore', 'utf-8');
  if (!text.split(/\r?\n/).some((line) => [name, `${name}/`, `**/${name}`].includes(line.trim()))) tree.write('.gitignore', `${text.replace(/\n*$/, '\n')}${name}\n`);
}

/** Where the workspace's shared TypeScript options are, if it has any. */
const baseTsconfig = (tree) => ['tsconfig.base.json', 'tsconfig.json'].find((f) => tree.exists(f));

/** How a library says where its built files are. */
const LIBRARY_FIELDS = {
  files: ['dist'],
  main: './dist/index.cjs',
  module: './dist/index.mjs',
  types: './dist/index.d.ts',
  exports: { './package.json': './package.json', '.': { types: './dist/index.d.ts', import: './dist/index.mjs', require: './dist/index.cjs' } },
};

/** Writes the files every new project has: its package.json, its tsconfig.json, the config for rkp, and a project.json where Nx needs one. */
function writeProject(tree, place, { manifest, compilerOptions, projectType }) {
  const { dir, packageName, patterns, up } = place;
  const json = (file, value) => tree.write(`${dir}/${file}`, `${JSON.stringify(value, null, 2)}\n`);
  const { nx, ...fields } = manifest;
  if (patterns) {
    addToWorkspace(tree, patterns, dir);
    json('package.json', { name: packageName, version: '0.0.1', ...fields, ...(nx ? { nx } : {}) });
  } else {
    json('package.json', { name: packageName, version: '0.0.1', ...fields });
    json('project.json', { $schema: `${up}node_modules/nx/schemas/project-schema.json`, name: place.short, projectType, sourceRoot: `${dir}/src`, ...nx });
  }
  const base = baseTsconfig(tree);
  // A workspace that type-checks with `tsc --build`: the declarations of each project go to a folder of their own, and the root lists the projects.
  const composite = base !== undefined && readJson(tree, base).compilerOptions?.composite === true;
  if (composite) {
    if (tree.exists('tsconfig.json') && Array.isArray(readJson(tree, 'tsconfig.json').references)) updateJson(tree, 'tsconfig.json', (root) => ({ ...root, references: [...root.references, { path: `./${dir}` }] }));
    ignore(tree, 'out-tsc');
  }
  json('tsconfig.json', {
    ...(base ? { extends: `${up}${base}` } : {}),
    // (Nx's base file is for packages compiled by tsc, one after the other; here a bundler reads the files.)
    compilerOptions: { module: 'esnext', moduleResolution: 'bundler', target: 'es2022', strict: true, skipLibCheck: true, ...(composite ? { outDir: './out-tsc' } : {}), ...compilerOptions },
    include: ['src'],
  });
  writeConfig(tree, dir);
}

/** Lets other projects import a library by its name from its source, in a workspace whose packages are not linked. */
function addPath(tree, packageName, file) {
  const base = baseTsconfig(tree);
  if (!base) {
    tree.write('tsconfig.base.json', `${JSON.stringify({ compilerOptions: { paths: { [packageName]: [`./${file}`] } } }, null, 2)}\n`);
    return;
  }
  updateJson(tree, base, (json) => {
    json.compilerOptions ??= {};
    json.compilerOptions.paths = { ...json.compilerOptions.paths, [packageName]: [json.compilerOptions.baseUrl === undefined ? `./${file}` : file] };
    return json;
  });
}

module.exports = { CONFIG_FILES, LIBRARY_FIELDS, addPath, baseTsconfig, hasConfig, ignore, writeConfig, writeProject };
