'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { checkId, commandTag } = require('./serial-check.cjs');

// Some Codex builds send stdout to PostToolUse even for asynchronous
// commands. Only a structured command completion can stand in for an exit.
// Never parse stdout, follow a path supplied by a tool or persist log text.
function completions(event, watch) {
  const session = event.sessionId;
  const file = event.host?.transcriptPath;
  if (!watch?.checks || !watch.checkTags || typeof file !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session) ||
      !path.isAbsolute(file) || /^[\\/]{2}/.test(file) ||
      !path.basename(file).endsWith('-'+session+'.jsonl')) return [];
  let fd;
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(home) || /^[\\/]{2}/.test(home)) return [];
    const root = fs.realpathSync(path.join(home, 'sessions'));
    const real = fs.realpathSync(file);
    const relative = path.relative(root, real);
    if (path.isAbsolute(relative) || relative.startsWith('..') ||
        path.basename(real) !== path.basename(file) || fs.lstatSync(file).isSymbolicLink() ||
        !fs.statSync(real).isFile()) return [];
    fd = fs.openSync(real, 'r');
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, 512 * 1024));
    const offset = size - buffer.length;
    const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const lines = buffer.toString('utf8', 0, count).split('\n');
    if (offset) lines.shift();
    lines.pop(); // A writer may still be appending the last line.
    const receipts = [];
    for (const line of lines) {
      if (!line.includes('CommandExecution')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const record = entry?.payload, item = record?.item;
      if (entry?.type !== 'event_msg' || record?.type !== 'item_completed' ||
          record.thread_id !== session || item?.type !== 'CommandExecution' ||
          !Array.isArray(item.command) || typeof item.id !== 'string' ||
          !Number.isSafeInteger(item.exit_code) ||
          item.status !== (item.exit_code === 0 ? 'completed' : 'failed')) continue;
      const input = {command:item.command.at(-1)};
      const key = checkId('Bash', input, item.id);
      if (key && watch.checks[key] && watch.checks[key] === record.turn_id &&
          watch.checkTags[key] === commandTag(input)) {
        receipts.push({key, turn:record.turn_id, tag:watch.checkTags[key], failed:item.exit_code !== 0});
      }
    }
    return receipts;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { completions };
