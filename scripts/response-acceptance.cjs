'use strict';

function checkResponse(check, responseText) {
  return { ...check, pass: new RegExp(check.pattern, check.flags || '').test(responseText) };
}

module.exports = { checkResponse };
