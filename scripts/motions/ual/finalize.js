// Итоговый motions.json: прежние клипы (стойка ChatVRM, ходьба и жесты Bandai Namco) + клипы Quaternius UAL (CC0).
// Смещение таза и скорость шага — в долях высоты таза модели (hipsNorm), чтобы подходить любой модели.
// node finalize-ual.js old-motions.json raw.json out.json
const fs = require('fs');
const [oldF, rawF, outF] = process.argv.slice(2);
const OLD = JSON.parse(fs.readFileSync(oldF, 'utf8'));
const RAW = JSON.parse(fs.readFileSync(rawF, 'utf8'));
const OLD_HIPS = 0.908; // высота таза прежней модели, для которой записаны старые клипы
const r3 = (x) => Math.round(x * 1000) / 1000;
function concat(...ms) {
  const out = { fps: ms[0].fps, frames: 0, loop: false, hips: [], tracks: {} };
  for (const m of ms) {
    for (const b in m.tracks) (out.tracks[b] ||= []).push(...m.tracks[b]);
    out.hips.push(...m.hips);
    out.frames += m.frames;
  }
  return out;
}
// Повторить петлю n раз — для жеста, который должен идти несколько секунд (танец).
function repeat(m, n) { return concat(...Array.from({ length: n }, () => m)); }
// В стойке UAL кулаки сжаты — пальцы для таких клипов берём из процедурной позы (расслабленные).
function noFingers(m) {
  const t = {};
  for (const b in m.tracks) if (!/(Thumb|Index|Middle|Ring|Little)/.test(b)) t[b] = m.tracks[b];
  return { ...m, tracks: t };
}
const pick = {};
for (const n of ['idle', 'walk', 'wave', 'joy', 'bow', 'wow']) {
  const m = OLD[n];
  pick[n] = { ...m, hips: m.hips.map((x) => x / OLD_HIPS), ...(m.speed ? { speed: m.speed / OLD_HIPS } : {}) };
}
Object.assign(pick, {
  talk: RAW.talk, // говорит и жестикулирует
  folded: { ...RAW.folded, loop: true }, // руки скрещены на груди
  dance: { ...repeat(RAW.dance, 4), loop: false },
  nod: RAW.nod,
  no: RAW.no,
  magic: concat(RAW.spellIn, RAW.spellShoot, RAW.spellOut),
  punch: RAW.punch,
  bonk: RAW.bonk,
  drink: RAW.drink,
  call: RAW.call, // ладонь у уха: «а? что?»

  press: RAW.interact, // нажимает что-то перед собой — когда выполняет команду на компьютере
});
const out = {};
for (const [n, m] of Object.entries(pick)) {
  const tracks = {};
  for (const b in m.tracks) tracks[b] = m.tracks[b].map(r3);
  out[n] = { fps: m.fps, frames: m.frames, loop: !!m.loop, hipsNorm: true, ...(m.speed ? { speed: r3(m.speed) } : {}), hips: m.hips.map(r3), tracks };
  console.log(n.padEnd(8), String(m.frames).padStart(4), (m.frames / m.fps).toFixed(1) + 's', Object.keys(tracks).length + ' bones');
}
fs.writeFileSync(outF, JSON.stringify(out));
console.log('bytes', fs.statSync(outF).size);
