'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** The project's Vite, asked what a config file comes to. (A config is a program: it is run, as Nx does to find its tasks.) */
async function readViteConfig(file, workspaceRoot) {
  const dir = path.dirname(file);
  const vite = await import(pathToFileURL(require.resolve('vite', { paths: [dir, workspaceRoot] })).href);
  const environment = process.env.NODE_ENV;
  try {
    return await vite.resolveConfig({ configFile: file, root: dir, logLevel: 'silent' }, 'build', 'production', 'production');
  } finally {
    if (environment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = environment;
  }
}

/** The options of our build executor for a Vite config, which rkp goes on reading: its plugins, folders and names stay where they are. */
function viteOptions(config, { file, workspaceRoot }) {
  const outputPath = path.relative(workspaceRoot, path.resolve(config.root, config.build.outDir)).split(path.sep).join('/');
  const lib = Boolean(config.build.lib);
  return { app: true, config: file, outputPath, ...(config.build.minify !== false && !lib ? { minify: true } : {}) };
}

function viteServeOptions(config, { file }) {
  const { port, host, https } = config.server ?? {};
  const address = typeof host === 'string' && host !== 'localhost' ? { host } : host === true ? { host: '0.0.0.0' } : {};
  return { entry: 'index.html', config: file, hmr: true, ...(port ? { port } : {}), ...address, ...(https ? { https: true } : {}) };
}

/** Whether `@module-federation/vite` is among the plugins. */
const isFederated = (config) => config.plugins.some(({ name }) => /^(?:vite:)?module-federation/.test(name ?? ''));

module.exports = { isFederated, readViteConfig, viteOptions, viteServeOptions };
