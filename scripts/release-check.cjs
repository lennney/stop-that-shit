#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifestPath = path.join(root, 'release-files.json');
const releaseManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const failures = [];

function fail(message) {
  failures.push(message);
}

function walk(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  return fs.readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) return [];
    const child = path.join(target, entry.name);
    return entry.isDirectory() ? walk(child) : [child];
  });
}

const forbiddenEntries = new Set([
  '0.0.1-ACCEPTANCE.md',
  'PRODUCT-SPEC.md',
  'RESEARCH.md',
  'THIRD_PARTY_NOTICES.md',
  'dist',
  'outputs',
  'work'
]);

for (const entry of releaseManifest.include) {
  if (forbiddenEntries.has(entry)) fail(`internal entry is allowlisted: ${entry}`);
  const absolute = path.resolve(root, entry);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    fail(`allowlisted path escapes the repository: ${entry}`);
  } else if (!fs.existsSync(absolute)) {
    fail(`allowlisted path is missing: ${entry}`);
  }
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const codexPlugin = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin', 'plugin.json'), 'utf8'));
const claudePlugin = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
const claudeMarketplace = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
const hermesPluginText = fs.readFileSync(path.join(root, '.hermes-plugin', 'plugin.yaml'), 'utf8');
const evidenceText = fs.readFileSync(path.join(root, 'EVIDENCE.md'), 'utf8');
const expectedVersion = packageJson.version;
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(expectedVersion)) {
  fail(`package version is not semver: ${expectedVersion}`);
}
if (expectedVersion !== codexPlugin.version) fail('package and Codex plugin versions differ');
if (expectedVersion !== claudePlugin.version) fail('package and Claude plugin versions differ');
const hermesVersion = hermesPluginText.match(/^version:\s*["']?([^"'\s]+)["']?\s*$/m)?.[1];
if (expectedVersion !== hermesVersion) fail('package and Hermes plugin versions differ');
if (!evidenceText.includes(`Version: ${expectedVersion} `)) {
  fail('EVIDENCE.md does not identify the package version');
}
if (!evidenceText.includes(`/releases/tag/${expectedVersion}`)) {
  fail('EVIDENCE.md does not point at the package release tag');
}
if (!evidenceText.includes(`The defensible ${expectedVersion} claim is:`)) {
  fail('EVIDENCE.md claim version differs from the package version');
}
const codexScreenshots = codexPlugin.interface?.screenshots;
if (codexScreenshots !== undefined) {
  if (!Array.isArray(codexScreenshots)) {
    fail('Codex plugin screenshots must be an array');
  } else {
    const assetsRoot = path.join(root, 'assets');
    for (const screenshot of codexScreenshots) {
      const absolute = typeof screenshot === 'string' ? path.resolve(root, screenshot) : '';
      if (
        typeof screenshot !== 'string' ||
        !screenshot.startsWith('./assets/') ||
        path.extname(screenshot).toLowerCase() !== '.png' ||
        !absolute.startsWith(`${assetsRoot}${path.sep}`) ||
        !fs.existsSync(absolute)
      ) {
        fail(`invalid Codex plugin screenshot: ${String(screenshot)}`);
      }
    }
  }
}
if (!claudeMarketplace.plugins || claudeMarketplace.plugins[0]?.name !== claudePlugin.name || claudeMarketplace.plugins[0]?.source !== './') {
  fail('Claude marketplace does not point at the root plugin');
}
if (Object.hasOwn(claudeMarketplace.plugins?.[0] || {}, 'version')) {
  fail('Claude marketplace duplicates the plugin version; keep version in plugin.json only');
}

const openCodeEntrypoint = './opencode/stop-that-shit.mjs';
if (packageJson.main !== openCodeEntrypoint) fail('package main is not the OpenCode plugin entrypoint');
if (packageJson.exports?.['./server'] !== openCodeEntrypoint) {
  fail('package does not export the OpenCode server entrypoint');
}
if (!packageJson.files?.includes('opencode/') || !packageJson.files?.includes('src/')) {
  fail('package files omit the OpenCode plugin runtime');
}
if (!packageJson.engines?.opencode) fail('package does not declare its OpenCode engine');
if (!fs.existsSync(path.join(root, openCodeEntrypoint))) fail('OpenCode package entrypoint is missing');

const stsEntrypoint = './scripts/sts.cjs';
const stsPackageFiles = [
  'scripts/sts.cjs',
  'scripts/host-doctor.cjs',
  'scripts/case-report.cjs',
  'scripts/writing-cases.cjs',
  'scripts/response-acceptance.cjs',
  'evals/stss/cases/',
  'scripts/case-bundle-lib.cjs',
  'scripts/generated/case-bundle-v1-validator.cjs'
];
if (packageJson.bin?.sts !== stsEntrypoint) fail('package does not expose the sts command');
for (const stsPath of stsPackageFiles) {
  if (!packageJson.files?.includes(stsPath)) fail(`package files omit the sts runtime: ${stsPath}`);
  if (!fs.existsSync(path.join(root, stsPath))) fail(`sts runtime path is missing: ${stsPath}`);
}

const piEntrypoint = './pi/stop-that-shit.ts';
const piSkills = ['./skills/stop-that-shit', './skills/stss'];
const testedPiVersion = '0.84.4';
if (!packageJson.keywords?.includes('pi-package')) fail('package keywords omit pi-package');
if (packageJson.pi?.extensions?.length !== 1 || packageJson.pi.extensions[0] !== piEntrypoint) {
  fail('Pi package manifest does not point at the single Pi Extension entrypoint');
}
if (JSON.stringify(packageJson.pi?.skills) !== JSON.stringify(piSkills)) {
  fail('Pi package manifest does not point at both shared Skills');
}
if (packageJson.peerDependencies?.['@earendil-works/pi-coding-agent'] !== '*') {
  fail('Pi core package must use the loader-provided * peer dependency');
}
if (!packageJson.peerDependenciesMeta?.['@earendil-works/pi-coding-agent']?.optional) {
  fail('Pi peer dependency must stay optional for non-Pi host installs');
}
if (!packageJson.files?.includes('pi/')) fail('package files omit the Pi Extension');
for (const piPath of [piEntrypoint, ...piSkills]) {
  if (!fs.existsSync(path.join(root, piPath))) fail(`Pi release path is missing: ${piPath}`);
}
const hostContractText = fs.readFileSync(path.join(root, 'HOST-ADAPTER-CONTRACT.md'), 'utf8');
if (!hostContractText.includes(`@earendil-works/pi-coding-agent\` \`${testedPiVersion}`)) {
  fail(`HOST-ADAPTER-CONTRACT.md does not identify tested Pi version ${testedPiVersion}`);
}

const hermesPluginRoot = './.hermes-plugin';
if (!packageJson.files?.includes('omp/')) fail('package files omit the OMP Extension');
if (!releaseManifest.include.includes('omp')) fail('release manifest omits the OMP Extension');
if (!fs.existsSync(path.join(root, 'omp', 'stop-that-shit.ts'))) fail('OMP Extension entrypoint is missing');

const hermesManifest = './.hermes-plugin/plugin.yaml';
const hermesEntrypoint = './.hermes-plugin/__init__.py';
const hermesRuntime = './.hermes-plugin/runtime/stop-that-shit.cjs';
for (const hermesPath of [hermesManifest, hermesEntrypoint, hermesRuntime, './.hermes-plugin/README.md']) {
  if (!fs.existsSync(path.join(root, hermesPath))) {
    fail(`Hermes release path is missing: ${hermesPath}`);
  }
}
for (const name of ['dependency-runner.cjs', 'windows-job-guard.cs']) {
  if (!fs.existsSync(path.join(root, 'codex-plugin', 'src', name))) fail('Missing Codex runner asset: ' + name);
  if (fs.existsSync(path.join(root, '.hermes-plugin', 'runtime', name))) fail('Unexpected Hermes runtime asset: ' + name);
}
if (fs.existsSync(path.join(root, 'hooks', 'stop-that-shit-hermes.cjs'))) {
  fail('legacy Hermes Shell Hook entrypoint must be removed');
}
if (fs.existsSync(path.join(root, 'hooks', 'hermes-config.example.yaml'))) {
  fail('legacy Hermes Shell Hook config sample must be removed');
}
if (fs.existsSync(path.join(root, hermesPluginRoot, 'hooks'))) {
  fail('native Hermes plugin must not contain a hooks subdirectory');
}

const selectedFiles = releaseManifest.include.flatMap((entry) => walk(path.join(root, entry)));
const textExtensions = new Set(['', '.cjs', '.csv', '.js', '.json', '.md', '.mjs', '.py', '.svg', '.ts', '.txt', '.yaml', '.yml']);
// Historical versions in CHANGELOG.md and EVIDENCE.md are intentional.
const staleVersion = /(?:v0\.1(?:\.\d+)?|0\.1\.2)/i;
const currentVersionSurfaces = new Set([
  'INSTALL.md',
  'INSTALL_FOR_AGENTS.md',
  'README.md',
  'README_EN.md',
  'README_KO.md',
  'README_CN.md',
  'SECURITY.md'
]);
// A published, standalone DSH preview is not the main package version. Allow only
// its exact canonical Markdown destinations, and only in the three product READMEs.
const dshPreviewSurfaces = new Set(['README.md', 'README_EN.md', 'README_KO.md']);
const dshPreviewLinks = [
  'https://github.com/lennney/stop-that-shit/releases/tag/0.2.7-dsh.1',
  'https://github.com/lennney/stop-that-shit/releases/download/0.2.7-dsh.1/stop-that-shit-dsh-0.2.7-dsh.1.tgz'
];
const releaseReference = /(?:--ref\s+|--branch\s+|stop-that-shit@|\/(?:releases\/tag|releases\/download|blob|tree|archive\/refs\/tags)\/)(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?=[\s/.)?#]|$)/g;
const privatePath = /(?:[A-Za-z]:[\\/](?:Users|object)[\\/]|\/Users\/|\/home\/)/;
const mojibake = /(?:\uFFFD|\u9225|\u6E1F|\u951F)/;

for (const file of selectedFiles) {
  if (!textExtensions.has(path.extname(file).toLowerCase())) continue;
  const relative = path.relative(root, file);
  const content = fs.readFileSync(file, 'utf8');
  if (staleVersion.test(content)) fail(`stale public version marker in ${relative}`);
  if (currentVersionSurfaces.has(relative)) {
    const versionedContent = dshPreviewSurfaces.has(relative)
      ? dshPreviewLinks.reduce((text, url) => text.replaceAll('](' + url + ')', ']()'), content)
      : content;
    for (const match of versionedContent.matchAll(releaseReference)) {
      const referencedVersion = match[1].replace(/\.(?:zip|tar\.gz)$/, '');
      if (referencedVersion !== expectedVersion) {
        fail(`versioned install reference in ${relative} uses ${referencedVersion}, expected ${expectedVersion}`);
      }
    }
  }
  if (privatePath.test(content)) fail(`machine-specific path in ${relative}`);
  if (mojibake.test(content)) fail(`possible mojibake in ${relative}`);
}

const codexHooks = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'));
for (const groups of Object.values(codexHooks.hooks)) {
  for (const group of groups) {
    for (const hook of group.hooks) {
      if (!hook.command.includes('process.env.PLUGIN_ROOT')) {
        fail('a Codex Hook command does not resolve from PLUGIN_ROOT');
      }
    }
  }
}
const claudeHooks = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8'));
for (const groups of Object.values(claudeHooks.hooks)) {
  for (const group of groups) {
    for (const hook of group.hooks) {
      if (hook.type !== 'command') fail('a Claude Hook is not a command hook');
      if (hook.command !== 'node "${CLAUDE_PLUGIN_ROOT}/hooks/stop-that-shit-claude.cjs"') {
        fail('a Claude Hook does not resolve its entrypoint from CLAUDE_PLUGIN_ROOT as a shell-form command');
      }
    }
  }
}

if (failures.length) {
  for (const failure of failures) process.stderr.write(`FAIL ${failure}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`PASS release allowlist (${selectedFiles.length} files, version ${expectedVersion}, multi-host)\n`);
}
