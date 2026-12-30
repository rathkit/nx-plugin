'use strict';
const path = require('node:path');
const { getProjects, readJson } = require('@nx/devkit');

/** The name of a container is a variable of the page: Nx writes `_` for what a name cannot have. */
const containerName = (name) => name.replace(/^[^a-zA-Z_$]/, '_').replace(/[^a-zA-Z0-9_$]/g, '_');

/**
 * Nx's `module-federation.config` (and what the bundler's config adds to it) as options of `ModuleFederationPlugin`, which rkp reads from a JSON file.
 * As with Nx, a remote is the name of a project, whose port says where it is served, and the packages that the project imports are shared.
 */
function federationOptions({ config, more }, { projects, shared, note }) {
  const result = { name: containerName(config.name) };
  if (config.exposes) Object.assign(result, { filename: 'remoteEntry.js', exposes: config.exposes });
  const hosts = [];
  for (const remote of config.remotes ?? []) {
    const [name, address] = [].concat(remote);
    const project = projectOf(name, projects);
    if (project) hosts.push(project);
    let url = address;
    if (url === undefined) {
      if (!project) throw new Error(`its remote "${name}" is not a project of the workspace, and has no address`);
      const { port = 4201, host, ssl } = projects.get(project).targets?.serve?.options ?? {};
      url = `${host && /^https?:/.test(host) ? host.replace(/\/$/, '') : `http${ssl ? 's' : ''}://${host ?? 'localhost'}`}:${port}`;
    }
    if (!/^(?:promise|var|internal|script|module) |@/.test(url)) url = `${containerName(name)}@${/\.(?:m?js|json)(?:\?|$)/.test(url) ? url : `${url.replace(/\/$/, '')}/remoteEntry.js`}`;
    (result.remotes ??= {})[name] = url;
  }

  result.shared = {};
  for (const name of shared) {
    const settings = { singleton: true };
    const own = typeof config.shared === 'function' ? config.shared(name, settings) : undefined;
    if (own !== false) result.shared[name] = own ?? settings;
  }
  for (const extra of config.additionalShared ?? []) {
    if (typeof extra === 'string') result.shared[extra] = { singleton: true };
    else if (Array.isArray(extra)) result.shared[extra[0]] = extra[1];
    else result.shared[extra.libraryName] = extra.sharedConfig;
  }
  // (Nx writes no declarations unless it is asked to.)
  const given = { dts: false, ...(more ?? {}) };
  for (const [key, value] of Object.entries(given)) {
    if (JSON.stringify(value) === undefined) note(`"${key}" of the federation plugin is not taken over: it cannot be written as JSON`);
    else result[key] = value;
  }
  return { options: result, hosts };
}

const projectOf = (name, projects) => (projects.has(name) ? name : [...projects.keys()].find((other) => containerName(other) === containerName(name)));

const IMPORTS = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"]([^'"./][^'"]*)['"]/g;

/**
 * The packages and libraries that a project imports, itself or through libraries of the workspace: those that the root package.json has among its
 * dependencies, or the root tsconfig a path to. (Nx's project graph knows them only where `@nx/js` is installed.)
 */
function sharedPackages(tree, root) {
  const declared = new Set(Object.keys(readJson(tree, 'package.json').dependencies ?? {}));
  const base = ['tsconfig.base.json', 'tsconfig.json'].find((file) => tree.exists(file));
  const paths = (base && readJson(tree, base).compilerOptions?.paths) ?? {};
  const applications = [...getProjects(tree).values()].filter((project) => project.projectType === 'application').map((project) => `${project.root}/`);
  const found = new Set();
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir) || !tree.exists(dir)) return;
    seen.add(dir);
    for (const child of tree.children(dir)) {
      const at = path.posix.join(dir, child);
      if (!tree.isFile(at)) {
        if (child !== 'node_modules' && child !== 'dist') walk(at);
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/.test(child) || /\.(?:spec|test|stories)\./.test(child)) continue;
      // (What JSX is compiled to imports React.)
      if (/\.[jt]sx$/.test(child) && declared.has('react')) found.add('react');
      for (const [, specifier] of tree.read(at, 'utf-8').matchAll(IMPORTS)) {
        const library = paths[specifier]?.[0] && path.posix.normalize(paths[specifier][0]);
        if (library) {
          // A path to another application is a module of a remote.
          if (applications.some((application) => library.startsWith(application))) continue;
          found.add(specifier);
          walk(path.posix.dirname(library));
          continue;
        }
        const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
        if (declared.has(name)) found.add(name);
      }
    }
  };
  walk(path.posix.join(root, 'src'));
  return [...found].sort();
}

module.exports = { federationOptions, sharedPackages };
