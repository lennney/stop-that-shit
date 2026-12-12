'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { contractContext, runtimeCommand } = require('../src/control-format.cjs');

test('runtime commands accept a single direct invocation and preserve event identity', () => {
  assert.deepEqual(runtimeCommand('\r\n   $stop-that-shit:stop-that-shit RUNTIME\tALL\r\n'), {
    name: 'runtime', all: true, eventId: null, label: null
  });
  assert.deepEqual(runtimeCommand('$stop-that-shit label evt_A-b incorrect'), {
    name: 'label', all: false, eventId: 'evt_A-b', label: 'incorrect'
  });
  for (const prompt of [
    'Explain "$stop-that-shit status"', '    $stop-that-shit runtime',
    '$stop-that-shit label\nevt_A-b correct', '$stop-that-shit status\nDo more work.'
  ]) {
    assert.equal(runtimeCommand(prompt), null, prompt);
  }
});

test('contract context preserves the phase shorthand, explicit zero budget and warnings', () => {
  const contract = { mode: 'review', level: 'guard', agentBudget: 0, allowedPaths: [] };
  assert.match(contractContext(contract, 'resumed'),
    /^Stop That Shit \(resumed\): mode=review; agents=0\/0 reserved; hash=deny; deps=ask; files=\./);
  assert.match(contractContext(contract, {}, 'active', { message: 'Check the directive.' }),
    /^Warning: Check the directive\. Stop That Shit \(active\):/);
  assert.equal(contractContext({ source: 'recovery' }, {}, 'active', null,
    { code: 'STATE_DAMAGED', message: 'Restore the session.' }), 'STATE_DAMAGED: Restore the session.');
});
