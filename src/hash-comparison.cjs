'use strict';

const FILE = String.raw`(?:'[A-Za-z0-9_\p{L}./\\: +@-]+'|"[A-Za-z0-9_\p{L}./\\: +@-]+"|[A-Za-z0-9_./\\:][A-Za-z0-9_\p{L}./\\:+@-]*)`;
const HASH = String.raw`Get-FileHash\s+(?:-Algorithm\s+SHA256\s+)?(?:(?:-LiteralPath|-Path)\s+)?(${FILE})(?:\s+-Algorithm\s+SHA256)?`;
const OPERAND = String.raw`\(\s*${HASH}\s*\)\.Hash`;
const COMPARE = new RegExp('^' + OPERAND + '\\s*-(?:eq|ne)\\s*' + OPERAND + '$', 'iu');

function isHashComparison(text, shell) {
  if (typeof text !== 'string' || text.length > 4096 || /[\r\n]/.test(text)) return false;
  if (shell && !/(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(shell)) return false;
  const match = COMPARE.exec(text.trim());
  if (!match) return false;
  return match.slice(1).every(value => {
    const file = value.replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
    return !file.startsWith('/') && !file.includes(':') && !file.startsWith('-')
      && !file.split('/').some(part => part === '..' || !part || /[. ]$/.test(part) && part !== '.');
  });
}

module.exports = { isHashComparison };
