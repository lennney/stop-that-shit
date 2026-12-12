'use strict';

// One command hook receives one JSON object. A host may wait for the reply
// with its write end still open. Neither EOF nor a line break is required.
async function readHookEvent() {
  const input = process.stdin;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      let body = '';
      function parse(final) {
        try {
          resolve(body.trim() ? JSON.parse(body) : undefined);
        } catch (error) {
          // A chunk may end inside a string or just after a nested object.
          if (final) reject(error);
        }
      }
      const finish = () => parse(true);
      timer = setTimeout(finish, 1500);
      input.setEncoding('utf8');
      input.once('end', finish);
      input.once('error', finish);
      input.on('data', chunk => {
        body += chunk;
        if (chunk.trimEnd().endsWith('}')) parse(false);
      });
    });
  } finally {
    clearTimeout(timer);
    input.destroy();
  }
}

module.exports = { readHookEvent };
