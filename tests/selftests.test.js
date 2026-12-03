// Готовые самопроверки, которым не нужны Electron, сеть и модели: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const SELFTESTS = ['confirm-selftest.js', 'turn-selftest.js', 'pcctl-selftest.js'];

for (const name of SELFTESTS) {
  test(name, () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', name)], { encoding: 'utf8', timeout: 120000 });
    assert.strictEqual(r.status, 0, `${name} упала:\n${r.stdout}\n${r.stderr}`);
  });
}
