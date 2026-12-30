'use strict';
const { addDependenciesToPackageJson, formatFiles, installPackagesTask, runTasksInSerial } = require('@nx/devkit');
const { placeProject } = require('../../lib/layout');
const { writeProject } = require('../../lib/files');
const initGenerator = require('../init/generator');

const REACT = { react: '^19.0.0', 'react-dom': '^19.0.0' };
// (react-refresh is what lets a component keep its state when its file is edited.)
const REACT_DEV = { '@types/react': '^19.0.0', '@types/react-dom': '^19.0.0', 'react-refresh': '^0.19.0' };

const page = (title, script) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./src/${script}"></script>
  </body>
</html>
`;
const STYLES = `body {
  font-family: system-ui, sans-serif;
  margin: 2rem;
}
`;

const SOURCES = {
  none: (title) => ({
    'index.html': page(title, 'main.ts'),
    'src/main.ts': `import './styles.css';\n\nconst root = document.querySelector<HTMLDivElement>('#root');\nif (root) root.innerHTML = '<h1>Welcome to ${title}</h1>';\n`,
    'src/styles.css': STYLES,
  }),
  react: (title) => ({
    'index.html': page(title, 'main.tsx'),
    'src/main.tsx': `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { App } from './app';\nimport './styles.css';\n\ncreateRoot(document.getElementById('root') as HTMLElement).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
    'src/app.tsx': `import { useState } from 'react';\n\nexport function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <main>\n      <h1>Welcome to ${title}</h1>\n      <button onClick={() => setCount(count + 1)}>Clicked {count} times</button>\n    </main>\n  );\n}\n`,
    'src/styles.css': STYLES,
  }),
};

/** A new application: a page, its script and styles, built and served by rkp. */
async function applicationGenerator(tree, options) {
  const framework = options.framework ?? 'react';
  if (!SOURCES[framework]) throw new Error(`@rathkit/nx-plugin: there is no framework "${framework}": ${Object.keys(SOURCES).join(' or ')}`);
  const place = placeProject(tree, options);
  const tasks = [await initGenerator(tree, { skipConfig: true, skipFormat: true, skipPackageJson: options.skipPackageJson, packVersion: options.packVersion, keepExistingVersions: true })];
  const react = framework === 'react';
  writeProject(tree, place, {
    projectType: 'application',
    manifest: {
      private: true,
      type: 'module',
      nx: { targets: { build: { options: { minify: true } }, serve: { options: { hmr: true, ...(options.port === undefined ? {} : { port: options.port }) } } } },
    },
    compilerOptions: { lib: ['es2022', 'dom', 'dom.iterable'], types: ['@rathkit/pack/client'], ...(react ? { jsx: 'react-jsx' } : {}) },
  });
  for (const [file, text] of Object.entries(SOURCES[framework](place.short))) tree.write(`${place.dir}/${file}`, text);
  if (react && !options.skipPackageJson) tasks.push(addDependenciesToPackageJson(tree, REACT, REACT_DEV, undefined, true));
  if (!options.skipFormat) await formatFiles(tree);
  // (The package manager has to link the new package, also when no dependency was added.)
  if (place.patterns && !options.skipPackageJson) tasks.push(() => installPackagesTask(tree, true));
  return runTasksInSerial(...tasks);
}

module.exports = applicationGenerator;
module.exports.default = applicationGenerator;
module.exports.applicationGenerator = applicationGenerator;
