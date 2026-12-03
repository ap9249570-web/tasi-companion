// Проверка синтаксиса всех файлов кода (src, scripts, tests): node scripts/check.js
// Новые файлы проверяются сами, список вести не нужно.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const files = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(c|m)?js$/.test(e.name)) files.push(p);
  }
}
walk(path.join(root, 'src'));
walk(path.join(root, 'scripts'));
walk(path.join(root, 'tests'));

let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    console.log(`ОШИБКА в ${path.relative(root, f)}:\n${r.stderr}`);
  }
}
console.log(bad ? `${bad} из ${files.length} файлов с ошибками` : `синтаксис в порядке: ${files.length} файлов`);
process.exit(bad ? 1 : 0);
