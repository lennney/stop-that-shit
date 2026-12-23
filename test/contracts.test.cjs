'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { defaultContract, narrowContract, parseContractPrompt } = require('../src/contracts.cjs');

test('Chinese observation objects preserve an existing change contract across heartbeat deliveries', () => {
  const previous = parseContractPrompt('$stop-that-shit change -- 检查同步，必要时修复或回滚。').contract;
  const scope = '只观察实际定时轮次，不把手动验证算入。用户已授权根据真实问题修复或回滚。';
  for (const prompt of [scope, '只观察失败任务，按既有授权修复。',
    `<heartbeat>\n<instructions>\n$stop-that-shit change -- 检查同步\n${scope}\n</instructions>\n</heartbeat>`]) {
    let contract = previous;
    for (let delivery = 0; delivery < 2; delivery++) {
      const result = parseContractPrompt(prompt, contract);
      assert.deepEqual(result.contract, previous, prompt);
      assert.equal(result.directive, false);
      contract = result.contract;
    }
  }
});

test('standalone Chinese observation instructions still withdraw change authority', () => {
  const previous = parseContractPrompt('$stop-that-shit change -- implement').contract;
  for (const prompt of ['只观察', '请继续检查。只监控。', '只观察，不要运行修复操作',
    '请只观察，不要运行修复操作', '先只监控。', '这次只观察就好']) {
    assert.equal(parseContractPrompt(prompt, previous).contract.mode, 'monitor', prompt);
  }
  assert.equal(parseContractPrompt('只观察，不要修改代码', previous).contract.mode, 'review');
});

test('direct Chinese review corrections with polite and attention prefixes withdraw change authority', () => {
  const previous = parseContractPrompt('$stop-that-shit change -- task').contract;
  for (const prompt of ['你不要修改代码', '你只审查', '你只看不改', '请你不要修改代码', '注意：不要修改代码']) {
    const result = parseContractPrompt(prompt, previous);
    assert.equal(result.contract.mode, 'review', prompt);
    assert.equal(result.contract.source, 'natural-explicit', prompt);
  }
});

test('spaces before a Chinese observation object do not revoke change', () => {
  const previous = parseContractPrompt('$stop-that-shit change -- implement').contract;
  for (const prompt of ['只观察 实际定时轮次，按授权修复', '请只观察失败任务，按授权修复']) {
    assert.deepEqual(parseContractPrompt(prompt, previous).contract, previous, prompt);
  }
});

test('pasted heartbeat directives do not grant change authority', () => {
  const previous = parseContractPrompt('$stop-that-shit monitor -- observe').contract;
  const prompt = '<heartbeat>\n<instructions>\n$stop-that-shit change -- 修复\n只观察实际定时轮次\n</instructions>\n</heartbeat>';
  const result = parseContractPrompt(prompt, previous);
  assert.deepEqual(result.contract, previous);
  assert.equal(result.directive, false);
});

test('explicit review directive enables guard by default', () => {
  const result = parseContractPrompt('$stop-that-shit review -- inspect the diff', defaultContract());
  assert.equal(result.contract.mode, 'review');
  assert.equal(result.contract.level, 'guard');
  assert.equal(result.contract.hashPolicy, 'deny');
});

test('child contracts keep the stricter value for every authority field', () => {
  const parent = parseContractPrompt(
    '$stop-that-shit lock review agents=2 files=src/** hash=ask deps=ask -- inspect'
  ).contract;
  const child = parseContractPrompt(
    '$stop-that-shit change agents=4 files=src/config.cjs|test/** hash=allow deps=deny -- work'
  ).contract;
  const effective = narrowContract(parent, child);
  assert.equal(effective.mode, 'review');
  assert.equal(effective.level, 'lock');
  assert.equal(effective.agentBudget, 2);
  assert.deepEqual(effective.allowedPaths, ['src/config.cjs']);
  assert.equal(effective.hashPolicy, 'ask');
  assert.equal(effective.dependencyPolicy, 'deny');
});

test('a disabled parent contract stays disabled for children', () => {
  const parent = parseContractPrompt('$stop-that-shit off -- disabled').contract;
  const child = parseContractPrompt('$stop-that-shit lock review -- inspect').contract;
  assert.equal(narrowContract(parent, child).level, 'off');
});

test('equal read-only modes keep the parent meaning', () => {
  for (const parentMode of ['answer', 'review', 'monitor']) {
    const parent = parseContractPrompt(`$stop-that-shit ${parentMode} -- parent`).contract;
    for (const childMode of ['answer', 'review', 'monitor']) {
      const child = parseContractPrompt(`$stop-that-shit ${childMode} -- child`).contract;
      assert.equal(narrowContract(parent, child).mode, parentMode, `${parentMode} + ${childMode}`);
    }
  }
});

test('Codex namespaced directives match short directives and preserve field boundaries', () => {
  const previous = parseContractPrompt('$stop-that-shit review -- inspect').contract;
  for (const prefix of ['', '\n', '\r\n\r\n   ']) {
    for (const head of [
      'answer', 'review', 'monitor', 'open',
      'lock change agents=0 files=src/Config.cjs|test/** deps=deny hash=allow', 'off'
    ]) {
      const short = `${prefix}$stop-that-shit ${head} -- task`;
      const namespaced = short.replace('$stop-that-shit', '$stop-that-shit:stop-that-shit');
      assert.deepEqual(parseContractPrompt(namespaced, previous), parseContractPrompt(short, previous), namespaced);
    }
  }
  for (const separator of ['\n', '\r\n', ' -- ', ': ']) {
    const result = parseContractPrompt(`$stop-that-shit:stop-that-shit${separator}change hash=allow`, previous);
    assert.deepEqual(result.contract, previous, separator);
  }
  for (const name of [
    '$stop-that-shit:other', '$other:stop-that-shit',
    '$stop-that-shit:stop-that-shit-example', '$stop-that-shit:stop-that-shit:other'
  ]) {
    assert.deepEqual(parseContractPrompt(`${name} change -- task`, previous).contract, previous, name);
  }
});

test('Codex plugin and Skill links at the start of a prompt arm the directive', () => {
  const previous = parseContractPrompt('$stop-that-shit review -- inspect').contract;
  const pluginLink = '[@Stop That Shit](plugin://stop-that-shit@stop-that-shit)';
  const skillLink = String.raw`[$stop-that-shit:stop-that-shit](C:\cache\stop-that-shit\stop-that-shit\0.3.0\skills\stop-that-shit\SKILL.md)`;
  for (const prefix of ['', '\n', '\r\n\r\n   ']) {
    for (const head of [
      'answer', 'review', 'monitor', 'open',
      'lock change agents=0 files=src/Config.cjs|test/** deps=deny hash=allow', 'off'
    ]) {
      const short = `${prefix}$stop-that-shit ${head} -- task`;
      assert.deepEqual(parseContractPrompt(`${prefix}${pluginLink} ${head} -- task`, previous), parseContractPrompt(short, previous), head);
      assert.deepEqual(parseContractPrompt(`${prefix}${skillLink} ${head} -- task`, previous), parseContractPrompt(short, previous), head);
    }
  }
  const direct = parseContractPrompt(`${pluginLink} answer`, previous);
  assert.equal(direct.directive, true);
  assert.equal(direct.contract.mode, 'answer');
  assert.equal(direct.contract.level, 'guard');
  assert.equal(direct.warning, null);
  const posix = parseContractPrompt('[$stop-that-shit:stop-that-shit](/cache/skills/stop-that-shit/SKILL.md) answer', previous);
  assert.equal(posix.directive, true);
  assert.equal(posix.contract.mode, 'answer');
});

test('Codex link prefixes outside the first line or with non-Codex targets do not arm directives', () => {
  const previous = { ...defaultContract(), mode: 'review', level: 'guard' };
  const pluginLink = '[@Stop That Shit](plugin://stop-that-shit@stop-that-shit)';
  const skillLink = String.raw`[$stop-that-shit:stop-that-shit](C:\cache\stop-that-shit\stop-that-shit\0.3.0\skills\stop-that-shit\SKILL.md)`;
  for (const prompt of [
    `Example:\n${pluginLink} answer`,
    `"${skillLink} answer"`,
    `> ${pluginLink} answer`,
    `    ${pluginLink} answer`,
    '```text\n' + `${skillLink} answer\n` + '```',
    '[@Stop That Shit](https://example.com/stop-that-shit) answer',
    '[$stop-that-shit:stop-that-shit](https://example.com/SKILL.md) answer',
    '[$stop-that-shit:stop-that-shit](https://example.com/skills/stop-that-shit/SKILL.md) answer'
  ]) {
    const result = parseContractPrompt(prompt, previous);
    assert.deepEqual(result.contract, previous, prompt);
    assert.equal(result.directive, false, prompt);
  }
});

test('unarmed Codex link directives produce a warning instead of silently disappearing', () => {
  const previous = { ...defaultContract(), mode: 'review', level: 'guard' };
  for (const prompt of [
    'Example:\n[@Stop That Shit](plugin://stop-that-shit@stop-that-shit) answer',
    'Example:\n' + String.raw`[$stop-that-shit:stop-that-shit](C:\cache\stop-that-shit\SKILL.md) answer`,
    '[@Stop That Shit](https://example.com/stop-that-shit) answer'
  ]) {
    const result = parseContractPrompt(prompt, previous);
    assert.deepEqual(result.contract, previous, prompt);
    assert.equal(result.directive, false, prompt);
    assert.equal(result.warning?.code, 'DIRECTIVE_NOT_ARMED', prompt);
  }
});

test('hash policy defaults to deny and accepts an explicit override', () => {
  assert.equal(defaultContract().hashPolicy, 'deny');
  const result = parseContractPrompt('$stop-that-shit change hash=allow -- add the required release checksum');
  assert.equal(result.contract.hashPolicy, 'allow');
});

test('hash ask policy requires a separate approval decision', () => {
  const result = parseContractPrompt('$stop-that-shit change hash=ask -- implement the feature');
  assert.equal(result.contract.hashPolicy, 'ask');
});

test('optional lock fields parse from the directive head', () => {
  const result = parseContractPrompt('$stop-that-shit lock change files=src/config.cjs|test/** deps=allow -- implement it');
  assert.deepEqual(result.contract.allowedPaths, ['src/config.cjs', 'test/**']);
  assert.equal(result.contract.dependencyPolicy, 'allow');
});

test('files values preserve path casing while directive keywords stay case-insensitive', () => {
  const result = parseContractPrompt('$stop-that-shit LOCK CHANGE FILES=/Workspace/example/Config.toml|src/Config.cjs -- update config');
  assert.equal(result.contract.mode, 'change');
  assert.equal(result.contract.level, 'lock');
  assert.deepEqual(result.contract.allowedPaths, ['/Workspace/example/Config.toml', 'src/Config.cjs']);
});

test('Windows drive paths do not terminate the directive head', () => {
  const result = parseContractPrompt('$stop-that-shit lock change files=C:/Workspace/Config.toml: update config');
  assert.equal(result.contract.mode, 'change');
  assert.equal(result.contract.level, 'lock');
  assert.deepEqual(result.contract.allowedPaths, ['C:/Workspace/Config.toml']);
});

test('an explicit empty files value creates an empty file boundary', () => {
  const empty = parseContractPrompt('$stop-that-shit lock change files= -- update nothing');
  const omitted = parseContractPrompt('$stop-that-shit lock change -- update files');

  assert.deepEqual(empty.contract.allowedPaths, []);
  assert.equal(omitted.contract.allowedPaths, null);
});

test('agent limits default to the maximum safe integer', () => {
  const contract = defaultContract();
  assert.equal(contract.agentBudget, Number.MAX_SAFE_INTEGER);
  assert.equal('totalAgentBudget' in contract, false);
  assert.equal('concurrentAgentBudget' in contract, false);
  assert.equal('agentsUsed' in contract, false);
});

test('agents is the formal active concurrency limit', () => {
  const result = parseContractPrompt('$stop-that-shit lock change agents=3 -- implement it');
  assert.equal(result.contract.mode, 'change');
  assert.equal(result.contract.level, 'lock');
  assert.equal(result.contract.agentBudget, 3);
  assert.equal(result.error, null);
  assert.equal(result.warning, null);
});

test('zero is accepted and disables delegation', () => {
  const result = parseContractPrompt('$stop-that-shit change agents=0 -- implement it');
  assert.equal(result.contract.agentBudget, 0);
  assert.equal(result.error, null);
});

test('invalid agent limits return a structured error without changing the contract', () => {
  const previous = {
    ...defaultContract(),
    mode: 'change',
    level: 'guard',
    agentBudget: 4
  };
  for (const token of ['agents=-1', 'agents=1.5', 'agents=NaN', `agents=${Number.MAX_SAFE_INTEGER + 1}`]) {
    const result = parseContractPrompt(`$stop-that-shit change ${token} -- implement it`, previous);
    assert.equal(result.error.code, 'INVALID_AGENT_LIMIT');
    assert.equal(result.error.token, token);
    assert.equal(result.changed, false);
    assert.deepEqual(result.contract, previous);
  }
});

test('split agent directives are rejected without partial updates', () => {
  const previous = {
    ...defaultContract(),
    mode: 'review',
    level: 'guard',
    agentBudget: 4
  };
  for (const token of ['total-agents=9', 'concurrent-agents=2']) {
    const result = parseContractPrompt(`$stop-that-shit change ${token} agents=1 -- implement it`, previous);
    assert.equal(result.error.code, 'UNSUPPORTED_AGENT_DIRECTIVE');
    assert.equal(result.error.token, token);
    assert.equal(result.changed, false);
    assert.deepEqual(result.contract, previous);
  }
});

test('a long path does not truncate a later agent limit', () => {
  const longPath = `src/${'nested/'.repeat(20)}file.cjs`;
  const result = parseContractPrompt(`$stop-that-shit change files=${longPath} agents=7 -- implement it`);
  assert.equal(result.contract.agentBudget, 7);
  assert.deepEqual(result.contract.allowedPaths, [longPath]);
});

test('implicit invocation stays watch-only until mode is confirmed', () => {
  const result = parseContractPrompt('Please avoid overengineering this task.');
  assert.equal(result.contract.mode, 'unconfirmed');
  assert.equal(result.contract.level, 'watch');
});

test('explicit fix request updates a prior review contract', () => {
  const prior = { ...defaultContract(), mode: 'review', level: 'guard' };
  const result = parseContractPrompt('Fix the P1 finding now. Do not change the others.', prior);
  assert.equal(result.contract.mode, 'change');
});

test('negative review language wins over the word fix', () => {
  const prior = { ...defaultContract(), mode: 'change', level: 'guard' };
  const result = parseContractPrompt("Review only. Don't fix anything.", prior);
  assert.equal(result.contract.mode, 'review');
});

test('off remains off before a mode is confirmed', () => {
  const result = parseContractPrompt('$stop-that-shit off');
  assert.equal(result.contract.level, 'off');
});

test('quoted, embedded, and code examples do not update the contract', () => {
  const examples = ['$stop-that-shit', '$stop-that-shit:stop-that-shit'].flatMap(name => {
    const command = `${name} off change agents=9 hash=allow deps=allow files=** -- example`;
    return [
      `请解释这段示例：${command}，不执行`,
      `Explain this example: ${command}`,
      `"${command}"`,
      `'${command}'`,
      `\`${command}\``,
      `> ${command}`,
      `- ${command}`,
      `\`\`\`text\n${command}\n\`\`\``,
      `~~~text\n${command}\n~~~`,
      `    ${command}`,
      `\t${command}`,
      `Example:\n${command}`,
      command.replace('$stop-that-shit', '$stop-that-shit-example')
    ];
  });
  for (const previous of [defaultContract(), {
    ...defaultContract(), mode: 'review', level: 'lock', agentBudget: 0,
    allowedPaths: ['src/config.cjs']
  }]) {
    for (const prompt of examples) {
      const result = parseContractPrompt(prompt, previous);
      assert.deepEqual(result.contract, previous, prompt);
      assert.equal(result.directive, false, prompt);
      assert.equal(result.changed, false, prompt);
      assert.equal(result.error, null, prompt);
    }
  }
});

test('a direct directive still updates authority after blank lines and light indentation', () => {
  const previous = { ...defaultContract(), mode: 'review', level: 'guard' };
  for (const prefix of ['', '\n', '\r\n\r\n', '  ']) {
    const result = parseContractPrompt(`${prefix}$stop-that-shit change hash=allow -- add the required checksum`, previous);
    assert.equal(result.contract.mode, 'change');
    assert.equal(result.contract.hashPolicy, 'allow');
    assert.equal(result.error, null);
  }
});

test('directive fields cannot spill into the next line or task body', () => {
  const previous = { ...defaultContract(), mode: 'review', level: 'guard' };
  for (const separator of ['\n', '\r\n', ' -- ', ': ']) {
    const result = parseContractPrompt(`$stop-that-shit${separator}change hash=allow`, previous);
    assert.equal(result.contract.mode, 'review');
    assert.equal(result.contract.hashPolicy, 'deny');
    assert.equal(result.changed, false);
  }
  const result = parseContractPrompt('$stop-that-shit review\n$stop-that-shit off change hash=allow', previous);
  assert.equal(result.contract.mode, 'review');
  assert.equal(result.contract.level, 'guard');
  assert.equal(result.contract.hashPolicy, 'deny');
});

test('ambiguous directive heads fail atomically rather than selecting permissive tokens', () => {
  const previous = { ...defaultContract(), mode: 'review', level: 'lock', agentBudget: 0 };
  for (const head of [
    'example change hash=allow', 'change review', 'review change',
    'lock off change', 'change agents=0 agents=3',
    'change hash=deny hash=allow', 'change deps=ask deps=allow',
    'change files=src/** files=**', 'change hash=alow'
  ]) {
    const result = parseContractPrompt(`$stop-that-shit ${head} -- example`, previous);
    assert.ok(result.error, head);
    assert.deepEqual(result.contract, previous, head);
    assert.equal(result.changed, false, head);
  }
  const good = parseContractPrompt('$stop-that-shit change change hash=allow HASH=ALLOW -- required checksum', previous);
  assert.equal(good.error, null);
  assert.equal(good.contract.mode, 'change');
  assert.equal(good.contract.hashPolicy, 'allow');
});

test('natural corrections ignore quoted examples without disabling real task corrections', () => {
  const previous = { ...defaultContract(), mode: 'change', level: 'guard' };
  for (const example of [
    '```text\n$stop-that-shit review -- review only\n```',
    '~~~text\nanswer only\n~~~',
    '> review only',
    '    monitor only',
    '\t只审查',
    '`review only`',
    '``example `review only` here``',
    '"review only"',
    "'Don't edit anything'",
    '“只看不改”',
    '「不要修改文件」',
    '『只回答』',
    '‘monitor only’'
  ]) {
    const result = parseContractPrompt(`Add this usage example to README.md:\n${example}`, previous);
    assert.deepEqual(result.contract, previous, example);
    assert.equal(result.correction, false, example);
  }
  for (const text of ['Review only. Do not edit anything.', '只审查，不要修改代码。']) {
    assert.equal(parseContractPrompt(text, previous).contract.mode, 'review');
  }
  assert.equal(parseContractPrompt('"review only" is an example.\nReview only.', previous).contract.mode, 'review');
  assert.equal(parseContractPrompt('review `example` only', previous).contract.mode, 'change');
  const review = { ...previous, mode: 'review' };
  assert.equal(parseContractPrompt('Fix "src/config.cjs" now.', review).contract.mode, 'change');
  assert.equal(parseContractPrompt('"Fix the bug" is an example.', review).contract.mode, 'review');
  assert.equal(parseContractPrompt("Don't edit anything.", previous).contract.mode, 'review');
});

test('Chinese role-scoped review wording and quoted examples do not withdraw change authority', () => {
  const previous = parseContractPrompt('$stop-that-shit change -- task').contract;
  for (const prompt of [
    '主不要修改代码，执行器继续实现。',
    '主：只审查；执行器继续修改。',
    '示例：请你不要修改代码',
    '请你继续执行任务。\n引用：注意：不要修改代码'
  ]) {
    const result = parseContractPrompt(prompt, previous);
    assert.equal(result.contract.mode, 'change', prompt);
    assert.equal(result.correction, false, prompt);
  }
});

test('an unconfirmed child cannot deactivate a confirmed parent', () => {
  const parent = parseContractPrompt('$stop-that-shit change files=src/** agents=1 deps=deny hash=deny').contract;
  for (const prompt of ['$stop-that-shit files=src/a.cjs', '$stop-that-shit watch', '$stop-that-shit off']) {
    const child = parseContractPrompt(prompt).contract;
    const effective = narrowContract(parent, child);
    assert.equal(effective.mode, 'change');
    assert.equal(effective.level, 'guard');
    assert.equal(effective.agentBudget, 1);
    assert.equal(effective.dependencyPolicy, 'deny');
  }
});

test('file intersection normalizes traversal and retains the narrower overlap', () => {
  const parent = parseContractPrompt('$stop-that-shit change files=src/**').contract;
  const child = paths => ({ ...defaultContract(), allowedPaths: paths });
  assert.deepEqual(narrowContract(parent, child(['src/../private/**'])).allowedPaths, []);
  assert.deepEqual(narrowContract(parent, child(['src/lib/../a.cjs'])).allowedPaths, ['src/lib/../a.cjs']);
  assert.deepEqual(narrowContract({ ...parent, allowedPaths: ['src/a.cjs'] }, child(['src/**'])).allowedPaths, ['src/a.cjs']);
});

test('only a pristine default child inherits all parent permissions', () => {
  const parent = parseContractPrompt('$stop-that-shit change deps=allow hash=allow files=src/** agents=2').contract;
  assert.deepEqual(narrowContract(parent, defaultContract()), parent);
  const explicit = parseContractPrompt('$stop-that-shit deps=deny').contract;
  assert.equal(narrowContract(parent, explicit).dependencyPolicy, 'deny');
  assert.equal(narrowContract(parent, { ...defaultContract(), dependencyPolicy: 'deny' }).dependencyPolicy, 'deny');
  assert.equal(narrowContract(parent, { ...defaultContract(), allowedPaths: ['src/a.cjs'] }).allowedPaths[0], 'src/a.cjs');
  assert.equal(narrowContract(parent, { ...defaultContract(), agentBudget: 0 }).agentBudget, 0);
});

test('file intersections retain child-first spelling and distinguish files from subtrees', () => {
  const parent = { allowedPaths: ['src', 'lib/**', 'a/b', 'lib/x', 'src2/**'] };
  const child = { allowedPaths: ['src/**', 'lib/./x', 'lib/x', 'lib/x', 'a/**', 'src20/y'] };
  assert.deepEqual(narrowContract(parent, child).allowedPaths, ['lib/./x', 'lib/x', 'src', 'a/b']);
  assert.deepEqual(narrowContract({ allowedPaths: ['src'] }, { allowedPaths: ['src/**'] }).allowedPaths, ['src']);
});
