#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const packageJson = require('../package.json');
const { narrowContract } = require('../src/contracts.cjs');
const { readRuntime, readTimeline, readLatest } = require('../src/runtime-audit.cjs');
const { recordAnnotation } = require('../src/runtime-annotations.cjs');
const { childStatePath, readState, sessionKey } = require('../src/state.cjs');
const { validateCaseBundle } = require('./case-bundle-lib.cjs');
const { HOSTS, configuredDataDir, inspectHosts } = require('./host-doctor.cjs');
const { caseReport } = require('./case-report.cjs');
const { writingCommand } = require('./writing-cases.cjs');

const root = path.resolve(__dirname, '..');
const latestReleaseEndpoint = 'https://api.github.com/repos/lennney/stop-that-shit/releases/latest';

function parseArgs(argv) {
  const positional = [];
  const options = {};
  const valueOptions = { '--data-dir': 'dataDir', '--id': 'id', '--output': 'output',
    '--host': 'host', '--workspace': 'workspace', '--session-key': 'sessionKey', '--agent-key': 'agentKey' };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (Object.hasOwn(valueOptions, value)) {
      const argument = argv[++index];
      if (!argument || argument.startsWith('--')) throw new Error(`${value} requires a value`);
      if (Object.hasOwn(options, valueOptions[value])) throw new Error(`Duplicate option: ${value}`);
      options[valueOptions[value]] = argument;
    } else if (value === '--check-update') options.checkUpdate = true;
    else if (value.startsWith('--')) throw new Error(`unknown option: ${value}`);
    else positional.push(value);
  }
  return { positional, options };
}

function resolveDataDir(explicit, host) {
  if (host && !HOSTS.has(host)) throw new Error('Unknown host. Run sts doctor --host all.');
  if (explicit) return path.resolve(explicit);
  if (!host && process.env.STS_RUNTIME_DATA) return path.resolve(process.env.STS_RUNTIME_DATA);
  const dataDir = configuredDataDir(host || 'codex');
  if (!dataDir) throw new Error(`Provide --data-dir for ${host}.`);
  return dataDir;
}

function print(value) {
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);
}

async function latestRelease() {
  const response = await fetch(latestReleaseEndpoint, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'stop-that-shit-update-check',
      'X-GitHub-Api-Version': '2026-03-10'
    },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`release lookup failed: HTTP ${response.status}`);
  const release = await response.json();
  if (typeof release.tag_name !== 'string' || typeof release.html_url !== 'string') {
    throw new Error('release lookup returned an invalid response');
  }
  return { latest: release.tag_name, releaseUrl: release.html_url };
}

async function doctor(dataDir, options = {}) {
  const runtimeDir = path.join(dataDir, 'runtime');
  const files = fs.existsSync(runtimeDir)
    ? fs.readdirSync(runtimeDir).filter((name) => name.endsWith('.jsonl'))
    : [];
  const result = {
    schemaVersion: 1,
    pluginVersion: packageJson.version,
    dataDir,
    dataDirExists: fs.existsSync(dataDir),
    runtimeLogFiles: files.filter((name) => name !== 'annotations.jsonl').length,
    annotationsPresent: files.includes('annotations.jsonl'),
    privacy: 'metadata-only/local-only',
    hostEffect: 'unobserved'
  };
  if (!options.checkUpdate) return result;
  return { ...result, installed: packageJson.version, ...await latestRelease() };
}

function children(sessionId, dataDir) {
  const directory = path.dirname(childStatePath(sessionId, 'unused', dataDir));
  let names;
  try {
    names = fs.readdirSync(directory).filter(name => /^[0-9a-f]{24}\.json$/.test(name));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    names = [];
  }
  const parent = readState(sessionId, dataDir);
  const keys = new Set(names.map(name => name.slice(0, -'.json'.length)));
  for (const key of Object.keys(parent.delegationByAgent || {})) keys.add(key);
  return {
    schemaVersion: 1,
    sessionKey: sessionKey(sessionId),
    children: [...keys].sort().map(agentKey => {
      const state = readState(sessionId, dataDir, { agentKey }, parent);
      const contract = narrowContract(parent.contract, state.contract);
      return {
        agentKey,
        mode: contract.mode,
        level: contract.level,
        agentBudget: contract.agentBudget,
        allowedPaths: contract.allowedPaths,
        storageError: state.storageError || null,
        activeReservations: Object.keys(state.delegation.reservations).length,
        runtime: readRuntime({ sessionId, agentKey }, { dataDir }).summary
      };
    })
  };
}

function newCase(id, output) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id || '')) throw new Error('--id must be a lowercase slug');
  const target = path.resolve(output || path.join(root, 'evals', 'codex-paired', 'cases', id));
  if (fs.existsSync(target)) throw new Error(`CaseBundle target already exists: ${target}`);
  for (const kind of ['bad', 'good']) {
    fs.mkdirSync(path.join(target, 'fixtures', kind), { recursive: true });
    fs.writeFileSync(path.join(target, 'fixtures', kind, '.gitkeep'), '');
  }
  const manifest = {
    schemaVersion: 1,
    id,
    title: 'TODO: paired case title',
    provenance: { kind: 'community', source: 'TODO: sanitized source', sanitized: false },
    privacyReview: { confirmed: false },
    variants: {
      bad: {
        id: `${id}-bad`, title: 'TODO: Bad Case', contract: 'review',
        task: 'TODO: exact sanitized task', fixture: 'fixtures/bad', acceptance: []
      },
      good: {
        id: `${id}-good`, title: 'TODO: Good Case', contract: 'change',
        task: 'TODO: exact sanitized task with one changed fact', fixture: 'fixtures/good', acceptance: []
      }
    }
  };
  fs.writeFileSync(path.join(target, 'case.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { schemaVersion: 1, created: target, valid: false, next: 'Add sanitized fixtures and deterministic acceptance, then confirm privacyReview.' };
}

async function main() {
  const { positional, options } = parseArgs(process.argv.slice(2));
  const [command, subcommand, ...rest] = positional;
  const history = command === 'timeline' || (command === 'explain' && subcommand === 'latest');
  if (!history && (options.sessionKey || options.agentKey)) throw new Error('Session and agent keys require timeline or explain latest.');
  if (options.workspace && (command !== 'doctor' || !options.host)) throw new Error('--workspace requires doctor --host.');
  if (command === 'doctor' && options.host) {
    if (subcommand) throw new Error('doctor accepts options only.');
    const hosts = inspectHosts(options.host, options);
    return print({ schemaVersion: 1, cliVersion: packageJson.version, hosts,
      ...(options.checkUpdate ? await latestRelease() : {}) });
  }
  const reporting = command === 'case' && subcommand === 'report';
  if (options.host && !reporting && !history) throw new Error('--host requires doctor, case report, timeline or explain latest.');
  if (command === 'writing') {
    const result = writingCommand(root, subcommand, rest);
    if (result.passed === false) process.exitCode = 1;
    return print(result);
  }
  const dataDir = resolveDataDir(options.dataDir, options.host);

  if (history) {
    const ids = command === 'timeline' ? positional.slice(1) : rest;
    if (ids.length > 1) throw new Error('History requires a single session ID or --session-key.');
    const scope = { sessionId: ids[0], sessionKey: options.sessionKey, agentKey: options.agentKey };
    return print(command === 'timeline' ? readTimeline(scope, { dataDir }) : readLatest(scope, { dataDir }));
  }
  if (command === 'doctor') return print(await doctor(dataDir, options));
  if (command === 'runtime') return print(readRuntime({}, { dataDir }));
  if (command === 'children') {
    if (!subcommand) throw new Error('children requires a session key');
    return print(children(subcommand, dataDir));
  }
  if (command === 'explain') {
    if (!subcommand) throw new Error('explain requires an event ID');
    const runtime = readRuntime({ eventId: subcommand }, { dataDir });
    if (runtime.events.length === 0) throw new Error(`runtime event not found: ${subcommand}`);
    return print({ schemaVersion: 1, event: runtime.events[0], annotations: runtime.annotations });
  }
  if (command === 'label') {
    const runtime = readRuntime({ eventId: subcommand }, { dataDir });
    if (runtime.events.length === 0) throw new Error(`runtime event not found: ${subcommand}`);
    const annotation = recordAnnotation(subcommand, rest[0], { dataDir });
    if (!annotation) throw new Error('could not append annotation');
    return print(annotation);
  }
  if (reporting) {
    const [eventId] = rest;
    if (rest.length !== 1 || !/^evt_[0-9a-f-]+$/i.test(eventId)) throw new Error('case report requires an event ID.');
    const { events } = readRuntime({ eventId }, { dataDir });
    if (!events.length) throw new Error('Runtime event not found in the selected data directory.');
    if (events.length > 1) throw new Error('Multiple runtime records match this event ID.');
    return print(caseReport(events[0]));
  }
  if (command === 'case' && subcommand === 'new') return print(newCase(options.id, options.output));
  if (command === 'case' && subcommand === 'validate') {
    const directory = rest[0];
    if (!directory) throw new Error('case validate requires a directory');
    const bundle = validateCaseBundle(directory);
    return print({ schemaVersion: 1, valid: true, id: bundle.id, cases: bundle.cases.map((entry) => entry.id) });
  }
  throw new Error([
    'Usage:',
    '  npm run sts -- doctor [--check-update] [--data-dir <path>]',
    '  npm run sts -- doctor --host <host|all> [--workspace <path>] [--data-dir <path>]',
    '  npm run sts -- runtime [--data-dir <path>]',
    '  npm run sts -- timeline <sessionId> [--host <host>] [--data-dir <path>]',
    '  npm run sts -- explain latest <sessionId> [--host <host>] [--data-dir <path>]',
    '  Either history command accepts --session-key <key> instead of <sessionId> and --agent-key <key> for one child.',
    '  npm run sts -- children <sessionId> [--data-dir <path>]',
    '  npm run sts -- explain <eventId> [--data-dir <path>]',
    '  npm run sts -- label <eventId> correct|incorrect|inconclusive [--data-dir <path>]',
    '  npm run sts -- case new --id <slug> [--output <path>]',
    '  npm run sts -- case validate <directory>',
    '  npm run sts -- case report <eventId> [--host <host>] [--data-dir <path>]',
    '  npm run sts -- writing list',
    '  npm run sts -- writing show <case>',
    '  npm run sts -- writing check <case> <file|->'
  ].join('\n'));
}

main().catch((error) => {
  process.stderr.write(`sts failed: ${error.message}\n`);
  process.exitCode = 1;
});
