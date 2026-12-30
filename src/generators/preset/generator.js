'use strict';
const applicationGenerator = require('../application/generator');

/** `create-nx-workspace NAME --preset=@rathkit/nx-plugin`: a new workspace with one application. */
async function presetGenerator(tree, options) {
  return applicationGenerator(tree, { directory: `apps/${options.appName ?? 'web'}`, framework: options.framework, packVersion: options.packVersion, skipFormat: options.skipFormat });
}

module.exports = presetGenerator;
module.exports.default = presetGenerator;
module.exports.presetGenerator = presetGenerator;
