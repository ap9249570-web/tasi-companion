// Добавить клипы UAL в готовый motions.json, не пересобирая прежние (их правили вручную).
// node add.js motions.json raw.json name[=rawName][:loop] ...
const fs = require('fs');
const [outF, rawF, ...names] = process.argv.slice(2);
const OUT = JSON.parse(fs.readFileSync(outF, 'utf8'));
const RAW = JSON.parse(fs.readFileSync(rawF, 'utf8'));
const r3 = (x) => Math.round(x * 1000) / 1000;
for (const spec of names) {
  const [, name, src = name, loop] = spec.match(/^(\w+)(?:=(\w+))?(:loop)?$/);
  const m = RAW[src];
  const tracks = {};
  for (const b in m.tracks) tracks[b] = m.tracks[b].map(r3);
  OUT[name] = { fps: m.fps, frames: m.frames, loop: Boolean(loop), hipsNorm: true, hips: m.hips.map(r3), tracks };
  console.log(name.padEnd(8), String(m.frames).padStart(4), (m.frames / m.fps).toFixed(1) + 's');
}
fs.writeFileSync(outF, JSON.stringify(OUT));
console.log('bytes', fs.statSync(outF).size);
