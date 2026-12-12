'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseContractPrompt } = require('../src/contracts.cjs');

test('an instruction about how to answer mail does not change the whole task (#164)', () => {
  const previous = parseContractPrompt('$stop-that-shit change agents=0 files=src/**').contract;
  const rule = 'When you answer agent mail, answer only what it asks (follow up later).';
  for (const text of [rule, 'Work update. ' + rule + '\nImplement the requested change.',
    'When you reply to messages, answer only what they ask.']) {
    const next = parseContractPrompt(text, previous);
    assert.deepEqual(next.contract, previous);
    assert.equal(next.correction, false);
  }
  for (const text of ['Answer only.', 'Please answer only what I ask.', '只回答。', rule + '\nAnswer only.',
    'Answer only. ' + rule, 'Answer only what it asks.', rule + '\nStop editing. Answer only.']) {
    assert.equal(parseContractPrompt(text, previous).contract.mode, 'answer');
  }
  assert.equal(parseContractPrompt(rule + '\nReview only.', previous).contract.mode, 'review');
  assert.equal(parseContractPrompt(rule + '\nMonitor only.', previous).contract.mode, 'monitor');
  assert.equal(parseContractPrompt(rule + '\n不要修改文件。', previous).contract.mode, 'review');
  assert.equal(parseContractPrompt('Stop.', previous).contract.mode, 'answer');
  for (const stop of ['Stop.', 'Stop now!', '停止。', '停下来！']) {
    for (const text of [rule + '\n' + stop, stop + '\n' + rule]) {
      assert.equal(parseContractPrompt(text, previous).contract.source, 'explicit-stop');
    }
  }
  for (const line of ['> Stop.', '    Stop.', '"停止。"', 'Stop the old worker.', '`Stop.`']) {
    assert.deepEqual(parseContractPrompt(rule + '\n' + line, previous).contract, previous);
  }
  const review = parseContractPrompt('$stop-that-shit review', previous).contract;
  assert.deepEqual(parseContractPrompt(rule, review).contract, review);
  assert.deepEqual(parseContractPrompt('Implement the job. ' + rule, review).contract, review);
  assert.equal(parseContractPrompt('Implement the job.', review).contract.mode, 'change');
  assert.equal(parseContractPrompt('$stop-that-shit change -- ' + rule, review).contract.mode, 'change');
  assert.equal(parseContractPrompt('$stop-that-shit answer -- ' + rule, previous).contract.mode, 'answer');
});
