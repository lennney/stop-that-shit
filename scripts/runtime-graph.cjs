'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const { parse } = require('acorn');

function staticString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

function memberName(node) {
  return node?.type === 'MemberExpression' ? node.computed ? staticString(node.property) : node.property.name : null;
}

function isEntrypointComparison(node) {
  if (node?.type !== 'BinaryExpression' || !['===', '!==', '==', '!='].includes(node.operator)) return false;
  return [[node.left, node.right], [node.right, node.left]].some(([main, module]) =>
    main.type === 'MemberExpression' && main.object.type === 'Identifier' && main.object.name === 'require'
      && memberName(main) === 'main' && module.type === 'Identifier' && module.name === 'module');
}

function isPropertyName(node, parent) {
  return parent?.type === 'MemberExpression' && !parent.computed && parent.property === node
    || parent?.type === 'Property' && !parent.computed && !parent.shorthand && parent.key === node
    || ['MethodDefinition', 'PropertyDefinition'].includes(parent?.type) && !parent.computed && parent.key === node;
}

function collectImports({ id, source, imports }, resolve) {
  let syntax;
  try {
    if (id.endsWith('.json')) {
      JSON.parse(source);
      return;
    }
    syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
  } catch (error) {
    throw new SyntaxError(`Cannot parse ${id}: ${error.message}`, { cause: error });
  }
  function unsupported(node, usage = 'CommonJS require or module usage') {
    const line = source.slice(0, node.start).split('\n').length;
    throw new Error(`Unsupported ${usage} in ${id}:${line}. Use a direct static require, module.exports, or a require.main comparison.`);
  }
  function walk(node, parent, grandparent) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ImportExpression') unsupported(node, 'dynamic import');
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require') {
      const argument = node.arguments[0];
      const request = staticString(argument);
      if (node.optional || node.arguments.length !== 1 || typeof request !== 'string') unsupported(node);
      const directVersion = parent?.type === 'MemberExpression' && parent.object === node
        && !parent.optional && !parent.computed && parent.property.name === 'version';
      const dependency = resolve(request, id, directVersion);
      if (dependency) imports.push({ start: node.start, end: node.end, id: dependency });
    }
    if (node.type === 'Identifier' && node.name === 'module') {
      const exportsAccess = parent?.type === 'MemberExpression' && parent.object === node && memberName(parent) === 'exports';
      // The module shim supports exports and entrypoint comparisons, not
      // alternate loaders or aliases that escape static import discovery.
      if (!exportsAccess && !isEntrypointComparison(parent) && !isPropertyName(node, parent)) unsupported(node);
    }
    if (node.type === 'Identifier' && node.name === 'require') {
      const directCall = parent?.type === 'CallExpression' && parent.callee === node;
      const entrypointCheck = parent?.type === 'MemberExpression' && parent.object === node
        && isEntrypointComparison(grandparent);
      // Aliases and shadowed bindings cannot use the bundle's module loader.
      if (!directCall && !entrypointCheck && !isPropertyName(node, parent)) unsupported(node);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (const child of value) walk(child, node, parent);
      else if (value && typeof value === 'object') walk(value, node, parent);
    }
  }
  walk(syntax);
}

const nonPortablePath = /[\\:\0]/;

function sourcePath(id) {
  return id.startsWith('src/') && !id.split('/').includes('node_modules');
}

function resolveRelative(base, request, from, inspect) {
  const isFile = id => inspect(id, from)?.isFile();
  // Node does not append .cjs. A trailing slash or dot segment requests a directory.
  if (!/(^|\/)\.{0,2}$/.test(request)) {
    for (const suffix of ['', '.js', '.json', '.node']) {
      if (isFile(base + suffix)) return base + suffix;
    }
  }
  if (inspect(base, from)?.isDirectory()) {
    // A main field would need the directory manifest in copied runtimes, too.
    if (isFile(`${base}/package.json`)) {
      throw new Error(`Unsupported directory package.json for ${request} from ${from}`);
    }
    for (const name of ['index.js', 'index.json', 'index.node']) {
      if (isFile(`${base}/${name}`)) return `${base}/${name}`;
    }
  }
  throw new Error(`Cannot resolve bundled module ${request} from ${from}`);
}

function collectRuntime(root, entries) {
  const modules = new Map();
  const stats = new Map();
  if (!fs.lstatSync(root).isDirectory()) throw new Error(`Expected a non-link runtime directory: ${root}`);
  for (const id of entries) {
    if (nonPortablePath.test(id) || id !== path.posix.normalize(id)
        || !(sourcePath(id) || id === 'hooks/stop-that-shit.cjs' || id === 'dsh/lib/bridge.cjs')) {
      throw new Error(`Unsupported runtime entry: ${id}`);
    }
  }

  // Inspect each parent before its children. Resolving real paths first would
  // silently follow a linked directory, including one pointing back into src.
  function inspect(id, from) {
    if (stats.has(id)) return stats.get(id);
    const parent = path.posix.dirname(id);
    if (parent !== '.' && !inspect(parent, from)?.isDirectory()) return;
    const stat = fs.lstatSync(path.join(root, id), { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink !== 1)) {
      throw new Error(`Unsupported link at ${id} from ${from}`);
    }
    stats.set(id, stat);
    return stat;
  }

  function collect(id, from) {
    if (modules.has(id)) return id;
    if (!['', '.js', '.cjs', '.json'].includes(path.posix.extname(id))) {
      throw new Error(`Unsupported runtime loader for ${id} from ${from}`);
    }
    const file = path.join(root, id);
    if (!inspect(id, from)?.isFile()) {
      throw new Error(`Cannot resolve bundled module ${id} from ${from}`);
    }
    const source = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
    const record = { id, file, source, imports: [] };
    modules.set(id, record);
    collectImports(record, resolve);
    return id;
  }

  function resolve(request, from, directVersion) {
    if (isBuiltin(request)) return null;
    if (!/^\.{1,2}(\/|$)/.test(request)) {
      throw new Error(`Unsupported external require ${request} from ${from}`);
    }
    // Check before normalization: ".." can hide a Windows separator.
    if (nonPortablePath.test(request)) {
      throw new Error(`Unsupported non-portable require ${request} from ${from}`);
    }
    const base = path.posix.join(path.posix.dirname(from), request).replace(/\/$/, '');
    if (base === 'package.json') {
      if (from !== 'src/runtime-audit.cjs' || request !== '../package.json' || !directVersion) {
        throw new Error(`Unsupported package.json access from ${from}`);
      }
      return collect(base, from);
    }
    if (base !== 'src' && !sourcePath(base) && !entries.includes(base)) {
      throw new Error(`Unsupported require outside runtime sources: ${request} from ${from}`);
    }
    const id = resolveRelative(base, request, from, inspect);
    if (!sourcePath(id) && !entries.includes(id)) {
      throw new Error(`Unsupported runtime dependency ${id} from ${from}`);
    }
    return collect(id, from);
  }

  for (const entry of entries) collect(entry, entry);
  return modules;
}

module.exports = { collectRuntime };
