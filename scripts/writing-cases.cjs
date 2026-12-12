'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadCaseBundles } = require('./case-bundle-lib.cjs');
const { checkResponse } = require('./response-acceptance.cjs');

function writingCases(root) {
  const directory = path.join(root, 'evals', 'stss', 'cases');
  const caseDirectories = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => path.join(directory, entry.name));
  if (!caseDirectories.length) throw new Error('No bundled STSS paired cases were found.');
  return loadCaseBundles(root, caseDirectories).flatMap(bundle => bundle.cases);
}

function writingCommand(root, command, args) {
  const [id, input] = args;
  const cases = writingCases(root);
  if (command === 'list' && args.length === 0) {
    return { cases: cases.map(({ id, family, title }) => ({ id, family, title })) };
  }
  if ((command === 'show' && args.length === 1) || (command === 'check' && args.length === 2)) {
    const selected = cases.find(variant => variant.id === id);
    if (!selected) throw new Error('Unknown writing case. Run sts writing list.');
    if (command === 'show') {
      return { id, title: selected.title, task: selected.task,
        source: fs.readFileSync(path.join(selected.fixtureDirectory, 'source.md'), 'utf8') };
    }
    const text = fs.readFileSync(input === '-' ? 0 : input, 'utf8');
    const responseChecks = selected.acceptance.filter(check => check.type === 'responseMatches');
    if (!responseChecks.length) throw new Error('This writing case has no response assertions.');
    const checks = responseChecks.map(check => checkResponse(check, text));
    return { id, passed: checks.every(check => check.pass), checks, evaluation: 'fixture_response_assertions' };
  }
  throw new Error('Use sts writing list, writing show <case>, or writing check <case> <file|->.');
}

module.exports = { writingCommand };
