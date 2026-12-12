'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { planPlugin } = require('./plugin-plan.cjs');
const { stage, compareDirectory } = require('./plugin-files.cjs');

const root = path.resolve(__dirname, '..');
const plan = planPlugin(root, 'dsh');
const { name, version } = JSON.parse(plan.find(item => item.file === 'package.json').bytes);
const args = process.argv.slice(2);
const check = args.includes('--check');
const output = path.resolve(args.find(arg => arg !== '--check') || path.join(root, 'dist'));
const filename = `${name}-${version}.tgz`;
if (path.basename(filename) !== filename) throw new Error('Invalid DSH archive name');
const artifact = path.join(output, filename);

function run(command, args, options) {
  const result = spawnSync(command, args, { ...options, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

function pack(dir) {
  const args = ['pack', '--ignore-scripts', '--offline', '--loglevel=error'];
  const npm = process.env.npm_execpath;
  if (npm && path.basename(npm) === 'npm-cli.js') run(process.execPath, [npm, ...args], { cwd: dir });
  else run('npm', args, { cwd: dir, shell: process.platform === 'win32' });
}

function checkArchive(tarball, dir) {
  const expected = plan.map(item => 'package/' + item.file);
  const files = run('tar', ['-tf', tarball]).trim().split(/\r?\n/).sort();
  if (expected.length !== files.length || expected.some((name, i) => name !== files[i])) {
    throw new Error('Unexpected DSH archive contents: ' + files.join(', '));
  }
  run('tar', ['-xf', tarball, '-C', dir]);
  const errors = compareDirectory(path.join(dir, 'package'), plan);
  if (errors.length) throw new Error('DSH archive is out of sync: ' + errors.join(', '));
}

if (!check) fs.mkdirSync(output, { recursive: true });
const work = fs.mkdtempSync(path.join(check ? os.tmpdir() : output, '.sts-dsh-'));
try {
  const dir = path.join(work, 'stage');
  const candidate = check ? artifact : path.join(dir, filename);
  if (!check) {
    stage(dir, plan);
    pack(dir);
  }
  checkArchive(candidate, work);
  if (!check) fs.renameSync(candidate, artifact);
  console.log(artifact);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
