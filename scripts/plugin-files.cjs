'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parts(file) {
  if (!file || /[\\:\0]/.test(file) || file.split('/').some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) {
    throw new Error('Invalid relative plugin path: ' + file);
  }
  return file.split('/');
}

function checked(root, file) {
  let current = root;
  for (const part of parts(file)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) {
      throw new Error('Link in plugin path: ' + file);
    }
  }
  return current;
}

function listFiles(root, relative = '') {
  const dir = relative ? checked(root, relative) : root;
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Expected a plugin directory: ' + dir);
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) return listFiles(root, file);
    if (!entry.isFile()) throw new Error('Unsupported plugin entry: ' + file);
    return [file];
  }).sort();
}

function validatePaths(plan) {
  const files = new Set(), directories = new Set();
  for (const { file } of plan) {
    const names = parts(file.toLowerCase());
    for (let i = 1; i < names.length; i++) directories.add(names.slice(0, i).join('/'));
    const key = names.join('/');
    if (files.has(key)) throw new Error('Duplicate plugin path: ' + file);
    files.add(key);
  }
  for (const dir of directories) {
    if (files.has(dir)) throw new Error('Plugin path is both a directory and file: ' + dir);
  }
}

function compareDirectory(dir, plan, checkout = false) {
  const actual = new Set(fs.existsSync(dir) ? listFiles(dir) : []);
  const differences = [];
  for (const { file, bytes } of plan) {
    if (!actual.delete(file)) {
      differences.push('missing ' + file);
      continue;
    }
    const installed = fs.readFileSync(checked(dir, file));
    if (bytes.equals(installed)) continue;
    // Git may check text out with CRLF on Windows. Binary assets and packed
    // artifacts must match byte for byte even on platforms with autocrlf.
    if (checkout && (/\.(?:[cm]?js|cs|json|md|py|svg|ya?ml)$/i.test(file) || file === 'LICENSE')) {
      const normalize = buffer => buffer.toString('latin1').replace(/\r\n/g, '\n');
      if (normalize(bytes) === normalize(installed)) continue;
    }
    differences.push('stale ' + file);
  }
  return differences.concat([...actual].map(file => 'extra ' + file));
}

function stage(dir, plan) {
  validatePaths(plan);
  for (const { file, bytes } of plan) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: 'wx' });
  }
  const errors = compareDirectory(dir, plan);
  if (errors.length) throw new Error('Staged plugin mismatch: ' + errors.join(', '));
}

// Only the generated directory participates in the swap. Both renames are
// on the same volume. If even rollback fails, keep the last good copy.
function replaceDirectory(target, plan) {
  const installed = fs.existsSync(target);
  if (installed) listFiles(target);
  const work = fs.mkdtempSync(path.join(path.dirname(target), '.sts-build-'));
  const next = path.join(work, 'next');
  const saved = path.join(work, 'previous');
  let preserve = false;
  try {
    stage(next, plan);
    if (installed) fs.renameSync(target, saved);
    try {
      fs.renameSync(next, target);
    } catch (error) {
      if (installed) {
        try { fs.renameSync(saved, target); }
        catch (restoreError) {
          preserve = true;
          throw new AggregateError([error, restoreError], 'Previous plugin retained at ' + saved);
        }
      }
      throw error;
    }
  } finally {
    if (!preserve) fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { checked, listFiles, validatePaths, compareDirectory, stage, replaceDirectory };
