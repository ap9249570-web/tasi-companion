// Жесты, сделанные вручную по ключевым позам: машет («wave») и радуется («joy»).
// Записи из базы Bandai Namco для них выглядели неуклюже. Руки задаются направлениями костей в мире
// (модель стоит лицом к +Z, правая рука в T-позе смотрит в −X), из них считаются локальные повороты
// нормализованных костей VRM. Ноги и вторая рука в клипе не задаются — остаются от стойки.
// node gen.mjs ../../../src/character/motions.json
import fs from 'node:fs';
import * as T from '../../../node_modules/three/build/three.module.js';

const FPS = 30;
const V = (x, y, z) => new T.Vector3(x, y, z).normalize();
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const lerpV = (a, b, k) => a.clone().lerp(b, k).normalize();
const rotAround = (v, axis, ang) => v.clone().applyAxisAngle(axis.clone().normalize(), ang);
function basis(d, h) {
  const a = d.clone().normalize();
  const b = h.clone().addScaledVector(a, -h.dot(a)).normalize();
  return new T.Matrix4().makeBasis(a, b, new T.Vector3().crossVectors(a, b));
}
// Поворот, переводящий кость из покоя (dir0, ось локтя hinge0) в (dir, hinge).
const frameRot = (d, h, d0, h0) => new T.Quaternion().setFromRotationMatrix(basis(d, h).multiply(basis(d0, h0).transpose()));
const euler = (x, y, z) => new T.Quaternion().setFromEuler(new T.Euler(x, y, z));

// Рука одной стороны: направление плеча и предплечья, кисть с отставанием. m = +1 правая, −1 левая.
function arm(m, upper, lower, hand) {
  const d0 = new T.Vector3(-m, 0, 0);
  const h0 = new T.Vector3(0, m, 0); // ось сгиба локтя в T-позе (предплечье уходит вперёд)
  let hinge = new T.Vector3().crossVectors(upper, lower);
  if (hinge.length() < 1e-3) hinge = h0.clone();
  hinge.normalize(); // в покое cross(плечо, согнутое вперёд предплечье) = h0 для обеих рук
  const Wu = frameRot(upper, hinge, d0, h0);
  const Wl = frameRot(lower, hinge, d0, h0);
  const Wh = frameRot(hand, hinge, d0, h0);
  return {
    UpperArm: Wu,
    LowerArm: Wu.clone().invert().multiply(Wl),
    Hand: Wl.clone().invert().multiply(Wh),
  };
}
// Пальцы: формы как в character.js (HANDS), в осях правой руки.
const HANDS = {
  open: { curl: [0.04, 0.05, 0.03], step: 0.015, spread: 0.13, thumb: [[0.1, -0.15, 0], [0, 0, 0.05], [0, 0, 0.05]] },
  fist: { curl: [1.35, 1.6, 1.0], step: 0.03, spread: 0, thumb: [[0.6, -0.6, 0.4], [0, 0, 0.7], [0, 0, 0.6]] },
};
function fingers(side, shape, out) {
  const h = HANDS[shape];
  const m = side === 'left' ? -1 : 1;
  ['Index', 'Middle', 'Ring', 'Little'].forEach((f, i) => {
    out[`${side}${f}Proximal`] = euler(0, m * (1.5 - i) * h.spread, m * (h.curl[0] + i * h.step));
    out[`${side}${f}Intermediate`] = euler(0, 0, m * (h.curl[1] + i * h.step));
    out[`${side}${f}Distal`] = euler(0, 0, m * h.curl[2]);
  });
  ['Metacarpal', 'Proximal', 'Distal'].forEach((j, i) => {
    const t = h.thumb[i];
    out[`${side}Thumb${j}`] = euler(t[0], m * t[1], m * t[2]);
  });
}
function clip(dur, poseAt) {
  const frames = Math.round(dur * FPS);
  const tracks = {};
  for (let k = 0; k < frames; k++) {
    const p = poseAt(k / FPS);
    for (const b in p) (tracks[b] ||= []).push(...p[b].toArray().map((x) => Math.round(x * 1000) / 1000));
  }
  return { fps: FPS, frames, loop: false, hipsNorm: true, noHips: true, hips: new Array(frames * 3).fill(0), tracks };
}

// --- машет: рука поднята, ладонь к зрителю, предплечье качается от локтя, кисть догоняет ---
const DOWN_U = V(-0.12, -1, 0.02), DOWN_L = V(-0.05, -1, 0.12);
const WAVE_U = V(-0.72, -0.42, 0.32), WAVE_L = V(-0.12, 1, 0.08);
const wave = clip(3.0, (t) => {
  const up = smooth(t / 0.4) * (1 - smooth((t - 2.45) / 0.5));
  const sway = up * Math.sin((t - 0.3) * Math.PI * 2 * 2.1); // ~2 взмаха в секунду
  const upper = lerpV(DOWN_U, WAVE_U, up);
  const base = lerpV(DOWN_L, WAVE_L, up);
  const hingeAxis = new T.Vector3().crossVectors(upper, base).normalize();
  const lower = rotAround(base, hingeAxis, sway * 0.38);
  const lag = up * Math.sin((t - 0.3) * Math.PI * 2 * 2.1 - 0.9);
  const hand = rotAround(lower, hingeAxis, lag * 0.35);
  const a = arm(1, upper, lower, hand);
  const p = { rightUpperArm: a.UpperArm, rightLowerArm: a.LowerArm, rightHand: a.Hand };
  p.rightShoulder = euler(0, 0, -0.12 * up);
  // всё тело чуть покачивается в такт, голова наклонена к руке, улыбается зрителю
  p.spine = euler(0, -0.05 * up, 0.04 * up + sway * 0.015);
  p.chest = euler(0, -0.04 * up, 0.03 * up);
  p.upperChest = euler(0, 0, 0.02 * up);
  p.neck = euler(0, 0.04 * up, 0.04 * up);
  p.head = euler(0.04 * up, 0.08 * up, 0.12 * up + sway * 0.03);
  fingers('right', 'open', p);
  return p;
});

// --- радуется: «ура!» — кулачки у груди, два энергичных рывка вниз, плечи вверх, голова качается ---
const JOY_U = (m) => V(-m * 0.3, -0.85, 0.42), JOY_L = (m) => V(m * 0.24, 0.75, 0.6);
const joy = clip(2.4, (t) => {
  const on = smooth(t / 0.3) * (1 - smooth((t - 1.95) / 0.4));
  // два рывка: быстро вниз и обратно (фаза 0..1 → импульс)
  const pump = on * Math.max(0, Math.sin(Math.min(1, Math.max(0, (t - 0.35) / 1.4)) * Math.PI * 4)) ** 1.5;
  const p = {};
  for (const [m, side] of [[1, 'right'], [-1, 'left']]) {
    const upper = lerpV(DOWN_U.clone().setX(-m * 0.12), JOY_U(m), on);
    const base = lerpV(DOWN_L.clone().setX(-m * 0.05), JOY_L(m), on);
    const hingeAxis = new T.Vector3().crossVectors(upper, base).normalize();
    const lower = rotAround(base, hingeAxis, -pump * 0.45); // минус — локоть разгибается, кулачки вниз
    const a = arm(m, upper, lower, lower);
    p[`${side}UpperArm`] = a.UpperArm;
    p[`${side}LowerArm`] = a.LowerArm;
    p[`${side}Hand`] = a.Hand;
    p[`${side}Shoulder`] = euler(0, 0, m * -0.1 * on - m * 0.08 * pump);
    fingers(side, 'fist', p);
  }
  const bob = Math.sin(t * Math.PI * 2 * 1.4);
  p.spine = euler(-0.04 * on + 0.05 * pump, 0, 0);
  p.chest = euler(-0.03 * on, 0, 0);
  p.neck = euler(0, 0, 0.05 * on * bob);
  p.head = euler(-0.06 * on + 0.04 * pump, 0, 0.12 * on * bob);
  return p;
});

const file = process.argv[2];
const M = JSON.parse(fs.readFileSync(file, 'utf8'));
M.wave = wave;
M.joy = joy;
fs.writeFileSync(file, JSON.stringify(M));
console.log('wave', wave.frames, 'joy', joy.frames);
