'use strict';
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

const KIT = /^@nx\/(?:webpack|rspack|react|module-federation|angular-rspack)(?:\/|$)/;

/**
 * Reads a webpack or rspack config that Nx's generators wrote. Nx's own packages are stood in for: their plugins keep the options they are given,
 * where the real ones look for a project graph and for the bundler.
 */
async function readConfig(file) {
  const seen = { custom: 0 };
  const plugin = (name) => ({ [name]: class { constructor(options, more) { this.options = options ?? {}; this.more = more; } } })[name];
  const identity = Object.assign((config) => config, { fromNx: true });
  const kit = new Proxy({}, {
    get: (_, name) => {
      if (typeof name !== 'string' || name === '__esModule' || name === 'then') return undefined;
      if (/^[A-Z]/.test(name)) return plugin(name);
      if (name === 'composePlugins' || name === 'composePluginsSync') return (...steps) => { seen.custom += steps.filter((step) => !step?.fromNx).length; return () => ({ composed: true }); };
      if (/^withModuleFederation/.test(name)) return (config, more) => { seen.federation = { config, more, server: /SSR/.test(name) }; return identity; };
      return () => identity;
    },
  });
  const load = Module._load;
  const compiled = compileTypeScript(file);
  const known = new Set(Object.keys(require.cache));
  const environment = process.env.NODE_ENV;
  Module._load = function (request, ...rest) { return KIT.test(request) ? kit : load.call(this, request, ...rest); };
  process.env.NODE_ENV = 'production';
  try {
    delete require.cache[file];
    let config = require(file);
    config = config?.default ?? config;
    if (typeof config === 'function') config = config({ production: true }, { mode: 'production' });
    config = await config;
    if (Array.isArray(config)) throw new Error('it has several configurations');
    const federated = (config?.plugins ?? []).find((p) => p?.constructor?.name === 'NxModuleFederationPlugin');
    if (federated) seen.federation = { config: federated.options.config, more: federated.more, server: Boolean(federated.options.isServer) };
    return { config: config ?? {}, ...seen };
  } finally {
    Module._load = load;
    compiled.restore();
    for (const name of Object.keys(require.cache)) if (!known.has(name) && !name.includes(`${path.sep}node_modules${path.sep}`)) delete require.cache[name];
    if (environment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = environment;
  }
}

/**
 * Configs in TypeScript are compiled to CommonJS while one is read, by the workspace's own TypeScript: Node would load their imports as ES modules, which
 * the stand-ins do not reach, and does not find a file that is imported without its extension.
 */
function compileTypeScript(file) {
  const own = {};
  const restore = () => { for (const [key, handler] of Object.entries(own)) if (handler) Module._extensions[key] = handler; else delete Module._extensions[key]; };
  if (!/\.[cm]?ts$/.test(file)) return { restore };
  const ts = require(require.resolve('typescript', { paths: [path.dirname(file)] }));
  for (const key of ['.ts', '.mts', '.cts']) {
    own[key] = Module._extensions[key];
    Module._extensions[key] = (module, name) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(name, 'utf8'), { fileName: name.replace(/\.[cm]ts$/, '.ts'), compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
      module._compile(outputText, name, 'commonjs');
    };
  }
  return { restore };
}

/**
 * What Nx's webpack and rspack builds were told (`o`: the options of the executor, or those of `NxAppWebpackPlugin`), for our build executor. `ctx`: the
 * project's `root`, `read` and `note`, and `place`, which makes a path of the options one of the workspace. A page needs files of its own: they are in `files`.
 */
function webpackOptions(o, ctx) {
  const { note, place, root } = ctx;
  const inProject = (file) => path.posix.relative(root, place(file));
  const result = { outputPath: o.outputPath ? place(o.outputPath) : `${root}/dist` };
  const args = [];
  const files = {};
  const web = (o.target ?? 'web') === 'web' && o.index !== false && Boolean(o.index);

  if (web) {
    files['index.html'] = page(ctx.read(place(o.index)), { main: inProject(o.main), styles: (o.styles ?? []).map((s) => inProject(typeof s === 'string' ? s : s.input)), baseHref: o.baseHref });
    for (const asset of o.assets ?? []) Object.assign(files, publicFiles(asset, ctx));
    result.entry = 'index.html';
    if (['all', 'bundles'].includes(o.outputHashing ?? 'none')) args.push('--entry-names=[name]-[hash]');
    if (['all', 'media'].includes(o.outputHashing ?? 'none')) args.push('--asset-names=[name]-[hash]');
    if (o.scripts?.length) note(`"scripts" are not taken over: ${o.scripts.map((s) => s.input ?? s).join(', ')} can be imported by ${o.main}`);
  } else {
    result.entry = inProject(o.main);
    result.outputFileName = o.outputFileName ?? 'main.js';
    result.format = 'cjs';
    args.push(`--platform=${/^node|^async-node/.test(o.target ?? '') ? 'node' : 'browser'}`);
    if (/^node|^async-node/.test(o.target ?? '') && (o.externalDependencies ?? 'all') === 'all') args.push('--packages=external');
    else if (Array.isArray(o.externalDependencies) && o.externalDependencies.length) result.external = o.externalDependencies;
    if (o.assets?.length) result.assets = o.assets.map((asset) => copied(asset, ctx));
    if (o.generatePackageJson) note('"generatePackageJson" is not done by rkp: no package.json is written to the output folder');
  }
  if (o.optimization !== false && o.optimization !== undefined) result.minify = true;
  if (o.sourceMap) result.sourcemap = o.sourceMap === 'hidden' ? 'external' : true;
  if (o.deployUrl || o.publicPath) result.publicPath = o.deployUrl || o.publicPath;
  if (o.tsConfig) result.tsconfig = place(o.tsConfig);
  if (args.length) result.args = args;

  // (Nx's generators name environment files that they do not write.)
  const replaced = (o.fileReplacements ?? []).filter((r) => ctx.isFile(place(r.replace)));
  if (replaced.length) note(`"fileReplacements" are not taken over: ${replaced.map((r) => r.replace).join(', ')} is built as it is. "define", or .env files with --mode, can hold what differs`);
  if (o.additionalEntryPoints?.length) note(`"additionalEntryPoints" are not taken over: ${o.additionalEntryPoints.map((e) => e.entryPath ?? e).join(', ')}`);
  if (o.polyfills) note(`"polyfills" is not taken over: import ${o.polyfills} at the top of ${o.main}`);
  if (o.stylePreprocessorOptions) note('"stylePreprocessorOptions" is not taken over');
  return { options: result, files };
}

/** The page, with the style sheets and the script that webpack would put in. */
function page(text, { main, styles, baseHref }) {
  const has = (what) => text.includes(what);
  let html = text;
  const head = [];
  if (baseHref && !/<base\s/i.test(html)) head.push(`<base href="${baseHref}" />`);
  const links = styles.map((s) => `<link rel="stylesheet" href="./${s}" />`);
  if (head.length) html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (tag) => `${tag}\n    ${head.join('\n    ')}`) : `${head.join('\n')}\n${html}`;
  if (links.length) html = /<\/head>/i.test(html) ? html.replace(/[ \t]*<\/head>/i, (tag) => `    ${links.join('\n    ')}\n${tag}`) : `${links.join('\n')}\n${html}`;
  const script = `<script type="module" src="./${main}"></script>`;
  if (!has(`src="./${main}"`)) html = /<\/body>/i.test(html) ? html.replace(/[ \t]*<\/body>/i, (tag) => `    ${script}\n${tag}`) : `${html}\n${script}\n`;
  return html;
}

const isPattern = (text) => /[*?{[]/.test(text);

/** An asset as `{ input, glob, output }`, all from the workspace's root. A path keeps its place below the folder of the sources. */
function copied(asset, { place, root, isFile }) {
  if (typeof asset !== 'string') return { input: place(asset.input), glob: asset.glob, output: asset.output, ...(asset.ignore ? { ignore: asset.ignore } : {}) };
  const file = place(asset);
  const output = path.posix.relative(`${root}/src`, file);
  if (isPattern(file)) return { input: `${root}/src`, glob: output, output: '.' };
  return isFile(file) ? { input: path.posix.dirname(file), glob: path.posix.basename(file), output: path.posix.dirname(output) } : { input: file, glob: '**/*', output };
}

/** The files of an asset of a page, where rkp looks for files that go beside a page as they are: `public`. */
function publicFiles(asset, ctx) {
  const { input, glob, output, ignore = [] } = copied(asset, ctx);
  const files = {};
  for (const name of ctx.list(input)) {
    if (name.split('/').pop() === '.gitkeep' || !path.posix.matchesGlob(name, glob ?? '**/*') || ignore.some((pattern) => path.posix.matchesGlob(name, pattern))) continue;
    files[path.posix.join('public', output ?? '.', name)] = { copyOf: path.posix.join(input, name) };
  }
  return files;
}

module.exports = { readConfig, webpackOptions };
