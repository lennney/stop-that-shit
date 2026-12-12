'use strict';

const { optionalIdentifier } = require('./lifecycle-fields.cjs');

// Both hook protocols deliver text plus an opaque native submission id.
// Keep the choice of event, id field and main/child identity in each adapter.
function verifiedPromptId(input, id, text) {
  if (typeof text !== 'string' || input.synthetic || input.source != null && input.source !== 'user') return null;
  if ([input.agent_id, input.agentId].some(value => value != null && !optionalIdentifier(value))) return null;
  return optionalIdentifier(id);
}

module.exports = { verifiedPromptId };
