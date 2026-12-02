// Заменяет в motions.json старые клипы Bandai Namco на переконвертированные (с кистями и головой).
// node finalize-old.js motions.json raw2.json out.json
const fs = require('fs');
const [mF, rF, oF] = process.argv.slice(2);
const M = JSON.parse(fs.readFileSync(mF, 'utf8'));
const R = JSON.parse(fs.readFileSync(rF, 'utf8'));
const OLD_HIPS = 0.908;
const r3 = (x) => Math.round(x * 1000) / 1000;
function cut(m, from, to) {
  const tracks = {};
  for (const b in m.tracks) tracks[b] = m.tracks[b].slice(from * 4, to * 4);
  const h = m.hips.slice(from * 3, to * 3);
  const h0 = [h[0], 0, h[2]];
  return { ...m, frames: to - from, tracks, hips: h.map((x, i) => x - h0[i % 3]) };
}
function put(name, m, extra = {}) {
  const tracks = {};
  for (const b in m.tracks) tracks[b] = m.tracks[b].map(r3);
  M[name] = { fps: m.fps, frames: m.frames, loop: !!m.loop, hipsNorm: true, ...extra, hips: m.hips.map((x) => r3(x / OLD_HIPS)), tracks };
  console.log(name, m.frames, (m.frames / m.fps).toFixed(1) + 's');
}
put('walk', R.walk_d2f, { speed: r3(0.98 / OLD_HIPS) }); // та же запись, что раньше, теперь с кистями и головой
put('wave', cut(R.wave_f1, 0, 135));
put('joy', cut(R[process.env.JOY || 'joy_y'], 0, 140));
put('bow', R.bow_n);
fs.writeFileSync(oF, JSON.stringify(M));
console.log('bytes', fs.statSync(oF).size);
