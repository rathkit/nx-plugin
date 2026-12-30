'use strict';
const { formatFiles, joinPathFragments, readProjectConfiguration, updateJson } = require('@nx/devkit');
const { detectEntry } = require('../../lib/entry');
const { LIBRARY_FIELDS, hasConfig, writeConfig } = require('../../lib/files');
const initGenerator = require('../init/generator');

/** Lets rkp build a project that is there already. */
async function configurationGenerator(tree, options) {
  const { root, targets } = readProjectConfiguration(tree, options.project);
  const at = (file) => joinPathFragments(root, file);
  const exists = (file) => tree.exists(at(file));
  const own = targets?.build;
  if (own) {
    const what = own.executor ?? own.command ?? 'a command';
    if (String(what).startsWith('@rathkit/nx-plugin:')) return () => {};
    throw new Error(`@rathkit/nx-plugin: "${options.project}" already has a build target (${what}). Remove it first; a target of its own would win over the one rkp gets`);
  }
  if (!['package.json', 'project.json'].some(exists)) throw new Error(`@rathkit/nx-plugin: ${root} has neither a package.json nor a project.json`);
  if (!detectEntry(root, { library: options.library === true, exists })) throw new Error(`@rathkit/nx-plugin: there is nothing to start from in ${root}: add an index.html, a src/main.ts or a src/index.ts`);
  if (options.library) {
    if (!exists('package.json')) throw new Error(`@rathkit/nx-plugin: a library needs a package.json in ${root}`);
    if (exists('index.html')) throw new Error(`@rathkit/nx-plugin: ${root} has an index.html, so it is an application`);
    // What the project says about itself already is kept.
    updateJson(tree, at('package.json'), (json) => (['main', 'module', 'types', 'exports'].some((key) => json[key] !== undefined) ? json : { ...json, ...LIBRARY_FIELDS, files: json.files ?? LIBRARY_FIELDS.files }));
  }
  const task = await initGenerator(tree, { skipConfig: true, skipFormat: true, skipPackageJson: options.skipPackageJson, packVersion: options.packVersion, keepExistingVersions: true });
  if (!hasConfig(tree, root)) writeConfig(tree, root);
  if (!options.skipFormat) await formatFiles(tree);
  return task;
}

module.exports = configurationGenerator;
module.exports.default = configurationGenerator;
module.exports.configurationGenerator = configurationGenerator;
