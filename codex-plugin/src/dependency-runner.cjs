'use strict';

const { spawn } = require('node:child_process');
const { claimOperation } = require('./dependency-execution.cjs');

function launch(operation) {
  const executable = operation.manager.kind === 'node' ? operation.manager.executable.path : operation.manager.launchPath;
  const args = operation.manager.kind === 'node' ? [operation.manager.entry.path, ...operation.args] : operation.args;
  const child = spawn(executable, args, { cwd: operation.cwd, shell: false, stdio: 'inherit' });
  const forwardInterrupt = () => child.kill('SIGINT');
  const forwardTermination = () => child.kill('SIGTERM');
  process.on('SIGINT', forwardInterrupt);
  process.on('SIGTERM', forwardTermination);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      process.off('SIGINT', forwardInterrupt);
      process.off('SIGTERM', forwardTermination);
    };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('exit', (status, signal) => {
      cleanup();
      resolve(Number.isInteger(status) ? status : signal === 'SIGINT' ? 130 : 1);
    });
  });
}

async function run(sessionId, dataDir, ticket, agentId = '') {
  try {
    const operation = claimOperation(sessionId, dataDir, ticket, agentId);
    process.exitCode = await launch(operation);
  }
  catch (error) { process.stderr.write(`Stop That Shit: controlled dependency operation failed: ${error.message}\n`); process.exitCode = 1; }
}

if (require.main === module) run(...process.argv.slice(2));
module.exports = { run };
