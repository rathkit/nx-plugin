'use strict';
const { formatFiles, installPackagesTask, runTasksInSerial } = require('@nx/devkit');
const { placeProject } = require('../../lib/layout');
const { LIBRARY_FIELDS, addPath, writeProject } = require('../../lib/files');
const initGenerator = require('../init/generator');

/** `my-lib` as the name of a function: `myLib`. */
const functionName = (short) => {
  const name = short.replace(/[^a-zA-Z0-9]+(.)?/g, (_, next) => (next ?? '').toUpperCase());
  return /^[0-9]/.test(name) || !name ? `lib${name}` : name[0].toLowerCase() + name.slice(1);
};

/** A new library: ES module, CommonJS and declaration files, built by rkp. */
async function libraryGenerator(tree, options) {
  const place = placeProject(tree, options);
  const tasks = [await initGenerator(tree, { skipConfig: true, skipFormat: true, skipPackageJson: options.skipPackageJson, packVersion: options.packVersion, keepExistingVersions: true })];
  writeProject(tree, place, {
    projectType: 'library',
    manifest: { ...(options.publishable ? {} : { private: true }), type: 'module', ...LIBRARY_FIELDS },
    compilerOptions: { declaration: true },
  });
  tree.write(`${place.dir}/src/index.ts`, `export * from './lib/${place.short}';\n`);
  tree.write(`${place.dir}/src/lib/${place.short}.ts`, `export function ${functionName(place.short)}(): string {\n  return '${place.short}';\n}\n`);
  if (!place.patterns) addPath(tree, place.packageName, `${place.dir}/src/index.ts`);
  if (!options.skipFormat) await formatFiles(tree);
  if (place.patterns && !options.skipPackageJson) tasks.push(() => installPackagesTask(tree, true));
  return runTasksInSerial(...tasks);
}

module.exports = libraryGenerator;
module.exports.default = libraryGenerator;
module.exports.libraryGenerator = libraryGenerator;
