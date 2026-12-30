'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Copies `assets` (`{ input, glob, output, ignore }`, as other Nx executors have them; `input` from the workspace's root, `output` from the output folder). */
function copyAssets(assets, { workspaceRoot, outputAbs }) {
  for (const { input, glob = '**/*', output = '.', ignore = [] } of assets ?? []) {
    const from = path.resolve(workspaceRoot, input);
    const to = path.resolve(outputAbs, output.replace(/^\/+/, ''));
    if (to !== outputAbs && path.relative(outputAbs, to).startsWith('..')) throw new Error(`@rathkit/nx-plugin: the output "${output}" of an asset is outside the output folder`);
    if (!fs.existsSync(from)) continue;
    for (const file of filesOf(from)) {
      const name = file.split(path.sep).join('/');
      if (!path.posix.matchesGlob(name, glob) || ignore.some((pattern) => path.posix.matchesGlob(name, pattern))) continue;
      fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
      fs.copyFileSync(path.join(from, file), path.join(to, file));
    }
  }
}

function filesOf(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

module.exports = { copyAssets };
