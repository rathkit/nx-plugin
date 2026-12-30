'use strict';
// Where a new project goes and what it is called, in the two kinds of workspaces Nx makes: one whose projects are packages the package
// manager links (`workspaces`, or pnpm-workspace.yaml), and one whose projects are found by a project.json and use each other through `paths`.
const { joinPathFragments, readJson, updateJson } = require('@nx/devkit');

const PNPM_FILE = 'pnpm-workspace.yaml';

/** The folders that are packages of the workspace, as patterns, or null when the package manager links nothing. */
function workspacePatterns(tree) {
  if (tree.exists(PNPM_FILE)) {
    const text = tree.read(PNPM_FILE, 'utf-8');
    const block = packagesBlock(text);
    return block ? [...block.text.matchAll(/(['"]?)([^\s'",[\]]+)\1(?=\s*(?:,|\]|#|\r?\n|$))/g)].map((m) => m[2]).filter((p) => p !== '-' && p !== 'packages:') : null;
  }
  if (!tree.exists('package.json')) return null;
  const { workspaces } = readJson(tree, 'package.json');
  return Array.isArray(workspaces) ? workspaces : workspaces?.packages ?? null;
}

/** The `packages:` list of a pnpm-workspace.yaml, in either way YAML has to write it. */
function packagesBlock(text) {
  const match = /^packages:[ \t]*(?:\[[^\]]*\]|(?:#[^\n]*)?(?:\r?\n(?:[ \t]*#[^\n]*|[ \t]*-[ \t][^\n]*|[ \t]*(?=\r?\n)))*)/m.exec(text);
  return match && { text: match[0], start: match.index, end: match.index + match[0].length };
}

const matches = (pattern, dir) => {
  const source = pattern.replace(/^\.\//, '').replace(/\/$/, '').split('/').map((part) => (part === '**' ? '.*' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))).join('/');
  return new RegExp(`^${source.replaceAll('/.*', '(?:/.*)?')}$`).test(dir);
};

const isPackage = (patterns, dir) => patterns.some((p) => !p.startsWith('!') && matches(p, dir)) && !patterns.some((p) => p.startsWith('!') && matches(p.slice(1), dir));

/** Makes `dir` a package of the workspace, with the folders beside it, when it is not one yet. */
function addToWorkspace(tree, patterns, dir) {
  if (isPackage(patterns, dir)) return;
  const parent = dir.split('/').slice(0, -1).join('/');
  const pattern = parent ? `${parent}/*` : dir;
  if (!tree.exists(PNPM_FILE)) {
    updateJson(tree, 'package.json', (json) => {
      if (Array.isArray(json.workspaces)) json.workspaces.push(pattern);
      else json.workspaces.packages = [...(json.workspaces.packages ?? []), pattern];
      return json;
    });
    return;
  }
  const text = tree.read(PNPM_FILE, 'utf-8');
  const block = packagesBlock(text);
  const inline = /^(packages:[ \t]*\[)([^\]]*)\]/.exec(block.text);
  const indent = /\n([ \t]*)-[ \t]/.exec(block.text)?.[1] ?? '  ';
  const changed = inline ? `${inline[1]}${inline[2].trim() ? `${inline[2].trim().replace(/,$/, '')}, ` : ''}'${pattern}']` : `${block.text.trimEnd()}\n${indent}- '${pattern}'`;
  tree.write(PNPM_FILE, text.slice(0, block.start) + changed + (inline ? '' : /\s*$/.exec(block.text)[0]) + text.slice(block.end));
}

const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

/** The folder, the name and the package name of a new project. The scope is that of the workspace's own package.json, as Nx's generators do it. */
function placeProject(tree, { directory, name }) {
  const dir = joinPathFragments(String(directory ?? '')).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!dir || dir === '.' || dir.startsWith('/') || dir.split('/').includes('..')) throw new Error('@rathkit/nx-plugin: say which folder of the workspace the project goes in, for example apps/web');
  if (tree.exists(dir) && tree.children(dir).length > 0) throw new Error(`@rathkit/nx-plugin: ${dir} already has files in it`);
  const short = name ?? dir.split('/').pop();
  const scope = tree.exists('package.json') ? /^(@[^/]+)\//.exec(readJson(tree, 'package.json').name ?? '')?.[1] : undefined;
  const packageName = short.startsWith('@') || !scope ? short : `${scope}/${short}`;
  if (!NAME.test(packageName)) throw new Error(`@rathkit/nx-plugin: "${packageName}" cannot be the name of a package`);
  return { dir, short: short.split('/').pop(), packageName, up: '../'.repeat(dir.split('/').length), patterns: workspacePatterns(tree) };
}

module.exports = { addToWorkspace, isPackage, placeProject, workspacePatterns };
