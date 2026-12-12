'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decodeState, freshState, recoveryState } = require('./state-schema.cjs');

const LOCK_STALE_MS = 10000;

function dataRoot(override) {
  return override || process.env.PLUGIN_DATA || process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), 'stop-that-shit-dev');
}

function sessionKey(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId || 'unknown')).digest('hex').slice(0, 24);
}

function childDirectory(sessionId, override) {
  return path.join(dataRoot(override), 'sessions', 'children', sessionKey(sessionId));
}

function statePath(sessionId, override, scope = {}) {
  const agentKey = scope.agentId ? sessionKey(scope.agentId) : scope.agentKey;
  if (agentKey) {
    return path.join(childDirectory(sessionId, override), `${agentKey}.json`);
  }
  return path.join(dataRoot(override), 'sessions', `${sessionKey(sessionId)}.json`);
}

function approvalTempRoot() {
  // A record from an unverified temporary root is no longer a live permit.
  // The runner separately verifies file identity and contents at claim time.
  try { return fs.realpathSync(os.tmpdir()); }
  catch { return null; }
}

function readApprovalFacts(record, now = Date.now()) {
  return { now, tempRoot: record?.status === 'issued' ? approvalTempRoot() : null };
}

function readLocalState(sessionId, override, scope = {}) {
  return readStateFile(statePath(sessionId, override, scope), { child: Boolean(scope.agentId || scope.agentKey) });
}

function childDelegation(parent, child, scope) {
  if (scope.sharedDelegation) return parent.delegation;
  if (!parent.delegationByAgent) return child.delegation;
  const key = scope.agentId ? sessionKey(scope.agentId) : scope.agentKey;
  return parent.delegationByAgent[key] ?? freshState().delegation;
}

// Empty policy/approval files need no partition. Settled calls and aliases
// still identify late or repeated events, even when no slot is reserved.
function hasDelegationHistory(ledger) {
  return ledger.agentIdsSeen.length > 0 || ledger.stoppedAgentIds.length > 0
    || Object.keys(ledger.reservations).length > 0 || Object.keys(ledger.unresolved).length > 0
    || Object.keys(ledger.acceptedActions).length > 0 || Object.keys(ledger.agentAliases ?? {}).length > 0;
}

function readState(sessionId, override, scope = {}, parent) {
  const local = readLocalState(sessionId, override, scope);
  if (!scope.agentId && !scope.agentKey) return local;
  const root = parent ?? readLocalState(sessionId, override);
  if (root.storageError) return recoveryState(root.storageError);
  return { ...local, delegation: childDelegation(root, local, scope) };
}

function readStateFile(file, { child, allowMissing = true }) {
  // Ordinary tool checks do not acquire the session lock. They must still
  // see a failed legacy lock migration instead of trusting stale authority.
  try {
    const lock = `${file}.lock`;
    const stat = fs.statSync(lock, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > LOCK_STALE_MS) legacyLockOwner(lock);
  } catch (error) {
    if (error.code === 'STS_LOCK_DAMAGED') return recoveryState({ code: error.code, message: error.message });
    // A completed migration may remove the old file or replace it with a directory.
    if (!['ENOENT', 'EISDIR'].includes(error.code)) throw error;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    // A misplaced root is not evidence that this child has no descendants.
    if (child && parsed?.delegationByAgent !== undefined) return recoveryState();
    // Reads may run without the session lock. Normalize in memory only;
    // the next locked mutation persists the current schema and latest ledger.
    return decodeState(parsed, readApprovalFacts(parsed?.actionApproval));
  } catch (error) {
    if (allowMissing && error && error.code === 'ENOENT') return freshState();
    if (error && error.name === 'SyntaxError') {
      return recoveryState();
    }
    throw error;
  }
}

// All generations of a root session's agents use this one directory. A
// missing directory is normal. A listed ledger that disappears is not.
function* legacyChildDelegations(sessionId, override) {
  const directory = childDirectory(sessionId, override);
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!/^[0-9a-f]{24}\.json$/.test(entry.name)) continue;
      const child = entry.isFile()
        ? readStateFile(path.join(directory, entry.name), { child: true, allowMissing: false })
        : recoveryState();
      if (!child.storageError && !hasDelegationHistory(child.delegation)) continue;
      yield { agentKey: entry.name.slice(0, -5), delegation: child.delegation, storageError: child.storageError };
    }
  } catch (error) {
    if (!entries && error.code === 'ENOENT') return;
    if (!error.code) throw error;
    yield { storageError: recoveryState().storageError };
  }
}

function writeState(sessionId, state, override, scope = {}) {
  const file = statePath(sessionId, override, scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  // Do not replace an atomic rename with a partial overwrite on Windows.
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    // Concurrent readers can briefly prevent replacement on Windows. Keep the
    // same atomic rename and session lock; never fall back to partial overwrite.
    const started = Date.now();
    while (true) {
      try { fs.renameSync(temporary, file); break; }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM' || Date.now() - started >= 100) throw error;
        sleepSync(10);
      }
    }
  } catch (error) {
    // A busy temporary file must not hide the actual write or rename failure.
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function lockPath(sessionId, override, scope = {}) {
  return `${statePath(sessionId, override, scope)}.lock`;
}

function sleepSync(milliseconds) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, milliseconds);
}

function ownerHasExited(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

function legacyLockOwner(file) {
  const match = /^(\d+):/.exec(fs.readFileSync(file, 'utf8'));
  const pid = match && Number(match[1]);
  if (Number.isSafeInteger(pid) && pid > 0) return pid;
  const error = new Error(`The legacy session lock "${path.basename(file)}" has no valid owner. `
    + 'Read-only recovery is active; the lock and saved state are preserved. '
    + 'Start a new host session and submit a new contract, or stop every host process using this data directory '
    + 'before moving only this lock file aside. Keep the saved state and delegation records. '
    + 'See INSTALL.md#recover-a-damaged-legacy-session-lock.');
  error.name = 'STS_LOCK_DAMAGED';
  error.code = 'STS_LOCK_DAMAGED';
  throw error;
}

function removeEmptyLock(directory) {
  // Remove only an empty container. A contender may already have published
  // its own nonempty lock directory at this path.
  try { fs.rmdirSync(directory); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}

function removeLockOwner(directory, owner) {
  try { fs.unlinkSync(path.join(directory, owner)); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
    throw error;
  }
  removeEmptyLock(directory);
}

function reclaimSessionLock(file, staleMs) {
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs <= staleMs) return;
    if (stat.isDirectory()) {
      const owners = fs.readdirSync(file);
      if (owners.length === 0) {
        removeEmptyLock(file);
      } else {
        // Interrupted contenders can leave more than one marker. Reclaim each
        // confirmed exited owner by its unique name, retaining live owners.
        for (const owner of owners) {
          const match = /^(\d+)-[a-f0-9-]{36}$/.exec(owner);
          if (match && ownerHasExited(Number(match[1]))) removeLockOwner(file, owner);
        }
      }
    } else {
      // Previous releases used a file containing "pid:uuid timestamp".
      // A replacement directory cannot be removed by unlinkSync.
      if (ownerHasExited(legacyLockOwner(file))) fs.unlinkSync(file);
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return;
    if (error.code === 'EPERM' && fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) return;
    throw error;
  }
}

function acquireSessionLock(sessionId, override, options = {}, scope = {}) {
  const file = lockPath(sessionId, override, scope);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 1500;
  const staleMs = Number.isFinite(options.staleMs) ? options.staleMs : LOCK_STALE_MS;
  const started = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const owner = `${process.pid}-${crypto.randomUUID()}`;
  while (true) {
    let created = false;
    try { fs.mkdirSync(file, { mode: 0o700 }); created = true; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (created) {
      let markerError;
      try {
        fs.writeFileSync(path.join(file, owner), '', { flag: 'wx', mode: 0o600 });
        // If this process paused after mkdir, recovery may have replaced the
        // empty directory. Only the sole marker owner may enter. Winners keep
        // their marker until release, so a delayed initializer cannot also win.
        const owners = fs.readdirSync(file);
        if (owners.length === 1 && owners[0] === owner) return () => removeLockOwner(file, owner);
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) markerError = error;
      }
      try {
        removeLockOwner(file, owner);
        removeEmptyLock(file);
      } catch (error) {
        if (!markerError) throw error;
      }
      if (markerError) throw markerError;
    }
    reclaimSessionLock(file, staleMs);
    if (Date.now() - started >= timeoutMs) {
      const timeout = new Error(`Timed out waiting for Stop That Shit session lock: ${sessionKey(sessionId)}`);
      timeout.code = 'STS_LOCK_TIMEOUT';
      throw timeout;
    }
    sleepSync(10);
  }
}

function withSessionLock(sessionId, override, fn, options, scope = {}) {
  return whileLocked(acquireSessionLock(sessionId, override, options, scope), fn);
}

function whileLocked(release, fn) {
  try {
    return fn();
  } finally {
    // Cleanup cannot undo a completed critical section. Preserve its result
    // (or its original error); a leftover owner still blocks future writers.
    try { release(); } catch {}
  }
}

function systemTempRoot() {
  const root = fs.realpathSync(os.tmpdir());
  if (!fs.statSync(root).isDirectory()) throw new Error('One-time handoff temp root is unavailable');
  return root;
}

// All hook writes and runner claims share this lock. Its identity must match
// older runners, even when parts of the private data path do not exist yet.
function withCoordinationLock(sessionId, dataDir, callback) {
  const root = systemTempRoot();
  const requestedRoot = path.resolve(dataRoot(dataDir));
  let existing = requestedRoot;
  const missing = [];
  let realRoot;
  while (!realRoot) {
    try { realRoot = fs.realpathSync(existing); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const canonicalDataRoot = path.resolve(realRoot, ...missing);
  const scope = crypto.createHash('sha256').update(`${canonicalDataRoot}\0${String(sessionId)}`).digest('hex');
  return withSessionLock(`dependency-${scope}`, path.join(root, 'stop-that-shit-coordination'), callback);
}

function updateSession(sessionId, override, update, scope = {}) {
  let release;
  try {
    release = acquireSessionLock(sessionId, override, {}, scope);
  } catch (error) {
    if (error.code !== 'STS_LOCK_DAMAGED') throw error;
    return update(recoveryState({ code: error.code, message: error.message }));
  }
  return whileLocked(release, () => {
    // The projected child ledger belongs to the parent. Never serialize the
    // projection into a child's policy or approval file.
    const state = readLocalState(sessionId, override, scope);
    const damaged = Boolean(state.storageError);
    const result = update(state);
    if (!damaged) writeState(sessionId, state, override, scope);
    return result;
  });
}

function childStatePath(sessionId, agentId, override) {
  return statePath(sessionId, override, { agentId });
}

function removeChildState(sessionId, agentId, override) {
  for (const file of [childStatePath(sessionId, agentId, override), `${childStatePath(sessionId, agentId, override)}.lock`]) {
    try { fs.rmSync(file, { recursive: true, force: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

module.exports = {
  updateSession,
  acquireSessionLock,
  approvalTempRoot,
  childDelegation,
  childStatePath,
  dataRoot,
  freshState,
  hasDelegationHistory,
  legacyChildDelegations,
  recoveryState,
  readApprovalFacts,
  readLocalState,
  readState,
  removeChildState,
  sessionKey,
  statePath,
  systemTempRoot,
  withCoordinationLock,
  withSessionLock,
  writeState
};
