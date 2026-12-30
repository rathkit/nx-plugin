'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { formatFiles, getProjects, joinPathFragments, logger, readJson, readNxJson, readProjectConfiguration, updateProjectConfiguration } = require('@nx/devkit');
const { buildInputs } = require('../../plugin/create-nodes');
const { esbuildOptions } = require('../../lib/convert/esbuild');
const { readConfig, webpackOptions } = require('../../lib/convert/webpack');
const { federationOptions, sharedPackages } = require('../../lib/convert/federation');
const { isFederated, readViteConfig, viteOptions, viteServeOptions } = require('../../lib/convert/vite');
const initGenerator = require('../init/generator');

const BUILDS = { '@nx/vite:build': 'vite', '@nx/webpack:webpack': 'webpack', '@nx/rspack:rspack': 'rspack', '@nx/esbuild:esbuild': 'esbuild' };
const SERVERS = { '@nx/vite:dev-server': 'vite', '@nx/webpack:dev-server': 'webpack', '@nx/rspack:dev-server': 'rspack', '@nx/react:module-federation-dev-server': 'webpack', '@nx/rspack:module-federation-dev-server': 'rspack' };
const PLUGINS = { vite: '@nx/vite/plugin', webpack: '@nx/webpack/plugin', rspack: '@nx/rspack/plugin' };
const EXTENSIONS = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'];
const BUILD = '@rathkit/nx-plugin:build';
const SERVE = '@rathkit/nx-plugin:serve';

const configFile = (tree, root, tool) => EXTENSIONS.map((e) => joinPathFragments(root, `${tool}.config.${e}`)).find((file) => tree.exists(file));

/** The arguments of a target that runs Vite as a command in the project's folder (as Nx's federation generators write it): `build`, or nothing. */
function viteCommand(target, root) {
  const { command, cwd = '.' } = target?.options ?? {};
  if (target?.executor !== 'nx:run-commands' || typeof command !== 'string' || path.posix.normalize(cwd).replace(/\/$/, '') !== root) return undefined;
  return /^(?:(?:pnpm(?: exec)?|npx|yarn|bunx) )?vite(?: (build|dev|serve))?$/.exec(command.trim())?.slice(1).map((name) => name ?? '')[0];
}

/** What builds a project: a target with an executor of Nx's or with Vite's command, or a config file one of Nx's plugins finds. */
function buildOf(tree, { root, targets = {} }) {
  for (const [name, target] of Object.entries(targets)) if (BUILDS[target.executor]) return { tool: BUILDS[target.executor], name, target };
  const command = Object.keys(targets).find((name) => viteCommand(targets[name], root) === 'build');
  if (command) return { tool: 'vite', name: command, serve: Object.keys(targets).filter((name) => ['', 'dev', 'serve'].includes(viteCommand(targets[name], root))) };
  const plugins = readNxJson(tree)?.plugins ?? [];
  for (const [tool, plugin] of Object.entries(PLUGINS)) {
    const entry = plugins.find((p) => (p.plugin ?? p) === plugin);
    const file = entry && configFile(tree, root, tool);
    const name = entry?.options?.buildTargetName ?? 'build';
    if (file && !targets[name]?.executor && !targets[name]?.command) return { tool, name, file, serve: [entry.options?.serveTargetName ?? 'serve', ...(tool === 'vite' ? [entry.options?.devTargetName ?? 'dev'] : [])] };
  }
  return null;
}

/** Only what differs from `base`: the options of a configuration of the target. */
function difference(base, changed) {
  const found = {};
  for (const [key, value] of Object.entries(changed)) if (JSON.stringify(value) !== JSON.stringify(base[key])) found[key] = value;
  // An option that a configuration turns off.
  for (const key of ['minify', 'sourcemap', 'dts']) if (base[key] !== undefined && changed[key] === undefined) found[key] = false;
  return found;
}

async function convertProject(tree, name, project) {
  const { root } = project;
  const found = buildOf(tree, project);
  if (!found) return null;
  const { tool, target } = found;
  const notes = new Set();
  const manifest = tree.exists(joinPathFragments(root, 'package.json')) ? readJson(tree, joinPathFragments(root, 'package.json')) : undefined;
  const ctx = {
    root,
    manifest,
    note: (text) => notes.add(text),
    read: (file) => tree.read(file, 'utf-8') ?? '',
    isFile: (file) => tree.exists(file) && tree.isFile(file),
    list: (dir) => listFiles(tree, dir),
    // The paths in a target are those of the workspace, the ones in a config file those of the project.
    place: (file) => (path.isAbsolute(file) ? path.relative(tree.root, file).split(path.sep).join('/') : path.posix.normalize(found.file ? path.posix.join(root, file) : file)),
  };
  let build;
  let serve;
  let configurations;
  let files = {};
  let remotes = [];

  if (tool === 'vite') {
    const file = found.file ?? target?.options?.configFile ?? configFile(tree, root, 'vite');
    if (!file) throw new Error(`there is no vite.config file in ${root}`);
    const config = await readViteConfig(path.join(tree.root, file), tree.root);
    build = viteOptions(config, { file, workspaceRoot: tree.root });
    if (!config.build.lib && !config.build.ssr) serve = viteServeOptions(config, { file });
    if (serve && isFederated(config)) {
      delete serve.hmr;
      ctx.note('with module federation a change reloads the page: there are no hot updates');
    }
    if (target?.options?.outputPath && path.posix.normalize(target.options.outputPath) !== build.outputPath) ctx.note(`the files go to ${build.outputPath}, as "build.outDir" of the config says, and no longer to ${target.options.outputPath}`);
    if (target?.configurations) configurations = Object.fromEntries(Object.entries(target.configurations).map(([key, { mode }]) => [key, mode ? { mode } : {}]));
    if (target?.options?.generatePackageJson) ctx.note('"generatePackageJson" is not done by rkp: no package.json is written to the output folder');
  } else if (tool === 'esbuild') {
    ({ build, configurations } = each(target, (options) => esbuildOptions(options, ctx)));
  } else {
    const own = found.file ?? target.options?.webpackConfig ?? target.options?.rspackConfig;
    let options = target?.options ?? {};
    let port;
    let federation;
    const federated = {};
    if (own && tree.exists(own)) {
      const read = await readConfig(path.join(tree.root, own));
      if (read.federation) {
        const shared = sharedPackages(tree, root);
        const optionsOf = ({ federation: given }) => {
          if (given.server) throw new Error('it is rendered on a server with module federation, which rkp does not do');
          return federationOptions(given, { projects: getProjects(tree), shared, note: ctx.note });
        };
        const made = optionsOf(read);
        const text = json(made.options);
        remotes = made.hosts;
        files['module-federation.json'] = text;
        federation = joinPathFragments(root, 'module-federation.json');
        ctx.note(`rkp reads the options of module federation from ${federation}, and no longer from the module-federation.config file`);
        ctx.note('with module federation a change reloads the page: there are no hot updates');
        // (Nx's generators write a second config for production, with the addresses there.)
        for (const [key, { webpackConfig, rspackConfig }] of Object.entries(target?.configurations ?? {})) {
          const other = webpackConfig ?? rspackConfig;
          if (!other || other === own || !tree.exists(other)) continue;
          const second = await readConfig(path.join(tree.root, other));
          const its = second.federation && json(optionsOf(second).options);
          if (!its || its === text) continue;
          files[`module-federation.${key}.json`] = its;
          federated[key] = joinPathFragments(root, `module-federation.${key}.json`);
        }
      }
      const app = (read.config.plugins ?? []).find((p) => /^NxApp(?:Webpack|Rspack)Plugin$/.test(p?.constructor?.name));
      if (found.file) {
        if (!app) throw new Error(`${own} does not use Nx's app plugin. rkp may be able to read it as it is: "rkp bundle --config ${path.posix.basename(own)}"`);
        const output = read.config.output?.path;
        options = { ...app.options, target: app.options.target ?? (typeof read.config.target === 'string' ? read.config.target : undefined), outputPath: app.options.outputPath ?? (output && path.resolve(tree.root, root, output)) };
      }
      const others = (read.config.plugins ?? []).filter((p) => p && !/^Nx/.test(p.constructor?.name ?? '')).map((p) => p.constructor?.name ?? 'a function');
      if (others.length) ctx.note(`these plugins of ${own} no longer run: ${others.join(', ')}`);
      if (read.custom || read.config.module?.rules?.length || read.config.externals) ctx.note(`${own} has settings of its own (rules, externals or a function that changes the config), which are not taken over`);
      port = read.config.devServer?.port;
      const alias = Object.entries(read.config.resolve?.alias ?? {}).filter(([, to]) => typeof to === 'string');
      if (alias.length) options = { ...options, alias: Object.fromEntries(alias) };
    }
    const convert = (given) => {
      const made = webpackOptions(given, ctx);
      files = { ...made.files, ...files };
      return given.alias ? { ...made.options, alias: given.alias } : made.options;
    };
    ({ build, configurations } = each({ options, configurations: target?.configurations }, convert));
    if (build.entry === 'index.html') serve = { entry: 'index.html', hmr: true, ...(port ? { port } : {}), ...(build.tsconfig ? { tsconfig: build.tsconfig } : {}), ...(build.alias ? { alias: build.alias } : {}) };
    if (federation) {
      build.federation = federation;
      for (const [key, file] of Object.entries(federated)) configurations[key].federation = file;
      if (serve) {
        serve.federation = federation;
        delete serve.hmr;
      }
    }
  }

  const taken = Object.keys(files).filter((file) => tree.exists(joinPathFragments(root, file)));
  if (taken.length) throw new Error(`${taken.map((file) => joinPathFragments(root, file)).join(', ')} is there already, and the converted project needs a file of its own there`);
  for (const [file, content] of Object.entries(files)) tree.write(joinPathFragments(root, file), typeof content === 'string' ? content : tree.read(content.copyOf));
  const copies = Object.values(files).filter((content) => typeof content !== 'string').map((content) => content.copyOf);
  if (copies.length) ctx.note(`files that go beside the page are read from ${root}/public now: ${copies.length === 1 ? copies[0] : `${copies.length} files`} copied there`);

  const targets = { ...project.targets };
  const library = Boolean(build.dts) || tool === 'vite';
  targets[found.name] = {
    ...(target ? { ...target } : {}),
    executor: BUILD,
    cache: true,
    dependsOn: target?.dependsOn ?? [`^${found.name}`],
    inputs: buildInputs({ outDir: path.posix.relative(root, build.outputPath) || 'dist', env: [] }, { workspaceRoot: tree.root, projectAbs: path.join(tree.root, root), library }),
    outputs: ['{options.outputPath}'],
    options: build,
    ...(configurations ? { configurations } : {}),
  };
  if (serve) {
    const names = found.serve ?? Object.keys(targets).filter((key) => SERVERS[targets[key].executor]);
    for (const key of names) {
      const old = targets[key]?.options ?? {};
      const before = targets[key]?.dependsOn ?? [`^${found.name}`];
      targets[key] = { executor: SERVE, continuous: true, dependsOn: remotes.length ? [...before, { projects: remotes, target: key }] : before, options: { ...serve, ...(old.port ? { port: old.port } : {}), ...(old.host && old.host !== 'localhost' ? { host: old.host } : {}) } };
    }
  }
  updateProjectConfiguration(tree, name, { ...project, targets });
  return { tool, notes: [...notes], remotes };
}

/** A host starts its remotes: a remote that starts its host too, as Nx writes it, would make a circle. */
function startOnce(tree, host, remotes) {
  for (const name of remotes) {
    const project = readProjectConfiguration(tree, name);
    let changed = false;
    for (const target of Object.values(project.targets ?? {})) {
      const left = target.dependsOn?.filter((other) => typeof other !== 'string' || other.split(':')[0] !== host);
      if (!left || left.length === target.dependsOn.length) continue;
      changed = true;
      if (left.length) target.dependsOn = left;
      else delete target.dependsOn;
    }
    if (changed) updateProjectConfiguration(tree, name, project);
  }
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The options of a target and of its configurations, converted. */
function each(target, convert) {
  const build = convert(target.options ?? {});
  if (!target.configurations) return { build };
  const configurations = {};
  for (const [name, more] of Object.entries(target.configurations)) configurations[name] = difference(build, convert({ ...target.options, ...more }));
  return { build, configurations };
}

function listFiles(tree, dir) {
  if (!tree.exists(dir)) return [];
  return tree.children(dir).flatMap((name) => {
    const at = joinPathFragments(dir, name);
    return tree.isFile(at) ? [name] : listFiles(tree, at).map((more) => `${name}/${more}`);
  });
}

/** Lets rkp do the builds that Vite, webpack, rspack and esbuild do through Nx's plugins. */
async function convertGenerator(tree, options = {}) {
  const projects = getProjects(tree);
  const asked = options.project === undefined ? [...projects.keys()] : [].concat(options.project);
  const results = {};
  for (const name of asked) {
    const project = projects.get(name);
    if (!project) throw new Error(`@rathkit/nx-plugin: there is no project "${name}"`);
    try {
      const done = await convertProject(tree, name, project);
      if (done) results[name] = done;
      else if (options.project !== undefined) throw new Error('no build with @nx/vite, @nx/webpack, @nx/rspack or @nx/esbuild was found in it');
    } catch (error) {
      if (options.project !== undefined) throw new Error(`@rathkit/nx-plugin: "${name}" was not converted: ${error.message}`, { cause: error });
      results[name] = { failed: error.message };
    }
  }
  for (const [name, { remotes }] of Object.entries(results)) if (remotes?.length) startOnce(tree, name, remotes);
  const converted = Object.values(results).filter((result) => !result.failed).length;
  const install = converted ? await initGenerator(tree, { skipConfig: true, skipFormat: true, skipPackageJson: options.skipPackageJson, packVersion: options.packVersion, keepExistingVersions: true }) : () => {};
  if (!options.skipFormat) await formatFiles(tree);
  const task = async () => {
    await install();
    for (const [name, { tool, notes, failed }] of Object.entries(results)) {
      if (failed) logger.warn(`${name}: not converted: ${failed}`);
      else logger.info([`${name}: rkp does the build of ${tool} now`, ...notes.map((note) => `  - ${note}`)].join('\n'));
    }
    if (!Object.keys(results).length) logger.info('There is no project with a build of @nx/vite, @nx/webpack, @nx/rspack or @nx/esbuild.');
  };
  return Object.assign(task, { results });
}

module.exports = convertGenerator;
module.exports.default = convertGenerator;
module.exports.convertGenerator = convertGenerator;
