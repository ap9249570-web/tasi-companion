// Собирает итоговый motions.json: нужные клипы, укороченные повторы, 3 знака после запятой.
const M = require('./motions.json');
const r3 = (x) => Math.round(x * 1000) / 1000;
function frame(m, k) { const f = {}; for (const b in m.tracks) f[b] = m.tracks[b].slice(k * 4, k * 4 + 4); return f; }
function diff(a, b) { let d = 0; for (const k in a) { const p = a[k], q = b[k]; d += 2 * Math.acos(Math.min(1, Math.abs(p[0]*q[0]+p[1]*q[1]+p[2]*q[2]+p[3]*q[3]))); } return d; }
function keep(m, ranges) {
  const out = { ...m, tracks: {}, hips: [] };
  const idx = ranges.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i));
  for (const b in m.tracks) out.tracks[b] = idx.flatMap((k) => m.tracks[b].slice(k * 4, k * 4 + 4));
  // смещение таза после склейки — без скачка
  let off = [0, 0, 0], prev = null;
  for (let j = 0; j < idx.length; j++) {
    const k = idx[j]; const h = m.hips.slice(k * 3, k * 3 + 3);
    if (prev != null && k !== prev + 1) { const p = m.hips.slice(prev * 3, prev * 3 + 3); off = [off[0] + p[0] - h[0], 0, off[2] + p[2] - h[2]]; }
    out.hips.push(h[0] + off[0], h[1], h[2] + off[2]); prev = k;
  }
  out.frames = idx.length;
  return out;
}
function splice(m, a, from, to) { // вырезает кусок после кадра a, продолжая с самого похожего кадра в [from, to)
  const fa = frame(m, a); let best = from, e = 1e9;
  for (let k = from; k < to; k++) { const d = diff(fa, frame(m, k)); if (d < e) { e = d; best = k; } }
  return keep(m, [[0, a + 1], [best + 1, m.frames]]);
}
const pick = {
  idle: M.idle,
  // Скорость — та, с которой опорная стопа уходит назад у модели (замер feet2.js), а не путь таза актрисы:
  // так ступни стоят на месте, пока окно едет.
  walk: { ...M.walk, speed: 0.98 },
  wave: splice(M.wave, 96, 176, 200),
  joy: splice(M.joyf, 84, 186, 212),
  bow: keep(M.bow, [[0, 175]]),
  wow: M.raise2,
};
const out = {};
for (const [n, m] of Object.entries(pick)) {
  const tracks = {}; for (const b in m.tracks) tracks[b] = m.tracks[b].map(r3);
  out[n] = { fps: m.fps, frames: m.frames, loop: !!m.loop, ...(m.speed ? { speed: m.speed } : {}), hips: m.hips.map(r3), tracks };
  console.log(n, m.frames, (m.frames / m.fps).toFixed(1) + 's');
}
require('fs').writeFileSync(process.argv[2], JSON.stringify(out));
