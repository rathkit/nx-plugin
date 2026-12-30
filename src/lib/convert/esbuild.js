'use strict';
const path = require('node:path');

/** What `@nx/esbuild:esbuild` was told, as options of our build executor. `ctx`: the project's `root`, its package.json (`manifest`), and `note`. */
function esbuildOptions(o, ctx) {
  const own = o.esbuildOptions ?? {};
  const { note } = ctx;
  const inProject = (file) => path.posix.relative(ctx.root, file);
  const formats = [].concat(o.format ?? own.format ?? 'esm');
  const entries = [o.main, ...(o.additionalEntryPoints ?? [])].map(inProject);
  const args = [`--platform=${o.platform ?? 'node'}`];
  const result = { entry: entries.length === 1 ? entries[0] : entries, outputPath: o.outputPath, format: formats.length === 1 ? formats[0] : formats };

  const extension = own.outExtension?.['.js'] ?? (formats[0] === 'cjs' ? '.cjs' : '.js');
  if (entries.length === 1 && formats.length === 1) result.outputFileName = o.outputFileName ?? `${path.posix.basename(o.main).replace(/\.[^.]+$/, '')}${extension}`;
  else if (formats.length > 1) note(`two formats are written as ${path.posix.basename(entries[0]).replace(/\.[^.]+$/, '')}.mjs and .cjs: check the names in package.json`);
  if (o.thirdParty !== true) args.push('--packages=external');
  const external = [...new Set([...(o.external ?? []), ...(own.external ?? [])])];
  if (external.length) result.external = external;
  if (o.tsConfig) result.tsconfig = o.tsConfig;
  if (o.declaration ?? (ctx.manifest?.types !== undefined || ctx.manifest?.typings !== undefined)) result.dts = true;
  if (o.minify ?? own.minify) result.minify = true;
  const sourcemap = o.sourcemap ?? own.sourcemap;
  if (sourcemap) result.sourcemap = sourcemap;
  const target = o.target ?? own.target;
  if (target && target !== 'esnext') result.target = [].concat(target).join(',');
  if (o.deleteOutputPath === false) result.clean = false;
  if (o.assets?.length) result.assets = o.assets.map((asset) => copied(asset, ctx.root));
  for (const [from, to] of [['define', 'define'], ['loader', 'loader'], ['alias', 'alias'], ['conditions', 'conditions']]) if (own[from]) result[to] = own[from];
  if (own.jsx) args.push(`--jsx=${own.jsx === 'transform' ? 'classic' : own.jsx}`);
  if (own.jsxImportSource) args.push(`--jsx-import-source=${own.jsxImportSource}`);
  if (own.keepNames) args.push('--keep-names');
  for (const side of ['banner', 'footer']) for (const [kind, text] of Object.entries(own[side] ?? {})) args.push(`--${side}:${kind}=${text}`);
  result.args = args;

  if (o.bundle === false) note('the files were compiled one by one ("bundle": false); now they are bundled, and installed packages are left outside');
  if (o.outputHashing && o.outputHashing !== 'none') note('"outputHashing" is not taken over: --entry-names=[name]-[hash] in "args" does it');
  if (o.generatePackageJson) note('"generatePackageJson" is not done by rkp: no package.json is written to the output folder');
  if (o.excludeFromExternal?.length) note(`"excludeFromExternal" is not taken over: ${o.excludeFromExternal.join(', ')} stays outside with the other packages`);
  if (o.esbuildConfig) note(`${o.esbuildConfig} is not read: what it sets has to become options of the target`);
  const known = ['define', 'loader', 'alias', 'conditions', 'jsx', 'jsxImportSource', 'keepNames', 'banner', 'footer', 'external', 'format', 'minify', 'sourcemap', 'target', 'outExtension', 'logLevel', 'logLimit', 'color', 'charset', 'treeShaking', 'bundle'];
  const left = Object.keys(own).filter((name) => !known.includes(name));
  if (left.length) note(`these esbuildOptions are not taken over: ${left.join(', ')}`);
  return result;
}

/** An asset of `@nx/esbuild` (a path or pattern of the workspace, which keeps its place in the project) as `{ input, glob, output }`. */
function copied(asset, root) {
  if (typeof asset !== 'string') return { input: asset.input, glob: asset.glob, output: asset.output, ...(asset.ignore ? { ignore: asset.ignore } : {}) };
  const inside = path.posix.relative(root, asset);
  return { input: root, glob: /[*?{[]/.test(inside) || path.posix.extname(inside) ? inside : `${inside}/**/*`, output: '.' };
}

module.exports = { esbuildOptions };
