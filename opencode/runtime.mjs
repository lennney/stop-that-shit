import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseContractPrompt } = require('../src/contracts.cjs');
const { readState } = require('../src/state.cjs');

export function resolveDataDir(options) {
  if (typeof options.dataDir === 'string' && options.dataDir) return options.dataDir;
  const root = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(root, 'opencode', 'stop-that-shit');
}

// The parser, rather than a mention inside a quote, owns contract changes.
export function mentionsDirective(text) {
  return /\$stop-that-shit\b/i.test(String(text || ''));
}

// Skip needless SDK calls. Only the controller's locked prompt update can
// decide whether this message still qualifies after the lookup.
export function shouldCheckEditPermission(sessionID, text, dataDir) {
  if (!text?.trim() || mentionsDirective(text)) return false;
  const state = readState(sessionID, dataDir);
  return !state.storageError && !state.directiveError && state.contract.mode === 'review'
    && !parseContractPrompt(text, state.contract).correction;
}

export function directiveErrorText(error) {
  return `Stop That Shit directive rejected (${error.code}): ${error.message} `
    + 'The previous contract is unchanged. Tools are paused until you submit a corrected instruction.';
}
