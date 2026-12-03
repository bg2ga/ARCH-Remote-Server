'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readSecret(name) {
  const file = String(process.env[`${name}_FILE`] || '').trim();
  if (file) {
    if (!path.isAbsolute(file)) throw new Error(`${name}_FILE must be an absolute path`);
    return fs.readFileSync(file, 'utf8').trim();
  }
  return String(process.env[name] || '').trim();
}

module.exports = { readSecret };
