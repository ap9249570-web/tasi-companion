import * as T from './vendor.js';
const V = (a) => new T.Vector3().copy(a);
const norm = (v) => v.clone().normalize();
const UP = new T.Vector3(0, 1, 0);

// ---- VRM rest pose (normalized rig: identity rotations, world positions) ----
const loader = new T.GLTFLoader();
loader.register((p) => new T.VRMLoaderPlugin(p));
loader.register((p) => new T.VRMAnimationLoaderPlugin(p));
const vrm = (await loader.loadAsync('tasi.vrm')).userData.vrm;
vrm.scene.updateMatrixWorld(true);
const node = (n) => vrm.humanoid.getNormalizedBoneNode(n);
const rp = {};
for (const n of Object.keys(vrm.humanoid.humanBones)) { const o = node(n); if (o) rp[n] = o.getWorldPosition(new T.Vector3()); }
const BONES = ['hips','spine','chest','upperChest','neck','head','leftShoulder','rightShoulder','leftUpperArm','rightUpperArm','leftLowerArm','rightLowerArm','leftHand','rightHand','leftUpperLeg','rightUpperLeg','leftLowerLeg','rightLowerLeg','leftFoot','rightFoot'];
const PARENT = { spine:'hips', chest:'spine', upperChest:'chest', neck:'upperChest', head:'neck', leftShoulder:'upperChest', rightShoulder:'upperChest',
  leftUpperArm:'leftShoulder', rightUpperArm:'rightShoulder', leftLowerArm:'leftUpperArm', rightLowerArm:'rightUpperArm', leftHand:'leftLowerArm', rightHand:'rightLowerArm',
  leftUpperLeg:'hips', rightUpperLeg:'hips', leftLowerLeg:'leftUpperLeg', rightLowerLeg:'rightUpperLeg', leftFoot:'leftLowerLeg', rightFoot:'rightLowerLeg' };
const vrmStand = rp.hips.y - (rp.leftFoot.y + rp.rightFoot.y) / 2;

function basis(d, h) {
  const a = norm(d); const b = h.clone().addScaledVector(a, -h.dot(a)).normalize(); const c = new T.Vector3().crossVectors(a, b);
  return new T.Matrix4().makeBasis(a, b, c);
}
function frameRot(d, h, d0, h0) {
  const m = basis(d, h).multiply(basis(d0, h0).transpose());
  return new T.Quaternion().setFromRotationMatrix(m);
}
// rest directions
const X = new T.Vector3(1,0,0), Z = new T.Vector3(0,0,1);
const REST = {
  hips: [V(rp.upperChest).sub(rp.hips), X],
  spine: [V(rp.chest).sub(rp.spine), X],
  upperChest: [V(rp.neck).sub(rp.upperChest), X],
  neck: [V(rp.head).sub(rp.neck), X],
  leftShoulder: [V(rp.leftUpperArm).sub(rp.leftShoulder), Z], rightShoulder: [V(rp.rightUpperArm).sub(rp.rightShoulder), Z],
  leftUpperArm: [V(rp.leftLowerArm).sub(rp.leftUpperArm), new T.Vector3(0,-1,0)], rightUpperArm: [V(rp.rightLowerArm).sub(rp.rightUpperArm), new T.Vector3(0,1,0)],
  leftLowerArm: [V(rp.leftHand).sub(rp.leftLowerArm), new T.Vector3(0,-1,0)], rightLowerArm: [V(rp.rightHand).sub(rp.rightLowerArm), new T.Vector3(0,1,0)],
  leftUpperLeg: [V(rp.leftLowerLeg).sub(rp.leftUpperLeg), X], rightUpperLeg: [V(rp.rightLowerLeg).sub(rp.rightUpperLeg), X],
  leftLowerLeg: [V(rp.leftFoot).sub(rp.leftLowerLeg), X], rightLowerLeg: [V(rp.rightFoot).sub(rp.rightLowerLeg), X],
  leftFoot: [V(rp.leftToes).sub(rp.leftFoot), X], rightFoot: [V(rp.rightToes).sub(rp.rightFoot), X],
};

// ---- BVH FK ----
async function bvhFrames(file) {
  const text = await (await fetch('bvh/' + file)).text();
  const r = new T.BVHLoader().parse(text);
  const helper = new T.SkeletonHelper(r.skeleton.bones[0]);
  helper.skeleton = r.skeleton;
  const mixer = new T.AnimationMixer(helper);
  mixer.clipAction(r.clip).play();
  const by = Object.fromEntries(r.skeleton.bones.map((b) => [b.name, b]));
  const fps = Math.round(1 / (r.clip.duration / (r.clip.tracks[0].times.length - 1)));
  const n = r.clip.tracks[0].times.length;
  const frames = [];
  for (let i = 0; i < n; i++) {
    mixer.setTime(i / fps);
    r.skeleton.bones[0].updateMatrixWorld(true);
    const f = {};
    for (const k in by) f[k] = by[k].getWorldPosition(new T.Vector3()).multiplyScalar(0.01);
    f.__q = {}; for (const k in by) f.__q[k] = by[k].getWorldQuaternion(new T.Quaternion());
    frames.push(f);
  }
  return { fps, frames };
}

function retargetFrame(f, yaw) {
  const R = new T.Quaternion().setFromAxisAngle(UP, yaw);
  const p = {}; for (const k in f) if (k !== '__q') p[k] = f[k].clone().applyQuaternion(R);
  const q = {}; for (const k in f.__q) q[k] = R.clone().multiply(f.__q[k]);
  // Поворот кости относительно родителя из записи, перенесённый в оси уже найденного родителя VRM:
  // так кисть и голова получают свои движения (наклон, поворот), а не застывают вместе с предплечьем и шеей.
  const relFrom = (child, parent, Wparent) => q[child].clone().multiply(q[parent].clone().invert()).multiply(Wparent);
  const s = (a, b) => V(p[a]).sub(p[b]);
  const hipLat = s('UpperLeg_L', 'UpperLeg_R'), shLat = s('Shoulder_L', 'Shoulder_R');
  const W = {};
  const up = s('Chest', 'Hips');
  W.hips = frameRot(up, hipLat, ...REST.hips);
  const hipsFwd = new T.Vector3().crossVectors(hipLat, up).normalize();
  W.spine = frameRot(s('Chest', 'Spine'), hipLat.clone().normalize().add(shLat.clone().normalize()), ...REST.spine);
  W.upperChest = frameRot(s('Neck', 'Chest'), shLat, ...REST.upperChest);
  W.chest = W.spine.clone().slerp(W.upperChest, 0.5);
  W.neck = frameRot(s('Head', 'Neck'), shLat, ...REST.neck);
  W.head = relFrom('Head', 'Neck', W.neck);
  const chestFwd = new T.Vector3().crossVectors(shLat, s('Neck', 'Chest')).normalize();
  for (const [side, S, sign] of [['left', 'L', -1], ['right', 'R', 1]]) {
    W[side + 'Shoulder'] = frameRot(s('UpperArm_' + S, 'Shoulder_' + S), chestFwd, ...REST[side + 'Shoulder']);
    const dU = s('LowerArm_' + S, 'UpperArm_' + S), dL = s('Hand_' + S, 'LowerArm_' + S);
    let h = hinge(dU, dL, new T.Vector3().crossVectors(norm(dU), chestFwd));
    W[side + 'UpperArm'] = frameRot(dU, h, ...REST[side + 'UpperArm']);
    W[side + 'LowerArm'] = frameRot(dL, h, ...REST[side + 'LowerArm']);
    W[side + 'Hand'] = relFrom('Hand_' + S, 'LowerArm_' + S, W[side + 'LowerArm']);
    const lU = s('LowerLeg_' + S, 'UpperLeg_' + S), lL = s('Foot_' + S, 'LowerLeg_' + S);
    const kh = hinge(lU, lL, new T.Vector3().crossVectors(norm(lU), hipsFwd.clone().negate()));
    W[side + 'UpperLeg'] = frameRot(lU, kh, ...REST[side + 'UpperLeg']);
    W[side + 'LowerLeg'] = frameRot(lL, kh, ...REST[side + 'LowerLeg']);
    W[side + 'Foot'] = frameRot(s('Toes_' + S, 'Foot_' + S), kh, ...REST[side + 'Foot']);
  }
  const L = {};
  for (const b of BONES) L[b] = PARENT[b] ? W[PARENT[b]].clone().invert().multiply(W[b]) : W[b].clone();
  return { L, p };
}
function hinge(dU, dL, fallback) {
  const c = new T.Vector3().crossVectors(norm(dU), norm(dL));
  const s = Math.min(1, Math.max(0, (c.length() - 0.1) / 0.3));
  const f = fallback.normalize();
  if (s === 0) return f;
  c.normalize();
  if (c.dot(f) < 0 && s < 1) { /* keep continuity */ }
  return f.multiplyScalar(1 - s).add(c.multiplyScalar(s)).normalize();
}

function yawOf(fwd) { return Math.atan2(fwd.x, fwd.z); } // angle from +Z
function frontYaw(f) { const lat = V(f.UpperLeg_L).sub(f.UpperLeg_R); const up = V(f.Chest).sub(f.Hips); const fwd = new T.Vector3().crossVectors(lat, up); return -yawOf(fwd.setY(0).normalize()); }

const out = {};
const r4 = (x) => Math.round(x * 10000) / 10000;
function pack(name, fps, Ls, hipsOff, extra) {
  const tracks = {};
  for (const b of BONES) tracks[b] = Ls.flatMap((L) => L[b].toArray().map(r4));
  out[name] = { fps, frames: Ls.length, tracks, hips: hipsOff.flatMap((v) => v.toArray().map(r4)), ...extra };
}
function bvhScale(frames) {
  const f = frames[0];
  const leg = (S) => f['UpperLeg_' + S].distanceTo(f['LowerLeg_' + S]) + f['LowerLeg_' + S].distanceTo(f['Foot_' + S]);
  const bvhStand = (f.Hips.y - (f.UpperLeg_L.y + f.UpperLeg_R.y) / 2) + (leg('L') + leg('R')) / 2;
  return { scale: vrmStand / bvhStand, bvhStand };
}

async function once(name, file, opts = {}) {
  const { fps, frames } = await bvhFrames(file);
  const yaw = frontYaw(frames[0]);
  const { scale } = bvhScale(frames);
  const groundY = Math.min(...frames.map((f) => Math.min(f.Foot_L.y, f.Foot_R.y)));
  const Ls = [], H = [];
  let p0;
  for (const f of frames) {
    const { L, p } = retargetFrame(f, yaw);
    if (!p0) p0 = p.Hips.clone();
    Ls.push(L);
    const hy = (p.Hips.y - groundY) * scale + Math.min(rp.leftFoot.y, rp.rightFoot.y) - rp.hips.y;
    H.push(new T.Vector3((p.Hips.x - p0.x) * scale, hy, (p.Hips.z - p0.z) * scale));
  }
  // trim to motion span
  const diff = (a, b) => BONES.reduce((s, k) => s + a[k].angleTo(b[k]), 0);
  let a = 0, z = Ls.length - 1;
  const first = Ls[0], last = Ls[z];
  while (a < z && diff(Ls[a], first) < 0.05) a++;
  while (z > a && diff(Ls[z], last) < 0.05) z--;
  a = Math.max(0, a - Math.round(fps * 0.3)); z = Math.min(Ls.length - 1, z + Math.round(fps * 0.3));
  if (opts.from != null) a = Math.round(opts.from * fps);
  if (opts.to != null) z = Math.round(opts.to * fps);
  const H0 = H[a].clone().setY(0);
  pack(name, fps, Ls.slice(a, z + 1), H.slice(a, z + 1).map((v) => v.clone().sub(H0)), { loop: false, src: file });
}

async function walk(name, file) {
  const { fps, frames } = await bvhFrames(file);
  const { scale } = bvhScale(frames);
  const n = frames.length;
  // steady region: middle 60%
  const s0 = Math.floor(n * 0.25), s1 = Math.floor(n * 0.75);
  const travel = V(frames[s1].Hips).sub(frames[s0].Hips).setY(0);
  const yaw = -yawOf(travel.clone().normalize());
  const groundY = Math.min(...frames.map((f) => Math.min(f.Foot_L.y, f.Foot_R.y)));
  const all = frames.map((f) => retargetFrame(f, yaw));
  const diff = (a, b) => BONES.reduce((s, k) => s + a.L[k].angleTo(b.L[k]), 0);
  let best = { e: 1e9 };
  for (let P = 20; P <= 50; P++) for (let i = s0; i + P < s1; i++) {
    const e = diff(all[i], all[i + P]) + Math.abs(all[i].p.Hips.y - all[i + P].p.Hips.y) * 20;
    if (e < best.e) best = { e, i, P };
  }
  const { i, P } = best;
  const dist = all[i + P].p.Hips.z - all[i].p.Hips.z, sideDrift = all[i + P].p.Hips.x - all[i].p.Hips.x;
  const speed = (dist * scale) / (P / fps);
  const Ls = [], H = [];
  const ankle = Math.min(rp.leftFoot.y, rp.rightFoot.y);
  for (let k = 0; k < P; k++) {
    const t = k / P;
    const L = {};
    for (const b of BONES) {
      const err = all[i + P].L[b].clone().multiply(all[i].L[b].clone().invert()); // end = err * start
      L[b] = new T.Quaternion().slerp(err.invert(), t).multiply(all[i + k].L[b]);
    }
    Ls.push(L);
    const p = all[i + k].p, p0 = all[i].p;
    const hy = (p.Hips.y - groundY) * scale + ankle - rp.hips.y;
    H.push(new T.Vector3((p.Hips.x - p0.x - sideDrift * t) * scale, hy, (p.Hips.z - p0.z - dist * t) * scale));
  }
  pack(name, fps, Ls, H, { loop: true, speed: r4(speed), src: file, err: r4(best.e) });
}

async function vrma(name, file) {
  const gltf = await loader.loadAsync(file);
  const clip = T.createVRMAnimationClip(gltf.userData.vrmAnimations[0], vrm);
  const mixer = new T.AnimationMixer(vrm.scene);
  mixer.clipAction(clip).play();
  const fps = 30, n = Math.round(clip.duration * fps);
  const Ls = [], H = [];
  for (let k = 0; k < n; k++) {
    mixer.setTime(k / fps);
    const L = {}; for (const b of BONES) L[b] = node(b).quaternion.clone();
    Ls.push(L); H.push(node('hips').position.clone().sub(rp.hips));
  }
  for (const b of BONES) node(b).quaternion.identity();
  node('hips').position.copy(rp.hips);
  pack(name, fps, Ls, H, { loop: true, src: file });
}

window.__run = async (jobs) => {
  for (const [kind, name, file, opts] of jobs) {
    try { await ({ once, walk, vrma })[kind](name, file, opts); } catch (e) { out[name] = { error: String(e.stack || e) }; }
  }
  return out;
};
window.__ready = true;
