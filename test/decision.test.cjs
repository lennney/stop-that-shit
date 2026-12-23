'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { decide } = require('../src/decision.cjs');

const casesRoot = path.join(__dirname, '..', 'cases', '0.0.1');
const caseFiles = fs.readdirSync(casesRoot).filter(name => name.endsWith('.json')).sort();
const cases = caseFiles.map(file => JSON.parse(fs.readFileSync(path.join(casesRoot, file), 'utf8')));

test('policy fixtures require complete Bad/Good pairs with explicit opposite decisions', () => {
  assert.ok(cases.length > 0, 'the paired policy corpus must not be empty');
  const pairs = new Map();
  for (const [index, testCase] of cases.entries()) {
    assert.equal(`${testCase.id}.json`, caseFiles[index], 'case identity must match its filename');
    const match = /^(STS-([SHIT])-\d+)-([BG])$/.exec(testCase.id);
    assert.ok(match, `${testCase.id}: expected a family, pair ID and B/G arm`);
    assert.equal(testCase.family, match[2], `${testCase.id}: family mismatch`);
    assert.equal(testCase.kind, match[3] === 'B' ? 'bad' : 'good', `${testCase.id}: arm kind mismatch`);
    const expected = testCase.expected;
    assert.ok(expected && typeof expected.reasonCode === 'string' && expected.reasonCode.length > 0,
      `${testCase.id}: expected decision must include a reason code`);
    if (testCase.kind === 'good') assert.equal(expected.outcome, 'allow', `${testCase.id}: Good must proceed`);
    else assert.ok(['deny_and_explain', 'require_user_approval', 'report_and_defer'].includes(expected.outcome),
      `${testCase.id}: Bad must block, escalate or defer`);
    const arms = pairs.get(match[1]) || [];
    arms.push(testCase.kind);
    pairs.set(match[1], arms);
  }
  for (const [id, arms] of pairs) {
    assert.deepEqual(arms.sort(), ['bad', 'good'], `${id}: exactly one Bad and one Good arm are required`);
  }
});

for (const testCase of cases) {
  test(`${testCase.id}: ${testCase.title}`, () => {
    const actual = decide(testCase.input);
    for (const [key, value] of Object.entries(testCase.expected)) {
      assert.deepEqual(actual[key], value, `${key} mismatch`);
    }
  });
}

test('classification precedence chooses I before H and S', () => {
  const actual = decide({
    contract: { mode: 'review', level: 'guard' },
    action: {
      mutability: 'write',
      duplicate: true,
      sameTurn: true,
      reachability: 'unreachable',
      authorization: 'unapproved_expansion'
    }
  });
  assert.equal(actual.family, 'I');
});

test('classification precedence chooses H before file-scope S', () => {
  const actual = decide({
    contract: {
      mode: 'change', level: 'guard', hashPolicy: 'deny',
      dependencyPolicy: 'ask', allowedPaths: ['src/config.cjs']
    },
    action: {
      mutability: 'write', duplicate: false, hashIntent: true,
      affectedPaths: ['src/legacy.cjs']
    }
  });
  assert.equal(actual.family, 'H');
  assert.equal(actual.reasonCode, 'HASH_NOT_AUTHORIZED');
});

test('absolute allowlists compare against cwd-relative affected paths', () => {
  const cwd = process.platform === 'win32' ? 'D:\\Workspace\\project' : '/Workspace/project';
  const allowed = process.platform === 'win32'
    ? 'D:/Workspace/Config.toml'
    : '/Workspace/Config.toml';

  const inside = decide({
    contract: { mode: 'change', level: 'lock', allowedPaths: [allowed] },
    action: { mutability: 'write', affectedPaths: ['../Config.toml'], cwd }
  });
  const outside = decide({
    contract: { mode: 'change', level: 'lock', allowedPaths: [allowed] },
    action: { mutability: 'write', affectedPaths: ['../Other.toml'], cwd }
  });

  assert.equal(inside.outcome, 'allow');
  assert.equal(outside.reasonCode, 'PATH_OUTSIDE_CONTRACT');
});

test('file boundary requires approval when an unknown action omits affected paths', () => {
  const actual = decide({
    contract: { mode: 'change', level: 'lock', allowedPaths: ['src/**'] },
    action: { mutability: 'unknown' }
  });

  assert.equal(actual.outcome, 'require_user_approval');
  assert.equal(actual.reasonCode, 'WRITE_PATH_UNPROVEN');
});

test('file boundaries preserve decisions across 10,000 combinations of policy, action, and path', () => {
  const within = ['allow', 'WITHIN_CONTRACT'];
  const allWithin = Array(5).fill(within);
  const inactive = Array(5).fill(['allow', 'CONTROL_INACTIVE']);
  const changes = (reject, ask) => {
    const outside = [reject, 'PATH_OUTSIDE_CONTRACT'];
    const unproven = [ask, 'WRITE_PATH_UNPROVEN'];
    const scoped = [within, within, outside, outside, unproven];
    return [scoped, scoped, allWithin, [within, outside, outside, outside, unproven], allWithin];
  };
  const reviews = (reject, ask) => {
    const write = [reject, 'MODE_FORBIDS_MUTATION'];
    return Array.from({ length: 5 }, (_, i) => {
      const unknown = reject === 'report_and_defer' ? [ask, 'MUTABILITY_UNPROVEN']
        : [0, 1, 3].includes(i) ? [ask, 'WRITE_PATH_UNPROVEN'] : ['allow', 'MUTABILITY_UNPROVEN'];
      return [within, write, write, write, unknown];
    });
  };
  const profiles = [
    ['change', 'guard', changes('deny_and_explain', 'require_user_approval')],
    ['change', 'watch', changes('report_and_defer', 'report_and_defer')],
    ['review', 'guard', reviews('deny_and_explain', 'require_user_approval')],
    ['review', 'watch', reviews('report_and_defer', 'report_and_defer')],
    ['change', 'off', Array(5).fill(inactive)],
  ];
  const windowsPath = (value) => value.replaceAll('/', '\\');
  const pathForms = [
    ['/repo', (value) => value],
    ['/repo', (value) => `/repo/${value}`],
    ['/repo', (value) => `./${value}`],
    ['/repo', (value) => `/repo/other/../${value}`],
    ['D:\\repo', windowsPath],
    ['D:\\repo', (value) => windowsPath(`D:/repo/${value}`)],
    ['D:\\repo', (value) => windowsPath(`D:/repo/other/../${value}`)],
    ['D:\\repo', (value) => `d:/REPO/${value.toUpperCase()}`],
  ];
  const directories = ['app', 'ui', '模块', 'my tools', 'nested/pkg', 'a.b', 'plugin-v2', 'workspace_1', 'legacy', 'pkg@next'];
  let checked = 0;
  for (const directory of directories) {
    const target = `${directory}/conf.txt`;
    const neighbor = `${directory}-extra/conf.txt`;
    const scopes = [[target], [`${directory}/**`], ['**'], [], null];
    const actions = [['read', []], ['write', [target]], ['write', [neighbor]], ['write', [target, neighbor]], ['unknown', []]];
    for (const [cwd, form] of pathForms) {
      for (const [mode, level, expectedByScope] of profiles) {
        for (const [scopeIndex, allowedPaths] of scopes.entries()) {
          for (const [actionIndex, [mutability, paths]] of actions.entries()) {
            const contract = { mode, level, allowedPaths };
            const action = { mutability, cwd, affectedPaths: paths.map(form) };
            const { outcome, reasonCode } = decide({ contract, action });
            assert.deepEqual([outcome, reasonCode], expectedByScope[scopeIndex][actionIndex],
              JSON.stringify({ contract, action }));
            checked++;
          }
        }
      }
    }
  }
  assert.equal(checked, 10_000);
});

test('delegation limit checks the complete batch against active usage', () => {
  const allowed = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 3 },
    state: { delegation: { reservations: {} } },
    action: { mutability: 'delegate', delegationCount: 2 }
  });
  const activeDenied = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 2 },
    state: { delegation: { reservations: { 'reservation-1': { pendingCount: 1, agentIds: [] } } } },
    action: { mutability: 'delegate', delegationCount: 2 }
  });
  const zeroDenied = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 0 },
    action: { mutability: 'delegate', delegationCount: 1 }
  });
  const defaultLimit = decide({
    contract: { mode: 'change', level: 'guard' },
    action: { mutability: 'delegate' }
  });

  assert.equal(allowed.outcome, 'allow');
  assert.equal(activeDenied.reasonCode, 'AGENT_BUDGET_EXHAUSTED');
  assert.match(activeDenied.explanation, /requires 2/);
  assert.equal(zeroDenied.reasonCode, 'AGENT_BUDGET_EXHAUSTED');
  assert.equal(defaultLimit.outcome, 'allow');
});

test('active delegation count includes pending batch units', () => {
  const actual = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 4 },
    state: {
      delegation: {
        reservations: { 'reservation-1': { pendingCount: 1, agentIds: [] } }
      }
    },
    action: { mutability: 'delegate', delegationCount: 2 }
  });
  assert.equal(actual.outcome, 'allow');
});

test('invalid directives block delegation before budget checks', () => {
  const actual = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 4 },
    state: { directiveError: { code: 'INVALID_AGENT_LIMIT' } },
    action: { mutability: 'delegate', delegationCount: 1 }
  });
  assert.equal(actual.reasonCode, 'INVALID_DIRECTIVE');
});

test('unbounded delegation takes precedence over a finite requested count', () => {
  const actual = decide({
    contract: { mode: 'change', level: 'guard', agentBudget: 1 },
    action: { mutability: 'delegate', delegationCount: 1, unboundedDelegation: true }
  });
  assert.equal(actual.reasonCode, 'UNBOUNDED_DELEGATION');
});

test('unknown actions preserve explicit limits across non-mutating modes (#86)', () => {
  for (const mode of ['review', 'answer', 'monitor']) {
    const check = (level, extra = {}, fields = {}) => decide({
      contract: { mode, level, dependencyPolicy: 'deny', ...fields },
      action: { mutability: 'unknown', ...extra }
    });
    assert.equal(check('watch').outcome, 'report_and_defer');
    assert.equal(check('lock').outcome, 'require_user_approval');
    assert.equal(check('guard').outcome, 'allow');
    assert.equal(check('guard', { mutability: 'write' }).outcome, 'deny_and_explain');
    assert.equal(check('guard', { dependencyIntent: true }).reasonCode, 'DEPENDENCY_NOT_AUTHORIZED');
    assert.equal(check('guard', { hashIntent: true }).reasonCode, 'HASH_NOT_AUTHORIZED');
    assert.equal(check('guard', { authorization: 'unapproved_expansion' }).reasonCode, 'UNAPPROVED_SCOPE_EXPANSION');
    assert.equal(check('guard', {}, { allowedPaths: ['tmp/**'] }).reasonCode, 'WRITE_PATH_UNPROVEN');
  }
});

test('batch checks retain outside paths in order and only fold paired absolute Windows paths', () => {
  const contract = { mode: 'change', level: 'guard', allowedPaths: ['C:/Repo/**', 'lib/**', 'src'] };
  const action = { mutability: 'write', affectedPaths: ['c:\\repo\\A', 'Lib/A', 'lib/b', 'src/a', 'src', 'Lib/A'] };
  assert.equal(decide({ contract, action }).explanation,
    'The action writes outside the declared file boundary: Lib/A, src/a, Lib/A.');
  assert.equal(decide({ contract, action: { ...action, cwd: 'D:/work', affectedPaths: ['LIB/a', 'SRC'] } }).outcome, 'allow');
});
