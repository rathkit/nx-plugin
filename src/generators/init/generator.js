'use strict';
const { addDependenciesToPackageJson, formatFiles, getProjects, joinPathFragments, readNxJson, updateNxJson } = require('@nx/devkit');
const { detectEntry } = require('../../lib/entry');
const { hasConfig, ignore, writeConfig } = require('../../lib/files');

const PLUGIN = '@rathkit/nx-plugin';
/**
 * The Pack a workspace gets: the version this plugin was tested with, or a later one of its line. It is no tag: a package manager that holds new
 * versions back takes the newest old one for `next`, which can be older than what the generators need.
 */
const PACK_VERSION = '^0.8.0-beta.0';

function pluginRegistered(nxJson) {
  return (nxJson.plugins ?? []).some((p) => (typeof p === 'string' ? p : p.plugin) === PLUGIN);
}

/** Projects with something rkp can build, no rathkit config yet and no build target of their own. */
function candidates(tree) {
  const found = [];
  for (const [name, config] of getProjects(tree)) {
    if (config.root === '.' || config.root === '') continue;
    if (config.targets?.build) continue;
    if (hasConfig(tree, config.root)) continue;
    if (detectEntry(config.root, { exists: (rel) => tree.exists(joinPathFragments(config.root, rel)) })) found.push(name);
  }
  return found;
}

async function initGenerator(tree, options = {}) {
  const nxJson = readNxJson(tree) ?? {};
  if (!pluginRegistered(nxJson)) {
    nxJson.plugins = [...(nxJson.plugins ?? []), PLUGIN];
    updateNxJson(tree, nxJson);
  }

  let task = () => {};
  if (!options.skipPackageJson && tree.exists('package.json')) {
    task = addDependenciesToPackageJson(tree, {}, { '@rathkit/pack': options.packVersion ?? PACK_VERSION }, undefined, options.keepExistingVersions === true);
  }

  const created = [];
  if (!options.skipConfig) {
    const projects = getProjects(tree);
    const requested = options.project === undefined ? candidates(tree) : [].concat(options.project);
    for (const name of requested) {
      const config = projects.get(name);
      if (!config) throw new Error(`@rathkit/nx-plugin: there is no project "${name}"`);
      if (hasConfig(tree, config.root)) continue;
      created.push(writeConfig(tree, config.root));
    }
  }

  ignore(tree, 'dist');

  if (!options.skipFormat) await formatFiles(tree);
  return task;
}

module.exports = initGenerator;
module.exports.default = initGenerator;
module.exports.initGenerator = initGenerator;
module.exports.PACK_VERSION = PACK_VERSION;
