// 3D-персонаж на рабочем столе: модель VRM в прозрачном окне.
// Окно маленькое и двигается само (ходьба, перетаскивание, падение), а модель всегда в его центре.
// Стойка, ходьба и жесты (машет, кланяется, радуется, удивляется, танцует, кивает...) — записанные движения
// из motions.json, у новых и с пальцами. Поверх них процедурные позы: «думает», «слушает», висит в руке, сидит на краю панели, свесив ноги,
// зевает, спит, грустит, жмурится, когда её гладят. Голова и взгляд следят за мышью.
import * as T from './vendor.js';

const api = window.tasiChar;
const canvas = document.getElementById('stage');
const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = T.SRGBColorSpace;
// Сглаживание. Окно маленькое, и при масштабе экрана 100% тонкие пряди, ресницы и контуры рвутся «лесенкой».
// Поэтому рисуем вдвое плотнее экрана (плюс MSAA), а браузер ужимает картинку до окна — каждый пиксель
// усредняет 4 точки. Окно небольшое, так что даже вдвое плотнее это меньше пикселей, чем на одном экране:
// предел SS_BUDGET держит нагрузку, если персонажа сделать очень большим.
const SS = 2;
const SS_BUDGET = 1.6e6; // пикселей в кадре
function pixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  const fit = Math.sqrt(SS_BUDGET / (W * H));
  return Math.max(dpr, Math.min(dpr * SS, fit, 4));
}
const gl = renderer.getContext();

const scene = new T.Scene();
const sun = new T.DirectionalLight(0xffffff, Math.PI);
scene.add(sun);
scene.add(sun.target);
const camera = new T.PerspectiveCamera(14, 1, 0.1, 50);

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// Плавное приближение к цели, не зависящее от частоты кадров.
const ease = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const smooth = (x) => x * x * (3 - 2 * x);

// ---------- окно и экран ----------

let W = 240;
let H = 400;
const pos = { x: 0, y: 0 }; // левый верхний угол окна на экране
const vel = { x: 0, y: 0 }; // скорость окна, пикселей в секунду
let area = { x: 0, y: 0, width: 1920, height: 1040 }; // рабочая область экрана без панели задач
let cfg = { mode: 'chatty', walk: true };
let mpp = 0.0045; // метров модели на пиксель окна
let modelTop = 1.6;
// Где стоят ноги: на панели задач или на верхнем краю окна, на которое она залезла.
let plat = null; // активное окно Windows { id, x, y, w, h, area } в точках экрана
let perch = null; // окно, на котором она стоит: { id, x, y, w, h }
const footPad = () => (modelTop * 0.015) / mpp; // ступни чуть выше нижнего края её окна
const ground = () => (perch ? perch.y - H + footPad() : area.y + area.height - H);
let lastSent = { x: NaN, y: NaN };

function sendPos() {
  const x = Math.round(pos.x);
  const y = Math.round(pos.y);
  if (x === lastSent.x && y === lastSent.y) return;
  lastSent = { x, y };
  api.move(x, y);
}

function applyConfig(c) {
  const resized = c.bounds && (c.bounds.width !== W || c.bounds.height !== H);
  cfg = { ...cfg, ...c };
  if (c.area) area = c.area;
  // Сменили внешность — проще всего перезагрузить окно с новой моделью.
  if (vrm && c.model && c.model !== modelName) location.reload();
  if (c.rescued) {
    // Главный процесс вернул её на экран: прежний полёт или прогулку забываем.
    vel.x = vel.y = 0;
    perch = null;
    if (act.name === 'walk') start('idle', 3);
  }
  if (c.bounds) {
    W = c.bounds.width;
    H = c.bounds.height;
    pos.x = c.bounds.x;
    pos.y = c.bounds.y;
    lastSent = { x: pos.x, y: pos.y };
  }
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(W, H, false);
  frame();
  if (resized) resetSprings = true;
  if (!canWalk() && act.name === 'walk') start('idle', rand(3, 6));
}

// Кадр камеры: модель целиком, ноги у нижнего края окна.
function frame() {
  const viewH = modelTop * 1.1;
  mpp = viewH / H;
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  camera.userData.viewH = viewH;
}

// ---------- руки в кадре ----------
// Окно уже размаха рук (ширина 0.6 высоты), поэтому вытянутая рука (машет, бросает, потягивается)
// могла уйти за край окна, и её срезало ровной линией. Каждый кадр смотрим, где кисти и пальцы,
// и если они у края, камера плавно отъезжает (ноги остаются у нижнего края), а потом возвращается.
// mpp (метры на пиксель окна) при этом не меняется: окно и мир ходят как прежде, меняется только кадр.
const FIT_EDGE = 0.93; // кисть держим не ближе этой доли от центра до края окна
let fit = 1; // во сколько раз кадр сейчас больше обычного
let reach = [];
const fitV = new T.Vector3();
function fitArms(dt) {
  camera.updateMatrixWorld(); // матрицы камеры этого кадра, а не прошлого рисования
  let need = 1;
  for (const node of reach) {
    node.getWorldPosition(fitV).project(camera);
    // Проекция сделана при текущем fit; пересчитываем, сколько нужно при fit = 1.
    need = Math.max(need, (Math.abs(fitV.x) * fit) / FIT_EDGE, ((fitV.y + 1) * fit) / (1 + FIT_EDGE));
  }
  if (!Number.isFinite(need)) return;
  // Отъезжаем сразу (иначе кисть всё-таки срезает),
  // а возвращаемся медленно, чтобы персонаж не «дышал» размером.
  fit = need > fit ? Math.min(need, 1.6) : ease(fit, need, 1.5, dt);
}
function placeCamera(x, y) {
  const viewH = camera.userData.viewH * fit;
  const cy = y + viewH / 2 - modelTop * 0.015; // нижний край кадра на месте при любом fit
  camera.position.set(x, cy, viewH / 2 / Math.tan((camera.fov * Math.PI) / 360));
  camera.lookAt(x, cy, 0);
}

// ---------- модель ----------

let vrm = null;
let resetSprings = false; // после переноса модели волосы ставим на место, а не даём им взлететь
let hipsHeight = 0.85;
const bones = {};
const BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot',
];
const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
// Кости, которые двигают только записи (в процедурной позе их нет): пальцы, большие пальцы, носки.
const EXTRA_BONES = ['leftToes', 'rightToes'];
for (const side of ['left', 'right']) {
  for (const f of FINGERS) for (const j of ['Proximal', 'Intermediate', 'Distal']) EXTRA_BONES.push(`${side}${f}${j}`);
  for (const j of ['Metacarpal', 'Proximal', 'Distal']) EXTRA_BONES.push(`${side}Thumb${j}`);
}
// Внешности на выбор (настройка characterModel). Файлы VRM лежат рядом, условия — в MODEL-LICENSE.md.
const MODELS = { shino: 'models/shino.vrm', vita: 'models/vita.vrm', neko: 'models/neko.vrm', neko2: 'models/neko2.vrm', classic: 'tasi.vrm' };
let surprisedName = 'surprised';
let modelName = '';
let v0 = false; // модель VRM 0.x: оси костей зеркальны по X и Z относительно записей
const restHips = new T.Vector3();
const hipsSmooth = new T.Vector3();

// ---------- записанные движения ----------
// motions.json: для каждого клипа кватернионы костей по кадрам и смещение таза (см. scripts/motions).
let motions = null;
const qa = new T.Quaternion();
const qb = new T.Quaternion();
function frameAt(m, time) {
  const n = m.frames;
  let f = time * m.fps;
  f = m.loop ? ((f % n) + n) % n : clamp(f, 0, n - 1);
  const i = Math.floor(f);
  return { i, j: m.loop ? (i + 1) % n : Math.min(i + 1, n - 1), u: f - i };
}
function sampleBone(m, at, bone, out) {
  const tr = m.tracks[bone];
  if (!tr) return null; // в записи нет этой кости (пальцы в старых клипах) — остаётся процедурная поза
  qa.fromArray(tr, at.i * 4);
  qb.fromArray(tr, at.j * 4);
  return out.copy(qa).slerp(qb, at.u);
}
function sampleHips(m, at, out) {
  const h = m.hips;
  out.set(
    h[at.i * 3] + (h[at.j * 3] - h[at.i * 3]) * at.u,
    h[at.i * 3 + 1] + (h[at.j * 3 + 1] - h[at.i * 3 + 1]) * at.u,
    h[at.i * 3 + 2] + (h[at.j * 3 + 2] - h[at.i * 3 + 2]) * at.u
  );
  // Смещение таза записано в долях высоты таза: так оно подходит модели любого роста.
  return m.hipsNorm ? out.multiplyScalar(hipsHeight) : out;
}
const clipLength = (name) => motions[name].frames / motions[name].fps;
const lookTarget = new T.Object3D();
scene.add(lookTarget);

// Текстуры под углом (юбка, волосы сбоку) без анизотропной фильтрации мылятся и мерцают; а края вырезов
// по прозрачности (пряди, ресницы) MSAA не сглаживает — для них включаем alphaToCoverage.
function smoothMaterials(root) {
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      for (const v of Object.values(m)) if (v?.isTexture && v.anisotropy < aniso) (v.anisotropy = aniso), (v.needsUpdate = true);
      for (const u of Object.values(m.uniforms || {})) if (u?.value?.isTexture && u.value.anisotropy < aniso) (u.value.anisotropy = aniso), (u.value.needsUpdate = true);
      if (m.alphaTest > 0 && !m.transparent) m.alphaToCoverage = true;
    }
  });
}

// ---------- эмоции и рот ----------
// У VRoid есть как улыбка на всё лицо, так и авторские формы отдельно для глаз и бровей.
// При потягивании используем только верх лица, а во время речи оставляем рот гласным.
const upperFace = {};
function findUpperFace(gltf, ex) {
  for (const name of ['happy', 'relaxed', 'sad', 'angry', surprisedName]) {
    const parts = [];
    for (const bind of ex.getExpression(name)?.binds || []) {
      for (const mesh of bind.primitives || []) {
        const ref = gltf.parser.associations.get(mesh);
        const def = gltf.parser.json.meshes[ref?.meshes];
        // VRM 0 хранит имена на примитиве, VRM 1 — на сетке.
        const names = def?.extras?.targetNames || def?.primitives[ref?.primitives]?.extras?.targetNames;
        const full = names?.[bind.index];
        if (!full?.includes('Fcl_ALL_')) continue;
        for (const region of ['EYE', 'BRW']) {
          const index = names.indexOf(full.replace('Fcl_ALL_', 'Fcl_' + region + '_'));
          if (index >= 0) parts.push({ mesh, index, weight: bind.weight });
        }
      }
    }
    upperFace[name] = parts;
  }
}

function emo(ex, name, value, free, eyes = value) {
  const full = value * free;
  ex.setValue(name, full);
  for (const part of upperFace[name]) {
    part.mesh.morphTargetInfluences[part.index] = (eyes - full) * part.weight;
  }
}

async function loadModel() {
  const loader = new T.GLTFLoader();
  loader.register((parser) => new T.VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(MODELS[cfg.model] || MODELS.shino);
  modelName = cfg.model;
  vrm = gltf.userData.vrm;
  T.VRMUtils.removeUnnecessaryVertices(gltf.scene);
  T.VRMUtils.combineSkeletons(gltf.scene);
  vrm.scene.traverse((o) => (o.frustumCulled = false));
  smoothMaterials(vrm.scene);
  // Модели VRM 0.x смотрят в другую сторону — разворачиваем к зрителю.
  v0 = vrm.meta?.metaVersion === '0';
  if (v0) T.VRMUtils.rotateVRM0(vrm);
  for (const name of BONES) bones[name] = vrm.humanoid.getNormalizedBoneNode(name);
  for (const name of EXTRA_BONES) {
    const b = vrm.humanoid.getNormalizedBoneNode(name);
    if (b) bones[name] = b;
  }
  // В моделях VRoid выражение удивления называется «Surprised» — даём ему обычное имя.
  const ex = vrm.expressionManager;
  surprisedName = ex && !ex.getExpression('surprised') && ex.getExpression('Surprised') ? 'Surprised' : 'surprised';
  if (ex) findUpperFace(gltf, ex);
  vrm.lookAt.target = lookTarget;
  modelTop = new T.Box3().setFromObject(vrm.scene).max.y || 1.6;
  scene.add(vrm.scene);
  vrm.update(0);
  vrm.scene.updateMatrixWorld(true);
  hipsHeight = bones.hips.getWorldPosition(new T.Vector3()).y || 0.85;
  restHips.copy(bones.hips.position);
  motions = await (await fetch('motions.json')).json();
  // Запись стойки сдвинута вбок на ~0.17 высоты таза, а жесты записаны от центра. Из-за этого в покое
  // она стояла не посередине окна, и вытянутая в сторону рука (машет) уходила за край окна. Ставим стойку в центр.
  const ih = motions.idle.hips;
  let mid = 0;
  for (let i = 0; i < ih.length; i += 3) mid += ih[i];
  mid /= ih.length / 3;
  for (let i = 0; i < ih.length; i += 3) ih[i] -= mid;
  reach = ['leftHand', 'rightHand', 'leftLowerArm', 'rightLowerArm', 'leftMiddleDistal', 'rightMiddleDistal', 'leftThumbDistal', 'rightThumbDistal']
    .map((b) => vrm.humanoid.getRawBoneNode(b))
    .filter(Boolean);
  CLIP_SPEED = motions.walk.speed * (motions.walk.hipsNorm ? hipsHeight : 1);
  WALK_SPEED = CLIP_SPEED * 0.8;
  addBlush();
  frame();
  tuneSprings();
  if (TAILS[cfg.model]) {
    addTail(TAILS[cfg.model]);
    addEars(TAILS[cfg.model]);
  }
  resetSprings = true;
}

// ---------- хвост ----------
// В моделях из VRoid Studio хвоста нет, поэтому кошкодевочке его дорисовываем: цепочка костей от таза,
// трубка, натянутая на них, и пружины VRM на каждой кости — хвост качается при ходьбе и переносе, как волосы,
// и не проходит сквозь ноги (коллайдеры тела те же, что у волос).
const TAILS = {
  neko: { color: 0x3d3360, length: 0.6, root: 0.03 }, // под тёмно-фиолетовые волосы образца B
  neko2: { color: 0x4a3129, length: 0.6, root: 0.03 }, // под каштановые волосы образца A
};
// Кошачьи ушки на макушке: снаружи цвета волос, внутри розовые. Едут вместе с головой.
function addEars(t) {
  const head = vrm.humanoid.getRawBoneNode('head');
  if (!head) return;
  const k = hipsHeight / 0.85;
  const e = t.ears || {};
  vrm.scene.updateMatrixWorld(true);
  const outer = new T.MeshToonMaterial({ color: e.color ?? t.color });
  const inner = new T.MeshToonMaterial({ color: e.inner ?? 0xf2a7b8 });
  for (const s of [-1, 1]) {
    const ear = new T.Group();
    const shell = new T.Mesh(new T.ConeGeometry(0.05 * k, 0.1 * k, 4, 1), outer);
    shell.scale.set(1, 1, 0.45); // плоское, как у кошки
    shell.rotation.y = Math.PI / 4; // ребром вперёд
    const lining = new T.Mesh(new T.ConeGeometry(0.036 * k, 0.076 * k, 4, 1), inner);
    lining.scale.set(1, 1, 0.3);
    lining.rotation.y = Math.PI / 4;
    lining.position.set(0, -0.006 * k, 0.012 * k);
    ear.add(shell, lining);
    // Мир: модель смотрит на +Z. Ушки по бокам макушки, чуть назад и наклонены наружу.
    ear.position.set(s * (e.x ?? 0.062) * k, modelTop - (e.drop ?? 0.025) * k, (e.z ?? -0.005) * k);
    ear.rotation.set(-0.12, 0, -s * 0.38);
    for (const m of [shell, lining]) m.frustumCulled = false;
    scene.add(ear);
    ear.updateMatrixWorld(true);
    head.attach(ear);
  }
}

const TAIL_BONES = 9;
const TAIL_SIDES = 10;
const TAIL_RINGS = 6; // колец трубки на одну кость

function addTail(t) {
  const sm = vrm.springBoneManager;
  const hips = vrm.humanoid.getRawBoneNode('hips');
  if (!sm || !hips) return;
  const k = hipsHeight / 0.85; // под рост модели
  const len = t.length * k;
  vrm.scene.updateMatrixWorld(true);
  // Форма в покое (в мире: модель смотрит на +Z): от поясницы назад и вниз, к кончику плавно загибается вверх.
  const base = hips.getWorldPosition(new T.Vector3()).add(new T.Vector3(0, -0.04 * k, -0.09 * k));
  const pts = [base.clone()];
  for (let i = 1; i <= TAIL_BONES; i++) {
    const a = (-75 + 185 * (i / TAIL_BONES) ** 1.4) * (Math.PI / 180); // угол к горизонтали
    pts.push(pts[i - 1].clone().add(new T.Vector3(0, Math.sin(a), -Math.cos(a)).multiplyScalar(len / TAIL_BONES)));
  }
  // Кости: каждая — дочерняя предыдущей, повёрнутых осей нет (attach сохраняет положение в мире).
  const chain = [];
  let parent = hips;
  for (const p of pts) {
    const b = new T.Bone();
    b.name = `Tail_${chain.length}`;
    scene.add(b);
    b.position.copy(p);
    b.updateMatrixWorld(true);
    parent.attach(b);
    parent.updateMatrixWorld(true);
    chain.push(b);
    parent = b;
  }
  // Трубка в системе модели; каждое кольцо привязано к двум соседним костям.
  const toLocal = new T.Matrix4().copy(vrm.scene.matrixWorld).invert();
  const pos = [];
  const nrm = [];
  const idx = [];
  const wIdx = [];
  const wGt = [];
  const rings = TAIL_BONES * TAIL_RINGS;
  const up = new T.Vector3(0, 1, 0);
  const dir = new T.Vector3();
  const side = new T.Vector3();
  const ring = new T.Vector3();
  for (let r = 0; r <= rings; r++) {
    const s = r / TAIL_RINGS; // в костях от основания
    const i = Math.min(Math.floor(s), TAIL_BONES - 1);
    const f = s - i;
    const c = new T.Vector3().lerpVectors(pts[i], pts[i + 1], f);
    dir.subVectors(pts[i + 1], pts[i]).normalize();
    side.crossVectors(dir, up).normalize();
    const u = r / rings;
    // Толщина: у основания тоньше, посередине пушистее, кончик скруглён.
    const rad = t.root * k * (0.75 + 0.45 * Math.sin(Math.PI * Math.min(1, u * 1.3)) * (1 - u * 0.4)) * Math.sqrt(Math.max(0, 1 - Math.max(0, (u - 0.93) / 0.07) ** 2));
    const up2 = new T.Vector3().crossVectors(side, dir).normalize();
    for (let a = 0; a < TAIL_SIDES; a++) {
      const ang = (a / TAIL_SIDES) * Math.PI * 2;
      ring.copy(side).multiplyScalar(Math.cos(ang)).addScaledVector(up2, Math.sin(ang));
      const v = c.clone().addScaledVector(ring, rad).applyMatrix4(toLocal);
      pos.push(v.x, v.y, v.z);
      const n = ring.clone().transformDirection(toLocal);
      nrm.push(n.x, n.y, n.z);
      wIdx.push(i, i + 1, 0, 0);
      wGt.push(1 - f, f, 0, 0);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let a = 0; a < TAIL_SIDES; a++) {
      const p = r * TAIL_SIDES + a;
      const q = r * TAIL_SIDES + ((a + 1) % TAIL_SIDES);
      idx.push(p, p + TAIL_SIDES, q, q, p + TAIL_SIDES, q + TAIL_SIDES);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(wIdx, 4));
  geo.setAttribute('skinWeight', new T.Float32BufferAttribute(wGt, 4));
  geo.setIndex(idx);
  const mesh = new T.SkinnedMesh(geo, new T.MeshToonMaterial({ color: t.color }));
  mesh.name = 'Tail';
  mesh.frustumCulled = false;
  vrm.scene.add(mesh);
  mesh.updateMatrixWorld(true);
  mesh.bind(new T.Skeleton(chain));
  // Пружины: у основания жёстче, к кончику мягче; та же система отсчёта, что у волос.
  const Joint = sm.joints.values().next().value?.constructor;
  if (!Joint || location.search.includes('notail')) return;
  const groups = sm.colliderGroups;
  for (let i = 0; i < TAIL_BONES; i++) {
    const j = new Joint(chain[i], chain[i + 1], {
      hitRadius: t.root * k,
      stiffness: 2.6 - 1.4 * (i / TAIL_BONES),
      gravityPower: 0.04,
      dragForce: 0.45,
    }, groups);
    j.center = springCenter;
    j.setInitState();
    sm.addJoint(j);
  }
}

// ---------- вторичная физика: волосы, юбка, рукава ----------
// Пружины из модели (VRM spring bones) настроены авторами под стоящую на месте фигуру:
// юбка почти без затухания болтается как желе, а волосы при ходьбе и переносе окна
// разлетаются горизонтально. Здесь — свои настройки и «ощущаемая» скорость тела.

const SPRING_STEP = 1 / 60; // считаем ровно 60 раз в секунду при любой частоте экрана
const SPRING_MAX_SPEED = 0.45; // м/с: быстрее этого движение окна волосы не «чувствуют»
const SPRING_EASE = 14; // как быстро волосы замечают смену скорости (1/с): рывок мышью смягчается
// По имени кости: [жёсткость ×, затухание, тяжесть].
const SPRING_KINDS = [
  [/hair/i, [1.6, 0.55, 0.15]],
  [/skirt|tops|coat|cloth/i, [1.5, 0.35, 0.25]],
  [/sleeve/i, [1.3, 0.4, 0.2]],
  [/bust/i, [1.3, 0.45, 0]],
];
const springCenter = new T.Object3D(); // система отсчёта пружин: движется так, чтобы тело в ней шло не быстрее SPRING_MAX_SPEED
scene.add(springCenter);
const springFrom = new T.Vector3();
const springTo = new T.Vector3();
const springFelt = new T.Vector3(); // скорость тела, которую «чувствуют» волосы
const springWant = new T.Vector3();
let springAcc = 0;

function tuneSprings() {
  const sm = vrm.springBoneManager;
  if (!sm) return;
  const seen = new Set();
  for (const j of sm.joints) {
    j.center = springCenter;
    const s = j.settings;
    if (seen.has(s)) continue; // настройки бывают общими у нескольких костей
    seen.add(s);
    const kind = SPRING_KINDS.find(([re]) => re.test(j.bone.name))?.[1] || [1.2, 0.45, 0.1];
    s.stiffness = Math.min(4, s.stiffness * kind[0]);
    s.dragForce = Math.max(s.dragForce, kind[1]);
    s.gravityPower = Math.max(s.gravityPower, kind[2]);
    s.gravityDir.set(0, -1, 0);
  }
}

function stepSprings(dt) {
  const sm = vrm.springBoneManager;
  if (!sm) return;
  springAcc = Math.min(springAcc + dt, SPRING_STEP * 4);
  const n = Math.floor(springAcc / SPRING_STEP);
  if (!n) return;
  springAcc -= n * SPRING_STEP;
  springTo.copy(vrm.scene.position);
  const prev = tmpV.copy(springFrom);
  for (let i = 1; i <= n; i++) {
    // Положение тела между прошлым и этим кадром — чтобы рывок не приходился на один шаг.
    vrm.scene.position.lerpVectors(springFrom, springTo, i / n);
    springWant.subVectors(vrm.scene.position, prev).divideScalar(SPRING_STEP).clampLength(0, SPRING_MAX_SPEED);
    springFelt.lerp(springWant, 1 - Math.exp(-SPRING_EASE * SPRING_STEP));
    // Остальную часть движения уносит система отсчёта: для волос её как будто нет.
    springCenter.position.add(tmpV2.subVectors(vrm.scene.position, prev)).addScaledVector(springFelt, -SPRING_STEP);
    prev.copy(vrm.scene.position);
    vrm.scene.updateMatrixWorld(true);
    springCenter.updateMatrixWorld();
    sm.update(SPRING_STEP);
  }
  springFrom.copy(springTo);
}

// ---------- румянец и частицы (сердечки, «Z») ----------

function spriteTexture(draw, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

const heartTex = spriteTexture((g, s) => {
  g.fillStyle = '#ff6f9c';
  g.strokeStyle = '#ffffff';
  g.lineWidth = s * 0.06;
  g.beginPath();
  g.moveTo(s / 2, s * 0.86);
  g.bezierCurveTo(s * 0.08, s * 0.56, s * 0.12, s * 0.12, s / 2, s * 0.32);
  g.bezierCurveTo(s * 0.88, s * 0.12, s * 0.92, s * 0.56, s / 2, s * 0.86);
  g.closePath();
  g.stroke();
  g.fill();
});
const zzzTex = spriteTexture((g, s) => {
  g.font = `bold ${s * 0.8}px "Segoe UI", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = s * 0.08;
  g.strokeStyle = '#ffffff';
  g.strokeText('Z', s / 2, s / 2);
  g.fillStyle = '#7b6fd6';
  g.fillText('Z', s / 2, s / 2);
});
const blushTex = spriteTexture((g, s) => {
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, 'rgba(255, 110, 140, 0.85)');
  grad.addColorStop(0.55, 'rgba(255, 120, 150, 0.45)');
  grad.addColorStop(1, 'rgba(255, 130, 160, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
});

const particles = [];
function spawn(tex, size, from, drift) {
  const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.setScalar(size);
  sp.renderOrder = 10;
  sp.position.copy(from);
  scene.add(sp);
  particles.push({ sp, life: 0, max: 2.2, vx: drift.x, vy: drift.y, size, sway: rand(0, 6) });
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life += dt;
    const k = p.life / p.max;
    p.sp.position.x += (p.vx + Math.sin(p.life * 3 + p.sway) * 0.03) * dt;
    p.sp.position.y += p.vy * dt;
    p.sp.material.opacity = k < 0.15 ? k / 0.15 : 1 - smooth(clamp((k - 0.5) / 0.5, 0, 1));
    p.sp.scale.setScalar(p.size * (0.6 + 0.4 * Math.min(1, k * 4)));
    if (k >= 1) {
      scene.remove(p.sp);
      p.sp.material.dispose();
      particles.splice(i, 1);
    }
  }
}

// Румянец — два розовых пятна на щеках. Точки щёк находим лучом по лицу модели.
const blushMeshes = [];
function addBlush() {
  let face = null;
  vrm.scene.traverse((o) => {
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (o.isMesh && mats.some((m) => /Face_00_SKIN/.test(m?.name || ''))) face = o;
  });
  const head = vrm.humanoid.getRawBoneNode('head');
  if (!face || !head) return;
  face.skeleton?.update();
  const headPos = head.getWorldPosition(new T.Vector3());
  const ray = new T.Raycaster();
  for (const side of [-1, 1]) {
    const origin = new T.Vector3(headPos.x + side * 0.034, headPos.y + 0.045, headPos.z + 1);
    ray.set(origin, new T.Vector3(0, 0, -1));
    const hit = ray.intersectObject(face, false)[0];
    if (!hit) continue;
    const mesh = new T.Mesh(
      new T.PlaneGeometry(0.036, 0.02),
      new T.MeshBasicMaterial({ map: blushTex, transparent: true, depthWrite: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4 })
    );
    const p = hit.point.clone();
    p.z += 0.003;
    mesh.position.copy(head.worldToLocal(p));
    // Щёки смотрят чуть в стороны; поворот задаём в мире, а не в осях кости.
    const turn = new T.Quaternion().setFromEuler(new T.Euler(0, side * 0.35, 0));
    mesh.quaternion.copy(head.getWorldQuaternion(new T.Quaternion()).invert().multiply(turn));
    mesh.renderOrder = 5;
    head.add(mesh);
    blushMeshes.push(mesh);
  }
}

// ---------- что сейчас происходит у компаньона ----------

const chat = { thinking: false, speaking: false, listening: false };
let say = null; // огибающая громкости текущей фразы для движения губ
const cursor = { x: -1e4, y: -1e4, movedAt: 0 };
let userIdle = 0; // сколько секунд человек не трогал мышь и клавиатуру
let lastNear = 0;

// Действие персонажа: idle, walk, jump (на окно), lookAround, stretch, yawn, sit, sleep.
const act = { name: 'idle', t: 0, dur: 4, data: {} };
let softUntil = 0; // сразу после смены действия поза догоняет новую мягче
function start(name, dur, data = {}) {
  if (name !== act.name) softUntil = performance.now() + 500;
  act.name = name;
  act.t = 0;
  act.dur = dur;
  act.data = data;
}

// Чат знает, что с её телом: что она делает сейчас и что с ней только что было.
const tell = (kind, extra = {}) => api.body?.({ event: { kind, ...extra } });
let bodySent = '';
let bodyAt = 0;
function reportBody(now, dragging, onGround) {
  if (now - bodyAt < 400) return;
  bodyAt = now;
  const state = { act: act.name, perch: Boolean(perch), petting: pet.active, dragging, air: !onGround && !dragging, height: H };
  const key = JSON.stringify(state);
  if (key === bodySent) return;
  bodySent = key;
  api.body?.({ state });
}

const busy = () => chat.thinking || chat.speaking || chat.listening;
const canWalk = () => cfg.walk !== false && cfg.mode !== 'quiet' && !busy();
const seated = () => act.name === 'sit' || act.name === 'sleep';
const SIT_AFTER = 90; // секунд без человека — садится
const SLEEP_AFTER = 240; // — засыпает

function chooseNext() {
  if (busy()) return start('idle', rand(2, 4));
  if (userIdle > SIT_AFTER) return start('sit', Infinity);
  const r = Math.random();
  if (perch && canWalk() && r < 0.07) return hopDown();
  if (!perch && canWalk() && usable(plat) && r < 0.1) return jumpTo(plat);
  if (canWalk() && r < 0.4) {
    // На окне гуляет только по его верхнему краю.
    const minX = perch ? perch.x - W * 0.2 : area.x - W * 0.2;
    const maxX = perch ? perch.x + perch.w - W * 0.8 : area.x + area.width - W * 0.8;
    if (maxX - minX < 60) return start('lookAround', rand(3.5, 5.5), { side: Math.random() < 0.5 ? -1 : 1 });
    let x = rand(minX, maxX);
    if (Math.abs(x - pos.x) < 160) x = clamp(pos.x + (Math.random() < 0.5 ? -1 : 1) * rand(200, 500), minX, maxX);
    return start('walk', 60, { x });
  }
  if (r < 0.6) return start('lookAround', rand(3.5, 5.5), { side: Math.random() < 0.5 ? -1 : 1 });
  if (cfg.mode !== 'quiet') {
    if (r < 0.72) return hobby(); // занята делом: предметы в руках
    if (r < 0.76) return start('stretch', 3.4);
    if (r < 0.79) return start('yawn', 2.6);
    if (r < 0.82) return gesture('wave');
    if (r < 0.86) return gesture('folded', rand(4, 8)); // скрестила руки, ждёт
    if (r < 0.88 && cfg.mode === 'chatty') return gesture('dance'); // пританцовывает от скуки
  }
  start('idle', rand(5, 11));
}

// ---------- окна Windows: залезает на активное окно и едет вместе с ним ----------

const G = 2600; // ускорение падения, пикселей в секунду за секунду
let winLook = { x: 0, y: 0, until: 0 }; // оглянуться на только что открытое окно
// На окно можно залезть, если оно обычное (не свёрнуто, не на весь экран), шире неё
// и голова не уйдёт за верх экрана.
const usable = (p) =>
  Boolean(p && p.area && !p.min && !p.max && !p.full && p.w > W * 0.9 && p.y - H * 0.85 >= p.area.y && p.y < p.area.y + p.area.height - 60);

function hopDown() {
  perch = null;
  tell('hopdown');
  vel.y = -420;
  vel.x = (pos.x + W / 2 < (plat?.x ?? 0) + (plat?.w ?? 0) / 2 ? -1 : 1) * 260;
  start('idle', rand(3, 5));
}

// Прыжок на верхний край окна: присела, оттолкнулась, летит по дуге. Далеко — сначала подходит.
function jumpTo(p) {
  if (!usable(p) || press || seated()) return;
  const lo = p.x - W * 0.2;
  const hi = p.x + p.w - W * 0.8;
  const tx = hi - lo > 80 ? clamp(pos.x, lo + 40, hi - 40) : (lo + hi) / 2;
  if (!perch && Math.abs(tx - pos.x) > 650) {
    const x = clamp(tx + Math.sign(pos.x - tx) * 350, area.x - W * 0.2, area.x + area.width - W * 0.8);
    return start('walk', 60, { x, thenJump: p.id });
  }
  start('jump', 4, { id: p.id, tx });
}

function launch() {
  const top = plat.y - H + footPad();
  const apex = Math.max(Math.min(pos.y, top) - 60, area.y - H * 0.2);
  const up = Math.sqrt(2 * G * Math.max(20, pos.y - apex));
  const T = up / G + Math.sqrt((2 * Math.max(0, top - apex)) / G);
  vel.y = -up;
  vel.x = clamp((act.data.tx - pos.x) / T, -2000, 2000);
  perch = null;
  act.data.launched = true;
}

function onWindow(info) {
  const prev = plat;
  plat = info;
  const same = perch && info && info.id === perch.id;
  if (perch && !same) {
    // Сидела на окне, а активным стало другое (или окно закрыли, свернули): перепрыгивает или спрыгивает.
    if (usable(info) && canWalk() && !press && !seated()) jumpTo(info);
    else hopDown();
  } else if (same) {
    if (!usable(info)) return hopDown();
    // Окно двигают — едет вместе с ним.
    pos.x += info.x - perch.x;
    perch = { id: info.id, x: info.x, y: info.y, w: info.w, h: info.h };
    pos.y = ground();
    const cx = pos.x + W / 2;
    if (cx < info.x + 10 || cx > info.x + info.w - 10) hopDown();
    else sendPos();
  }
  if (info && prev?.id !== info.id && !same) {
    // Открыли или выбрали другое окно — оглядывается на него, иногда запрыгивает.
    winLook = { x: info.x + info.w / 2, y: info.y + 40, until: performance.now() + 2500 };
    const standing = !perch && vel.y === 0 && pos.y >= ground() - 1;
    if (standing && act.name !== 'jump' && canWalk() && !press && !seated() && Math.random() < 0.35) jumpTo(info);
  }
}

api.onWindow?.(async (info) => {
  if (info) {
    try {
      info.area = await api.area(info.x + info.w / 2, info.y + 20);
    } catch {
      info.area = area;
    }
  }
  if (vrm) onWindow(info);
  else plat = info;
});

// ---------- плавные веса поз и выражений ----------

const w = {}; // текущий вес каждого слоя позы
const wt = (name, target, rate, dt) => (w[name] = ease(w[name] || 0, target, rate, dt));
const expr = {}; // текущие значения выражений лица
const setExpr = (name, target, rate, dt) => (expr[name] = ease(expr[name] || 0, target, rate, dt));

let facing = 0; // поворот всего тела: 0 — к зрителю, ± — в сторону ходьбы
const TURN = 1.25; // на сколько поворачивается при ходьбе (почти в профиль, но лицо видно)
let walkSpeed = 0; // текущая скорость ходьбы, м/с: разгоняется и тормозит плавно
let CLIP_SPEED = 1; // скорость шага в записи, м/с (из motions.json)
let WALK_SPEED = 0.8; // гуляет чуть медленнее, чем в записи: запись просто играет медленнее
let idleT = 0; // время в клипе стойки
let talkT = 0; // время в клипе «говорит и жестикулирует»
let walkT = 0; // время в клипе ходьбы: идёт ровно с той скоростью, с какой движется окно
// Жест из записи: машет, кланяется, радуется, удивляется. Играет поверх стойки и плавно уходит.
let gest = { name: '', t: 0, dur: 0 };
// dur — для петли (скрещённые руки): сколько секунд держать.
function gesture(name, dur) {
  if (!motions?.[name] || press?.dragging || seated() || pos.y < ground() - 1 || chore) return;
  gest = { name, t: 0, dur: dur || clipLength(name) };
  softUntil = performance.now() + 500;
  if (act.name !== 'idle') start('idle', gest.dur + rand(1, 3));
  else act.dur = Math.max(act.dur, act.t + gest.dur);
  if (!CALM_GESTURES.has(name)) happyUntil = performance.now() + gest.dur * 1000;
}
const CALM_GESTURES = new Set(['wow', 'folded', 'no', 'punch', 'bonk', 'call', 'press', 'drink']);
// Моргание: быстро закрыть, чуть задержать, медленнее открыть. strength < 1 — неполное моргание.
const blink = { next: rand(1, 4), t: -1, strength: 1, at: 0 };
// Пауза до следующего моргания: чаще коротко, иногда долго (как у людей), во время речи чаще.
const blinkGap = () => {
  const mean = chat.speaking ? 2.6 : chat.listening ? 4.5 : 3.6;
  return Math.min(9, 0.6 + mean * -Math.log(1 - Math.random() * 0.97) * 0.85);
};
let glance = { x: 0, y: 0, next: 0 };
let mouth = 0;
let mouthHold = 0; // рот недавно открывался (речь, зевок): держится дольше, чем сам mouth
const look = { x: 0, y: 0 }; // куда повёрнута голова
const eye = { x: 0, y: 0, tx: 0, ty: 0 }; // куда смотрят глаза: они успевают раньше головы
let microAt = 0;
let micro = { x: 0, y: 0 }; // мелкие движения глаз, когда взгляд стоит на месте
const lip = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
const LIP_SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'];
const LIP_GAIN = { aa: 1, ih: 0.75, ou: 0.85, ee: 0.8, oh: 0.9 }; // у каждой формы рот открывается по-своему
const smoothQ = {}; // поза прошлого кадра: каждую кость доводим до новой позы плавно
// Локоть и колено — шарниры: гнутся только в одну сторону и не до бесконечности. Любая смесь записей
// и поз проходит через эту страховку: переразгиб назад (сверх ~5°) убираем, слишком сильный сгиб
// ограничиваем. Оси VRM 1.0 (лицом к +Z, левая рука вдоль +X): предплечье гнётся вперёд, голень назад.
const HINGES = {
  leftLowerArm: { axis: new T.Vector3(1, 0, 0), bend: new T.Vector3(0, 0, 1) },
  rightLowerArm: { axis: new T.Vector3(-1, 0, 0), bend: new T.Vector3(0, 0, 1) },
  leftLowerLeg: { axis: new T.Vector3(0, -1, 0), bend: new T.Vector3(0, 0, -1) },
  rightLowerLeg: { axis: new T.Vector3(0, -1, 0), bend: new T.Vector3(0, 0, -1) },
};
const HINGE_BACK = 0.08; // допуск переразгиба, рад
const HINGE_MAX = 2.6; // наибольший сгиб, рад (~150°)
const hingeDir = new T.Vector3();
const hingeTo = new T.Vector3();
const hingeQ = new T.Quaternion();
function limitHinge(q, h) {
  hingeDir.copy(h.axis).applyQuaternion(q); // куда смотрит предплечье/голень в осях родителя
  const fwd = hingeDir.dot(h.bend);
  hingeTo.copy(hingeDir);
  if (fwd < -Math.sin(HINGE_BACK)) hingeTo.addScaledVector(h.bend, -Math.sin(HINGE_BACK) - fwd);
  const a = hingeTo.normalize().dot(h.axis);
  if (a < Math.cos(HINGE_MAX)) hingeTo.addScaledVector(h.axis, -a).normalize().multiplyScalar(Math.sin(HINGE_MAX)).addScaledVector(h.axis, Math.cos(HINGE_MAX));
  if (!Number.isFinite(hingeTo.x) || hingeTo.distanceToSquared(hingeDir) < 1e-10) return;
  q.premultiply(hingeQ.setFromUnitVectors(hingeDir, hingeTo));
}let landT = 9; // секунд с приземления
let happyUntil = 0;
let surprisedUntil = 0;
let emotion = { name: '', until: 0 }; // эмоция по смыслу фразы, которую сейчас говорит
let nextZ = 0;
let nextHeart = 0;
// Клик где-то на экране: оглядывается туда (не чаще раза в 2,5 с).
let clickLook = { x: 0, y: 0, until: 0, at: -1e9 };
// Испуг: мышь лежала и вдруг резко рванула. Вздрагивает и подскакивает, не чаще раза в 40 с.
const STARTLE_PATH = 700; // точек, пройденных курсором...
const STARTLE_TIME = 220; // ...за столько мс от начала рывка
const STARTLE_STILL = 900; // а до рывка мышь лежала хотя бы столько мс
const STARTLE_GAP = 40000;
const jerk = { start: 0, path: 0, stillBefore: 0, last: 0 };
let startledAt = -1e9;

// ---------- мышь: наведение, клик, перетаскивание, поглаживание ----------

let hover = false;
let mouseIn = false;
const mouse = { x: 0, y: 0 };
let press = null; // { sx, sy, offX, offY, at, dragging }
const dragTrail = [];
const headSpot = { x: 0, y: 0, r: 0 }; // голова в координатах окна
// charge — сколько секунд подряд её гладят. Сначала жмурится и тянется к руке, через ~1,5 с — сердечки.
const pet = { charge: 0, warm: 0, lastX: 0, movedAt: 0, active: false, total: 0, endedAt: -1e9 };
const PET_WARM = 0.3; // секунд поглаживания до первой реакции
const PET_FULL = 1.5; // секунд до сердечек

canvas.addEventListener('mousemove', (e) => {
  mouseIn = true;
  const dx = e.clientX - mouse.x;
  const dy = e.clientY - mouse.y;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (press) return;
  // Водят мышкой по голове без нажатия — гладят.
  if (!e.buttons && Math.hypot(dx, dy) >= 2 && Math.hypot(mouse.x - headSpot.x, mouse.y - headSpot.y) < headSpot.r) {
    pet.lastX = dx;
    pet.movedAt = performance.now();
  }
});
canvas.addEventListener('mouseleave', () => {
  mouseIn = false;
  if (!press && hover) setHover(false);
});
// Перетаскивание — через захват указателя: события идут сюда, даже если мышь ушла за окно,
// и отпускание кнопки не теряется (иначе она «прилипала» к курсору).
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !hover) return;
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    // без захвата тоже работает, просто хуже за пределами окна
  }
  const now = performance.now();
  press = { sx: e.screenX, sy: e.screenY, offX: e.screenX - pos.x, offY: e.screenY - pos.y, at: now, moved: now, dragging: false };
  dragTrail.length = 0;
});
canvas.addEventListener('pointermove', (e) => {
  if (!press) return;
  if (!(e.buttons & 1)) return endPress(); // кнопку уже отпустили, а pointerup не пришёл
  press.moved = performance.now();
  dragMove(e.screenX, e.screenY);
});
canvas.addEventListener('pointerup', (e) => e.button === 0 && endPress());
canvas.addEventListener('pointercancel', () => endPress(false));
canvas.addEventListener('lostpointercapture', () => endPress(false));

function endPress(asClick = true) {
  if (!press) return;
  const p = press;
  press = null;
  document.body.classList.remove('dragging');
  if (p.dragging) release();
  else if (asClick) click();
  if (!mouseIn) setHover(false);
}
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (hover) api.menu();
});
// Колесо мыши над ней — больше или меньше.
canvas.addEventListener(
  'wheel',
  (e) => {
    if (!hover || press) return;
    e.preventDefault();
    const h = clamp(Math.round(H * Math.exp(-e.deltaY * 0.0012)), 200, 720);
    if (h === H) return;
    api.resize(h);
    // Колесо крутят рывками — в чат одно событие на всю серию.
    const now = performance.now();
    if (now - resizedAt > 2000) tell('resized', { bigger: h > H });
    resizedAt = now;
  },
  { passive: false }
);

let resizedAt = 0;

function setHover(v) {
  hover = v;
  api.ignoreMouse(!v);
  document.body.classList.toggle('grab', v);
}

function dragMove(sx, sy) {
  if (!press) return;
  if (!press.dragging) {
    if (Math.hypot(sx - press.sx, sy - press.sy) < 6) return;
    press.dragging = true;
    perch = null;
    tell('picked');
    document.body.classList.add('dragging');
    surprisedUntil = performance.now() + 700;
    if (act.name !== 'idle') start('idle', 3);
  }
  pos.x = sx - press.offX;
  pos.y = Math.min(sy - press.offY, ground());
  dragTrail.push({ x: pos.x, y: pos.y, t: performance.now() });
  while (dragTrail.length > 6) dragTrail.shift();
  sendPos();
}

async function release() {
  // Скорость броска по последним движениям мыши.
  const a = dragTrail[0];
  const b = dragTrail[dragTrail.length - 1];
  const dt = a && b ? (b.t - a.t) / 1000 : 0;
  vel.x = dt > 0.01 ? clamp((b.x - a.x) / dt, -2500, 2500) : 0;
  vel.y = dt > 0.01 ? clamp((b.y - a.y) / dt, -2500, 2500) : 0;
  tell(Math.hypot(vel.x, vel.y) > 700 ? 'thrown' : 'dropped');
  try {
    area = await api.area(pos.x + W / 2, pos.y + H);
  } catch {
    // оставляем прежнюю рабочую область
  }
  start('idle', rand(3, 6));
}

let clicks = [];
function click() {
  const now = performance.now();
  tell('clicked');
  // Третий клик подряд — «ай!», держится за голову.
  clicks = clicks.filter((c) => now - c < 1500).concat(now);
  if (clicks.length >= 3 && !seated()) {
    clicks = [];
    surprisedUntil = now + 900;
    gesture('bonk');
    return;
  }
  if (act.name === 'sleep') tell('woke');
  happyUntil = now + 1800;
  if (seated()) start('stretch', 3.4); // разбудили — встаёт и потягивается
  else {
    gesture('wave');
    if (pos.y >= ground() - 1) vel.y = -260; // подпрыгивает от радости
  }
  api.openChat();
}

// ---------- данные от чата и главного процесса ----------

// ИИ в ответе может попросить тело что-то сделать: ((помахать)), ((сесть)), ((подойти)).
api.onAct?.((name) => {
  if (press?.dragging) return;
  const onGround = pos.y >= ground() - 1;
  if (name === 'sit') {
    if (onGround && act.name !== 'sleep') start('sit', 20, { asked: true });
  } else if (name === 'stand') {
    if (seated()) start('stretch', 3.4);
  } else if (name === 'come') {
    if (seated() || !onGround || cfg.walk === false || cfg.mode === 'quiet') return;
    const lo = perch ? perch.x - W * 0.2 : area.x - W * 0.2;
    const hi = perch ? perch.x + perch.w - W * 0.8 : area.x + area.width - W * 0.8;
    const x = clamp(cursor.x - W / 2, lo, hi);
    if (Math.abs(x - pos.x) > 20) start('walk', 20, { x, asked: true });
  } else if (name === 'hop') {
    if (onGround && !seated()) vel.y = -500;
  } else if (motions?.[name] && !['idle', 'walk', 'talk'].includes(name)) {
    if (name === 'wow') surprisedUntil = performance.now() + 900;
    gesture(name, name === 'folded' ? 5 : 0);
  }
});

// Её собственное желание из внутренней жизни (src/core/life.js). Только тело, ничего на компьютере.
api.onWant?.((kind) => {
  if (press?.dragging || chore || busy() || pos.y < ground() - 1) return;
  if (seated() && kind !== 'sulk') return; // сидит или спит — не дёргаем
  if (kind === 'perch') {
    if (!perch && canWalk() && usable(plat)) jumpTo(plat);
    else start('lookAround', rand(3.5, 5.5), { side: Math.random() < 0.5 ? -1 : 1 });
  } else if (kind === 'sit') start('sit', rand(30, 60), { asked: true });
  else if (kind === 'sulk') gesture('folded', rand(6, 10));
  else if (kind === 'yawn') start('yawn', 2.6);
  else if (kind === 'stretch') start('stretch', 3.4);
  else if (kind === 'hobby' && cfg.mode !== 'quiet') hobby();
  else if (kind === 'dance' && cfg.mode !== 'quiet') gesture('dance');
});

// Строгий режим: человек отвлёкся. warn — идёт к окну, смотрит на него и качает головой;
// act — «колдует» (закрывает вкладку или сворачивает); cancel — отстала (вернулся к делу — радуется).
let attention = { x: 0, y: 0, until: 0 };
api.onAttention?.((a) => {
  if (!a || press?.dragging) return;
  const now = performance.now();
  const onGround = pos.y >= ground() - 1;
  if (a.phase === 'cancel') {
    attention.until = 0;
    if (a.happy) {
      happyUntil = now + 2000;
      gesture('nod');
    }
    return;
  }
  attention = { x: a.x, y: a.y, until: now + (a.sec || 4) * 1000 };
  if (a.phase === 'act') {
    gesture('magic');
    return;
  }
  // warn
  if (act.name === 'sleep') tell('woke');
  if (seated()) start('idle', 2);
  surprisedUntil = now + 800;
  const lo = perch ? perch.x - W * 0.2 : area.x - W * 0.2;
  const hi = perch ? perch.x + perch.w - W * 0.8 : area.x + area.width - W * 0.8;
  const x = clamp(a.x - W / 2, lo, hi);
  // Гулять запретили — не идёт, просто качает головой на месте.
  if (onGround && cfg.walk !== false && Math.abs(x - pos.x) > 40) start('walk', 20, { x, asked: true, thenGesture: 'no' });
  else gesture('no');
});

function startle(now) {
  startledAt = now;
  jerk.path = -1e9; // этот рывок уже отработан
  surprisedUntil = now + 1200;
  clickLook = { x: cursor.x, y: cursor.y, until: now + 1300, at: now }; // «что это было?» — смотрит туда
  blink.t = 0;
  blink.strength = 1;
  userIdle = 0; // иначе тут же снова сядет: время простоя приходит раз в секунду
  tell('startled');
  const onGround = pos.y >= ground() - 1;
  if (seated()) {
    if (act.name === 'sleep') tell('woke');
    start('idle', rand(3, 5)); // вскочила
    if (onGround) vel.y = -200;
  } else if (onGround && !gest.name && cfg.mode !== 'quiet') {
    vel.y = -190; // подскочила на месте
  }
}

// Резкий рывок мыши после покоя.
function watchJerk(c, now) {
  const d = cursor.x > -1e3 ? Math.hypot(c.x - cursor.x, c.y - cursor.y) : 0;
  if (d <= 2) return;
  if (now - jerk.last > 250) {
    jerk.start = now;
    jerk.path = 0;
    jerk.stillBefore = now - jerk.last;
  }
  jerk.last = now;
  jerk.path += d;
  const ok = !press && !hover && !pet.active && vrm && now - startledAt > STARTLE_GAP && now > 5000; // не в первые секунды после запуска
  if (ok && jerk.stillBefore >= STARTLE_STILL && now - jerk.start <= STARTLE_TIME && jerk.path >= STARTLE_PATH) startle(now);
}

api.onClick?.((p) => {
  const now = performance.now();
  if (now - clickLook.at < 2500 || act.name === 'sleep' || press?.dragging || pet.active) return;
  clickLook = { x: p.x, y: p.y, until: now + 1500, at: now };
});

api.onConfig((c) => applyConfig(c));
api.onCursor((c) => {
  const nowC = performance.now();
  watchJerk(c, nowC);
  if (Math.abs(c.x - cursor.x) + Math.abs(c.y - cursor.y) > 2) cursor.movedAt = nowC;
  cursor.x = c.x;
  cursor.y = c.y;
  // Время простоя приходит раз в секунду: сразу после испуга оно ещё старое, не даём снова уснуть.
  if (typeof c.idle === 'number') userIdle = nowC - startledAt < 1500 ? 0 : c.idle;
  // Страховка: курсор давно вне окна, а событий перетаскивания нет — значит, кнопку отпустили,
  // а мы этого не узнали. Отпускаем её, чтобы она не прилипла к курсору.
  if (press) {
    const outside = c.x < pos.x || c.x > pos.x + W || c.y < pos.y || c.y > pos.y + H;
    if (outside && performance.now() - press.moved > 400) endPress(false);
  }
});
api.onState((s) => {
  const wasBusy = busy();
  const wasListening = chat.listening;
  Object.assign(chat, s);
  if (busy() && !wasBusy && act.name !== 'idle' && !act.data.asked) start('idle', 3);
  if (s.listening && !wasListening && !gest.name) gesture('call'); // ладонь к уху: «слушаю»
  if (!chat.speaking) say = null;
});
api.onSay((s) => {
  say = s ? { ...s, start: performance.now() } : null;
  const e = s?.emotion;
  if (!e) return;
  const now = performance.now();
  if (e === 'wave' || e === 'bow') {
    gesture(e);
    happyUntil = now + 1800;
  } else {
    emotion = { name: e, until: now + 3500 };
    if (e === 'happy') gesture('joy');
    if (e === 'surprised') gesture('wow');
    if (e === 'angry') gesture('folded', 3.5);
    if (e === 'happy' && pos.y >= ground() - 1 && !press) vel.y = -200; // подпрыгивает от радости
  }
});

// ---------- поза на каждый кадр ----------

// Процедурная поза строится от стойки «руки вниз». Для каждой кости запоминаем, насколько сильно
// её задали (ov): с этим весом поза заменяет записанное движение. Добавки (nudge) — поверх.
const pose = {};
const ov = {};
const tmpQ = new T.Quaternion();
const tmpQ2 = new T.Quaternion();
const tmpQ3 = new T.Quaternion();
const ZERO = [0, 0, 0];
const tmpE = new T.Euler();
const tmpV = new T.Vector3();
const tmpV2 = new T.Vector3();
const extra = {};
function rest() {
  for (const n of Object.keys(bones)) {
    pose[n] = [0, 0, 0];
    extra[n] = null;
    ov[n] = 0;
  }
  pose.leftUpperArm = [0.06, 0, -1.3];
  pose.rightUpperArm = [0.06, 0, 1.3];
  pose.leftLowerArm = [0, -0.25, 0];
  pose.rightLowerArm = [0, 0.25, 0];
  pose.leftHand = [0, 0, -0.08];
  pose.rightHand = [0, 0, 0.08];
  pose.leftUpperLeg = [0, 0, 0.03];
  pose.rightUpperLeg = [0, 0, -0.03];
  // Пальцы слегка согнуты и чуть «дышат», иначе кисть выглядит деревянной.
  const live = Math.sin(performance.now() / 1300) * 0.06;
  for (const side of ['left', 'right']) setHand(side, 'relaxed', 1, side === 'left' ? live : -live, false);
}
// Формы кисти в осях правой руки VRM 1.0 (у левой y и z с обратным знаком):
// сгиб трёх фаланг, прибавка сгиба к мизинцу, развод пальцев веером и три сустава большого пальца.
const HANDS = {
  relaxed: { curl: [0.3, 0.45, 0.3], step: 0.07, spread: 0.04, thumb: [[0.3, -0.3, 0.1], [0, 0, 0.25], [0, 0, 0.3]] },
  open: { curl: [0.05, 0.06, 0.04], step: 0.02, spread: 0.12, thumb: [[0.1, -0.15, 0], [0, 0, 0.05], [0, 0, 0.05]] },
  soft: { curl: [0.55, 0.75, 0.5], step: 0.06, spread: 0.02, thumb: [[0.45, -0.45, 0.25], [0, 0, 0.45], [0, 0, 0.4]] },
  fist: { curl: [1.35, 1.6, 1.0], step: 0.03, spread: 0, thumb: [[0.6, -0.6, 0.4], [0, 0, 0.7], [0, 0, 0.6]] },
};
const THUMB = ['Metacarpal', 'Proximal', 'Distal'];
// Плавно ведёт пальцы одной руки к форме с весом k; extra — добавка к сгибу.
// mark = false — это исходная поза, а не замена записи (для записей с пальцами).
function setHand(side, shape, k = 1, extra = 0, mark = true) {
  const h = HANDS[shape];
  if (!h || k <= 0) return;
  const m = side === 'left' ? -1 : 1;
  const to = (name, x, y, z) => {
    const p = pose[name];
    if (!p) return;
    p[0] += (x - p[0]) * k;
    p[1] += (y - p[1]) * k;
    p[2] += (z - p[2]) * k;
    if (mark) ov[name] = Math.max(ov[name], k);
  };
  FINGERS.forEach((f, i) => {
    const c = h.curl[0] + i * h.step + extra;
    to(`${side}${f}Proximal`, 0, m * (1.5 - i) * h.spread, m * c);
    to(`${side}${f}Intermediate`, 0, 0, m * (h.curl[1] + i * h.step + extra));
    to(`${side}${f}Distal`, 0, 0, m * h.curl[2]);
  });
  THUMB.forEach((j, i) => {
    const t = h.thumb[i];
    to(`${side}Thumb${j}`, t[0], m * t[1], m * t[2]);
  });
}
const bothHands = (shape, k) => {
  setHand('left', shape, k);
  setHand('right', shape, k);
};
// Какие руки у жестов из записей без пальцев (у записей с пальцами свои).
const GESTURE_HANDS = { wave: ['relaxed', 'open'], joy: ['open', 'open'], wow: ['open', 'open'], bow: ['soft', 'soft'] };
function add(name, x, y, z, k = 1) {
  const p = pose[name];
  if (!p || !k) return;
  p[0] += x * k;
  p[1] += y * k;
  p[2] += z * k;
  ov[name] = Math.max(ov[name], Math.abs(k));
}
function nudge(name, x, y, z) {
  const e = (extra[name] ||= [0, 0, 0]);
  e[0] += x;
  e[1] += y;
  e[2] += z;
}
// Одно и то же движение для левой и правой стороны: y и z у правой зеркальны.
function both(name, x, y, z, k = 1) {
  add('left' + name, x, -y, -z, k);
  add('right' + name, x, y, z, k);
}

function update(dt, now) {
  const t = now / 1000;
  act.t += dt;
  const dragging = Boolean(press?.dragging);
  const onGround = pos.y >= ground() - 0.5;

  // --- сон и отдых, пока человека нет ---
  if (!busy() && !dragging && onGround) {
    if (userIdle > SIT_AFTER && !seated() && act.name !== 'yawn' && act.name !== 'walk' && act.name !== 'fly') start('sit', Infinity);
    if (act.name === 'sit' && userIdle > SLEEP_AFTER) {
      start('sleep', Infinity);
      tell('slept');
    }
  }
  // Села по просьбе из чата — не вскакивает от первого же движения мыши.
  const askedSit = act.name === 'sit' && act.data.asked && act.t < act.dur && !dragging;
  if (seated() && !askedSit && (userIdle < 2 || busy() || dragging)) {
    if (act.name === 'sleep') tell('woke');
    // Вернулись — просыпается: потягивается и зевает.
    happyUntil = now + 1500;
    start(act.name === 'sleep' && !busy() ? 'stretch' : 'idle', 3.4);
  }

  // --- перемещение окна: ходьба, падение, бросок ---
  let wantSpeed = 0;
  if (!dragging && act.name === 'fly') {
    flyStep(dt, now);
    sendPos();
  } else if (!dragging) {
    if (act.name === 'jump' && !act.data.launched) {
      // Присела перед прыжком; окно за это время могли закрыть.
      if (!usable(plat) || plat.id !== act.data.id) start('idle', rand(2, 4));
      else if (act.t > 0.3) launch();
    }
    if (!onGround || vel.y < 0) {
      const prevY = pos.y;
      vel.y += G * dt;
      pos.x += vel.x * dt;
      pos.y += vel.y * dt;
      if (act.name !== 'jump') vel.x *= Math.exp(-0.6 * dt); // в прыжке летит точно в цель
      // Подброшенная вверх отскакивает от верхнего края экрана, а не улетает за него:
      // окно за экраном Windows считает невидимым и перестаёт его рисовать, и она бы там застряла.
      if (pos.y < area.y - H * 0.2) {
        pos.y = area.y - H * 0.2;
        vel.y = Math.abs(vel.y) * 0.35;
      }
      // Падает сверху на верхний край активного окна — встаёт на него (и после прыжка, и если бросили).
      if (!perch && usable(plat) && vel.y > 0) {
        const top = plat.y - H + footPad();
        const cx = pos.x + W / 2;
        if (prevY <= top + 1 && pos.y >= top && cx > plat.x + W * 0.15 && cx < plat.x + plat.w - W * 0.15) {
          perch = { id: plat.id, x: plat.x, y: plat.y, w: plat.w, h: plat.h };
          if (vel.y > 500) landT = 0;
          pos.y = top;
          vel.x = vel.y = 0;
          if (act.name === 'jump') {
            tell('jumped');
            happyUntil = now + 1500;
            start('idle', rand(3, 6));
          }
        }
      }
      if (pos.y >= ground()) {
        if (vel.y > 500) landT = 0;
        if (vel.y > 1400) tell('landed');
        pos.y = ground();
        vel.y = 0;
        if (act.name === 'jump' && act.data.launched) start('idle', rand(3, 6)); // промахнулась
      }
    } else {
      pos.y = ground();
      if (Math.abs(vel.x) > 5) {
        pos.x += vel.x * dt; // скольжение после броска
        vel.x *= Math.exp(-6 * dt);
      } else vel.x = 0;
    }
    if (act.name === 'walk') {
      const left = act.data.x - pos.x;
      const dir = Math.sign(left) || 1;
      const turned = Math.abs(facing - dir * TURN) < 0.25;
      // По экрану она идёт со скоростью шага, умноженной на sin поворота: так ступни не скользят.
      const side = Math.sin(TURN);
      // Тормозит заранее, чтобы остановиться точно на месте.
      const stopDist = ((walkSpeed * walkSpeed) / (2 * 0.9)) * side / mpp;
      // Подойти попросили из чата — идёт, даже пока говорит.
      if ((!canWalk() && !act.data.asked) || (Math.abs(left) < 3 && walkSpeed < 0.1)) {
        const then = act.data.thenJump;
        const thenGesture = act.data.thenGesture;
        start('idle', rand(4, 9));
        if (then && plat?.id === then) jumpTo(plat); // подошла к окну — теперь прыжок
        if (thenGesture) gesture(thenGesture, thenGesture === 'folded' ? 4 : 0); // подошла — качает головой
      }
      else if (turned && onGround) wantSpeed = Math.abs(left) > stopDist + 2 ? WALK_SPEED : Math.abs(left) > 3 ? 0.08 : 0;
      if (act.name === 'walk') pos.x += dir * Math.min((walkSpeed * side * dt) / mpp, Math.abs(left));
    }
    // Сошла с края окна — падает.
    if (perch && (pos.x + W / 2 < perch.x || pos.x + W / 2 > perch.x + perch.w)) perch = null;
    // Не уходим за края экрана дальше, чем на четверть окна.
    const minX = area.x - W * 0.25;
    const maxX = area.x + area.width - W * 0.75;
    if (pos.x < minX || pos.x > maxX) {
      pos.x = clamp(pos.x, minX, maxX);
      vel.x = -vel.x * 0.4;
    }
    sendPos();
  }
  // Разгон и торможение не мгновенные: ~0,9 м/с².
  walkSpeed = wantSpeed > walkSpeed ? Math.min(wantSpeed, walkSpeed + 0.9 * dt) : Math.max(wantSpeed, walkSpeed - 1.4 * dt);
  landT += dt;
  reportBody(now, dragging, onGround);

  if (act.t >= act.dur && act.name !== 'walk') chooseNext();

  // --- поворот тела ---
  const walkDir =
    act.name === 'walk' ? Math.sign(act.data.x - pos.x) || 1 : act.name === 'jump' ? Math.sign(act.data.tx - pos.x) * 0.5 : act.name === 'fly' ? (chore?.dir || 0) * 0.6 : 0;
  const turnBefore = facing;
  facing = ease(facing, walkDir * TURN, 4, dt);
  const turning = Math.abs(facing - turnBefore) / Math.max(dt, 1e-3); // рад/с

  // --- поглаживание ---
  // Просто провели курсором — ничего; водят по голове пару секунд — реагирует.
  const sincePet = now - pet.movedAt;
  const stroking = sincePet < 250 && !dragging;
  pet.charge = stroking ? pet.charge + dt : Math.max(0, pet.charge - dt * (pet.active ? 0 : 1.2));
  pet.warm = ease(pet.warm, pet.active ? 0 : clamp((pet.charge - PET_WARM) / (PET_FULL - PET_WARM), 0, 1), 6, dt);
  if (!pet.active && pet.charge >= PET_FULL && !dragging) {
    pet.active = true;
    pet.total = 0;
    if (seated() && act.name === 'sleep') {
      start('sit', Infinity);
      tell('woke');
    }
  }
  if (pet.active && (sincePet > 700 || dragging)) {
    pet.active = false;
    tell('pet', { sec: pet.total });
    pet.charge = 0;
    pet.endedAt = now;
  }
  if (pet.active) pet.total += dt;
  const petted = now - pet.endedAt < 2500; // смущается ещё пару секунд после
  if (pet.active && act.name === 'walk') start('idle', 4);

  // --- веса слоёв ---
  const actOn = (name) => (act.name === name && !dragging ? 1 : 0);
  const speedK = walkSpeed / WALK_SPEED;
  // Ходьба: вес по скорости; на развороте на месте — мелкие шажки.
  const shuffle = act.name === 'walk' && turning > 0.2 ? 0.45 : 0;
  wt('walk', Math.max(clamp(speedK * 2.5, 0, 1), shuffle), 6, dt);
  idleT += dt;
  walkT += dt * Math.max(walkSpeed / CLIP_SPEED, shuffle);
  wt('drag', dragging ? 1 : 0, 6, dt);
  wt('fall', !dragging && !onGround && act.name !== 'fly' ? 1 : 0, 7, dt);
  wt('stretch', actOn('stretch') * Math.sin(Math.min(1, act.t / act.dur) * Math.PI), 8, dt);
  wt('yawn', actOn('yawn') * (act.t < act.dur * 0.75 ? 1 : 0), 5, dt);
  wt('sit', seated() && !dragging ? 1 : 0, 2.2, dt);
  wt('sleep', act.name === 'sleep' && !pet.active ? 1 : 0, 0.8, dt);
  wt('think', chat.thinking && !chat.speaking && !dragging ? 1 : 0, 4, dt);
  wt('listen', chat.listening && !dragging ? 1 : 0, 4, dt);
  wt('talk', chat.speaking && !dragging ? 1 : 0, 4, dt);
  wt('pet', pet.active ? 1 : pet.warm * 0.45, 4, dt); // пока только начали — чуть тянется к руке
  // Вздрогнула: резко вжимает голову в плечи, потом медленно отпускает.
  const st = (now - startledAt) / 1000;
  w.flinch = !dragging && st < 1.1 ? (st < 0.09 ? st / 0.09 : 1 - smooth((st - 0.09) / 1.01)) : 0;
  const em = now < emotion.until && !dragging ? emotion.name : '';
  wt('sad', em === 'sad' ? 1 : 0, 3, dt);
  const crouch = act.name === 'jump' && !act.data.launched ? Math.sin(clamp(act.t / 0.3, 0, 1) * Math.PI * 0.5) : 0;
  const land = Math.max(landT < 0.45 ? Math.sin((landT / 0.45) * Math.PI) : 0, crouch);
  const stand = 1 - w.sit; // всё, что про стойку, сидя не нужно

  // Записанный жест: плавно входит и плавно уходит, прерывается, если её схватили или она села.
  if (gest.name) {
    gest.t += dt;
    if (gest.t >= gest.dur) gest.name = '';
  }
  const gestIn = gest.name ? smooth(clamp(Math.min(gest.t / 0.5, (gest.dur - gest.t) / 0.9), 0, 1)) : 0;
  wt('gest', gestIn, 30, dt);
  const gk = w.gest * stand * (1 - Math.max(w.drag, w.fall)) * (1 - w.walk);
  if (gk < 0.001 && !gest.name) w.gest = 0;
  // Говорит — стойка сменяется записью с жестами руками (если она есть у набора движений).
  const tk = motions.talk ? w.talk * stand * (1 - gk) * (1 - w.walk) * (1 - Math.max(w.drag, w.fall, w.think)) : 0;
  talkT += dt;

  rest();
  // Кисти у жестов из записей без пальцев: машет раскрытой ладонью и т. п.
  const gh = gk > 0.001 && !motions[gest.name]?.tracks.rightIndexProximal && GESTURE_HANDS[gest.name];
  if (gh) {
    setHand('left', gh[0], gk);
    setHand('right', gh[1], gk);
  }

  // Сидя дышит заметно: стоя дыхание уже есть в записи.
  const breath = Math.sin(t * (2.1 - w.sleep));
  nudge('chest', breath * (0.018 + w.sleep * 0.02) * w.sit, 0, 0);
  nudge('upperChest', breath * 0.01 * w.sit, 0, 0);

  // Висит в руке: руки чуть в стороны, ноги болтаются от скорости, носочки тянутся вниз.
  if (w.drag > 0.001 || w.fall > 0.001) {
    const k = Math.max(w.drag, w.fall);
    const sx = clamp(-vel.x / 1500, -0.5, 0.5);
    const swing = Math.sin(t * 5) * 0.08;
    both('UpperArm', 0, 0, -0.55, k);
    both('LowerArm', 0, 0.4, 0, k);
    add('leftUpperLeg', -0.15 + swing, 0, sx * 0.4 + 0.05, k);
    add('rightUpperLeg', 0.1 - swing, 0, sx * 0.4 - 0.05, k);
    add('leftLowerLeg', 0.35, 0, 0, k);
    add('rightLowerLeg', 0.2, 0, 0, k);
    both('Foot', 0.45, 0, 0, k);
    add('spine', 0, 0, sx * 0.25, k);
    add('head', -0.05, 0, -sx * 0.2, k);
    bothHands('open', k * 0.8); // растопырила пальцы от неожиданности
  }

  // Летит по делу: колени чуть поджаты, носочки вниз, тело покачивается в воздухе.
  wt('fly', act.name === 'fly' && !dragging ? 1 : 0, 5, dt);
  if (w.fly > 0.001) {
    const k = w.fly;
    const sway = Math.sin(t * 2.2) * 0.08;
    add('leftUpperLeg', -0.25 + sway, 0, 0.04, k);
    add('rightUpperLeg', -0.1 - sway, 0, -0.04, k);
    both('LowerLeg', 0.55, 0, 0, k);
    both('Foot', 0.5, 0, 0, k);
  }

  // Приземление: коленки пружинят.
  if (land > 0) {
    both('UpperLeg', -0.45, 0, 0, land);
    both('LowerLeg', 0.85, 0, 0, land);
    both('Foot', -0.4, 0, 0, land);
    add('spine', 0.18, 0, 0, land);
    both('UpperArm', 0, 0, -0.35, land);
    bothHands('open', land * 0.6);
  }

  // Сидит на верхнем краю панели задач (или окна), как на краю стола: бёдра вперёд,
  // голени свисают вниз и уходят за край её окна — будто ноги прошли сквозь панель.
  // Ногами слегка болтает. Во сне клюёт носом.
  if (w.sit > 0.001) {
    const k = smooth(w.sit);
    const swing = Math.sin(t * 1.7) * 0.18 * (1 - w.sleep * 0.8);
    both('UpperLeg', -1.5, 0.04, -0.06, k);
    add('leftLowerLeg', 1.45 + swing, 0, 0, k);
    add('rightLowerLeg', 1.45 - swing, 0, 0, k);
    both('Foot', 0.3, 0, 0, k);
    add('spine', 0.08, 0, 0, k);
    add('chest', 0.04, 0, 0, k);
    both('UpperArm', -0.3, 0, 0.12, k); // ладони упираются в край рядом с бёдрами
    both('LowerArm', 0, 0.35, 0, k);
    both('Hand', 0.5, 0, 0, k);
    bothHands('open', k * 0.7); // ладони лежат на краю
  }
  if (w.sleep > 0.001) {
    const k = smooth(w.sleep);
    add('neck', 0.25, 0, 0, k);
    add('head', 0.35, 0.1, 0.22, k);
    add('spine', 0.08, 0, 0, k);
    bothHands('soft', k * 0.5);
  }

  // Потягивается: руки вверх через стороны, к концу чуть вперёд (не за голову), плечи приподняты.
  // Локти почти прямые и сгибаются только вперёд, по шарниру. Раньше предплечья заваливались
  // вбок к голове (поворот поперёк шарнира) — локоть выглядел вывернутым в обратную сторону.
  if (w.stretch > 0.001) {
    const k = w.stretch * stand;
    both('Shoulder', 0, 0, -0.12, k);
    // На полпути руки идут чуть вперёд, а не строго в стороны: размах в стороны шире окна, и кадру пришлось бы сильно отъезжать.
    both('UpperArm', 0.25 * k, 4 * (1 - k), -2.7, k);
    both('LowerArm', 0, -0.12, 0, k); // от стойки остаётся лёгкий сгиб вперёд, ~8°
    // Запись стойки уступает позе сразу, а не по мере подъёма рук: тогда руки идут ровно через стороны,
    // а не по смешанной дуге между записанной стойкой (там плечо чуть повёрнуто) и позой.
    for (const n of ['leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm']) ov[n] = Math.max(ov[n], Math.min(1, k * 8));
    add('spine', -0.1, 0, 0, k);
    add('head', -0.2, 0, 0, k);
    both('Foot', 0.25, 0, 0, k); // привстаёт на носочки
    bothHands('open', k);
  }

  // Зевает, прикрывая рот ладошкой.
  if (w.yawn > 0.001) {
    const k = w.yawn;
    // Локоть ниже и впереди груди, сгиб ~130°: ладонь перед ртом, а не в шее (раньше сгиб 152° заводил кисть в подбородок).
    add('rightUpperArm', -1.12, 0.25, 0.2, k);
    add('rightLowerArm', 0, 2.0, 0, k);
    add('rightHand', 0, 0.1, 0.35, k);
    add('head', -0.18, 0, 0.06, k);
    add('spine', -0.04, 0, 0, k);
    setHand('right', 'open', k); // прикрывает рот ладошкой
  }

  // Думает: рука у подбородка, голова набок.
  if (w.think > 0.001) {
    const k = w.think;
    add('rightUpperArm', -0.95, 0.2, -0.15, k);
    add('rightLowerArm', 0, 2.25, 0, k);
    add('rightHand', 0, Math.sin(t * 2.3) * 0.05, 0.35, k); // постукивает пальцами по подбородку
    add('leftUpperArm', -0.25, 0, 0.05, k * stand);
    add('leftLowerArm', 0, -1.35, 0, k * stand);
    add('head', -0.06, 0.05 + Math.sin(t * 0.7) * 0.06, 0.14 + Math.sin(t * 0.45) * 0.04, k); // голова плавно покачивается
    setHand('right', 'soft', k); // подбородок на согнутых пальцах
  }

  // Слушает: наклон вперёд и голова набок.
  if (w.listen > 0.001) {
    add('spine', 0.06, 0, 0, w.listen);
    add('head', 0.04 + Math.max(0, Math.sin(t * 1.4)) * 0.04, 0, -0.1, w.listen); // кивает: «угу»
  }

  // Говорит: кивает в такт и немного жестикулирует.
  if (w.talk > 0.001) {
    const k = w.talk;
    add('head', mouth * 0.06 + Math.sin(t * 1.7) * 0.02, Math.sin(t * 0.9) * 0.05, 0, k);
    if (!motions.talk) {
      add('leftLowerArm', 0, -0.35 - Math.max(0, Math.sin(t * 1.3)) * 0.35, 0, k * stand * (1 - gk));
      add('leftUpperArm', -0.12, 0, 0.12, k * stand * (1 - gk));
    }
  }

  // Вздрогнула: плечи вверх, отпрянула назад, руки к груди.
  if (w.flinch > 0.001) {
    const k = w.flinch;
    both('Shoulder', 0, 0, -0.16, k);
    add('spine', -0.12, 0, 0, k);
    add('head', 0.08, 0, 0, k); // подбородок прижат
    both('UpperArm', -0.25, 0, 0.3, k * stand);
    both('LowerArm', 0, 1.3, 0, k * stand);
    bothHands('open', k * stand);
  }

  // Грустит: голова и плечи опущены.
  if (w.sad > 0.001) {
    const k = w.sad;
    add('head', 0.18, 0, 0.05, k);
    add('spine', 0.08, 0, 0, k);
    both('Shoulder', 0, 0, 0.08, k);
  }

  // Гладят: тянется головой к руке, руки сложены у груди.
  if (w.pet > 0.001) {
    const k = w.pet;
    const lean = clamp(pet.lastX * 0.02, -0.12, 0.12);
    add('head', 0.08, 0, -0.12 + lean + Math.sin(t * 3) * 0.05, k);
    add('neck', 0.06, 0, 0, k);
    add('spine', 0, 0, Math.sin(t * 3 + 0.4) * 0.03, k);
    both('UpperArm', -0.35, 0, 0.12, k * stand);
    both('LowerArm', 0, 1.55, 0, k * stand);
    both('Hand', 0, 0, -0.2, k * stand);
    bothHands('soft', k * stand);
  }

  // --- куда смотрит ---
  const headWorld = bones.head.getWorldPosition(new T.Vector3());
  const proj = headWorld.clone().project(camera);
  headSpot.x = ((proj.x + 1) / 2) * W;
  headSpot.y = ((1 - proj.y) / 2) * H - 0.06 / mpp;
  headSpot.r = 0.14 / mpp;
  // Где ладонь (прошлый кадр): по ней персонаж подлетает к значку или крестику.
  const hp = handAt('right', tmpV2).project(camera);
  handPx.x = ((hp.x + 1) / 2) * W;
  handPx.y = ((1 - hp.y) / 2) * H;
  handPx.ok = true;
  const dx = cursor.x - (pos.x + headSpot.x);
  const dy = cursor.y - (pos.y + headSpot.y);
  const near = Math.hypot(dx, dy) < 900;
  if (near && now - lastNear > 90000 && act.name === 'idle' && !busy() && !dragging && cfg.mode !== 'quiet') {
    gesture('wave'); // давно не виделись — машет
  }
  if (near) lastNear = now;
  // За курсором следит, пока человек двигает мышь (или курсор над ней), где бы он ни был на экране.
  // Если курсор далеко, глазами смотрит туда полностью, а головой — только наполовину.
  const followCursor = !dragging && !pet.active && act.name !== 'walk' && act.name !== 'sleep' && (now - cursor.movedAt < 4000 || hover);
  // Куда кликнули — туда оглядывается головой целиком и держит взгляд, даже если мышь ушла.
  const clickGaze = now < clickLook.until && !dragging && !pet.active && act.name !== 'sleep';
  const atUser = chat.speaking || chat.listening || now < happyUntil;
  let lx;
  let ly;
  if (clickGaze) {
    lx = ((clickLook.x - (pos.x + headSpot.x)) * mpp) / 1.4;
    ly = (-(clickLook.y - (pos.y + headSpot.y)) * mpp) / 1.4;
  } else if (now < attention.until && !dragging) {
    // Строгий режим: смотрит на окно, от которого надо отвлечь.
    lx = ((attention.x - (pos.x + headSpot.x)) * mpp) / 1.4;
    ly = (-(attention.y - (pos.y + headSpot.y)) * mpp) / 1.4;
  } else if (followCursor) {
    lx = (dx * mpp) / 1.4;
    ly = (-dy * mpp) / 1.4;
  } else if (petted && !pet.active) {
    lx = 0.5 * Math.sign(pet.lastX || 1); // смущённо отводит взгляд
    ly = -0.3;
  } else if (now < winLook.until && !atUser) {
    lx = ((winLook.x - (pos.x + headSpot.x)) * mpp) / 1.4;
    ly = (-(winLook.y - (pos.y + headSpot.y)) * mpp) / 1.4;
  } else if (atUser) {
    lx = 0;
    ly = 0;
  } else if (chat.thinking) {
    lx = 0.35;
    ly = 0.3;
  } else if (act.name === 'lookAround') {
    const ph = act.t / act.dur;
    lx = act.data.side * (ph < 0.45 ? 0.7 : ph < 0.8 ? -0.6 : 0);
    ly = ph < 0.8 ? 0.05 : 0;
  } else {
    if (now > glance.next) {
      glance = { x: rand(-0.35, 0.35), y: rand(-0.15, 0.12), next: now + rand(1500, 4500) };
    }
    lx = glance.x;
    ly = glance.y;
  }
  lx = Number.isFinite(lx) ? clamp(lx, -1.2, 1.2) : 0;
  ly = Number.isFinite(ly) ? clamp(ly, -0.6, 0.6) : 0;
  // Глаза прыгают к новой цели почти сразу (саккада), а голова догоняет плавно и не до конца.
  if (Math.hypot(lx - eye.tx, ly - eye.ty) > 0.35 && blink.t < 0 && now - blink.at > 800 && Math.random() < 0.35) {
    blink.t = 0; // на большом переводе взгляда люди часто моргают
    blink.strength = 1;
  }
  eye.tx = lx;
  eye.ty = ly;
  if (now > microAt) {
    microAt = now + rand(400, 1600);
    micro = { x: rand(-0.04, 0.04), y: rand(-0.025, 0.025) };
  }
  eye.x = ease(eye.x, lx + micro.x, 28, dt);
  eye.y = ease(eye.y, ly + micro.y, 28, dt);
  const headShare = clickGaze ? 0.9 : followCursor && !near ? 0.5 : followCursor ? 0.8 : 1;
  const headRate = clickGaze ? 7 : followCursor ? 5 : 3.5;
  look.x = ease(look.x, lx * headShare, headRate, dt);
  look.y = ease(look.y, ly * headShare, headRate, dt);
  lx = look.x;
  ly = look.y;
  if (!dragging) {
    const hk = (1 - w.sleep) * (1 - gk * 0.5);
    nudge('neck', -ly * 0.18 * hk, lx * 0.22 * hk, 0);
    nudge('head', -ly * 0.3 * hk, lx * 0.38 * hk, 0);
  }

  // --- выражения лица ---
  const happy = now < happyUntil || em === 'happy' ? 1 : 0;
  setExpr('happy', pet.active ? 1 : happy * 0.85, 6, dt);
  setExpr('stretchSmile', actOn('stretch'), 6, dt);
  setExpr('surprised', now < surprisedUntil || em === 'surprised' ? 0.7 : 0, 8, dt);
  setExpr('sad', em === 'sad' ? 0.75 : 0, 4, dt);
  setExpr('angry', em === 'angry' ? 0.5 : 0, 4, dt);
  setExpr('relaxed', !happy && (hover || petted || chat.listening || w.sit > 0.5) ? 0.6 : 0.12, 3, dt);
  // Начали гладить — жмурится всё сильнее, к сердечкам глаза уже дужками.
  if (pet.warm > 0.01) expr.happy = Math.max(expr.happy, pet.warm * 0.8);
  setExpr('blush', pet.active ? 1 : petted ? 0.8 : em === 'happy' ? 0.35 : pet.warm * 0.4, pet.active ? 3 : 0.8, dt);
  setExpr('sleepy', act.name === 'sleep' ? 1 : act.name === 'sit' && userIdle > SLEEP_AFTER - 40 ? 0.45 : 0, 1.2, dt);
  for (const m of blushMeshes) m.material.opacity = expr.blush * 0.9;

  // Моргание: 70 мс закрыть, 40 мс держать, 150 мс открыть. Иногда двойное, иногда неполное.
  // На радостях и в удивлении не моргает, во сне глаза закрыты.
  let blinkV = 0;
  blink.next -= dt;
  if (blink.t < 0 && blink.next <= 0) {
    blink.t = 0;
    blink.strength = Math.random() < 0.12 ? rand(0.55, 0.8) : 1;
  }
  if (blink.t >= 0) {
    blink.t += dt;
    const bt = blink.t;
    const v = bt < 0.07 ? smooth(bt / 0.07) : bt < 0.11 ? 1 : 1 - smooth(Math.min(1, (bt - 0.11) / 0.15));
    blinkV = v * blink.strength;
    if (bt >= 0.26) {
      blink.t = -1;
      blink.at = now;
      blink.next = Math.random() < 0.15 ? rand(0.08, 0.2) : blinkGap();
    }
  }
  const smile = Math.max(expr.happy, expr.stretchSmile);
  if (smile > 0.4 || expr.surprised > 0.3) blinkV = 0;
  // Взгляд вниз — веки чуть опускаются вслед за глазами.
  blinkV = Math.max(blinkV, expr.sleepy, clamp(-eye.y * 0.35, 0, 0.25));

  // Губы: дорожка по звуку фразы — насколько открыт рот и какой формой (а, и, у, э, о).
  // Системный голос, пока не назвал слово, просто открывает и закрывает рот.
  let m = 0;
  let shape = null;
  if (chat.speaking && say) {
    if (say.env) {
      // now — время кадра, оно бывает чуть раньше момента, когда пришла фраза: тогда i < 0.
      const i = Math.floor(((now - say.start) / 1000 - (say.delay || 0)) / say.step);
      m = say.env[i] || 0;
      shape = say.vis?.[i] || null;
    } else if (say.fake) {
      m = 0.25 + 0.55 * Math.abs(Math.sin(t * 11)) * (0.6 + 0.4 * Math.sin(t * 3.1));
    }
  }
  if (w.yawn > 0.2) m = Math.max(m, w.yawn * 0.95);
  mouth = ease(mouth, m, m > mouth ? 30 : 16, dt);
  if (!Number.isFinite(mouth)) mouth = 0;
  // Форма рта меняется чуть мягче открытия; на согласных и в паузах держит прошлую форму.
  if (!shape && !(say?.env)) shape = [0.7, 0.1, 0.05, 0.05, 0.1]; // без дорожки — в основном «а»
  if (w.yawn > 0.2) shape = [0.3, 0, 0, 0, 0.7];
  if (shape) LIP_SHAPES.forEach((k, j) => (lip[k] = ease(lip[k], shape[j] || 0, 18, dt)));

  const ex = vrm.expressionManager;
  if (ex) {
    // Возвращаем улыбку медленнее, чтобы она не мигала между слогами.
    mouthHold = ease(mouthHold, mouth, mouth > mouthHold ? 30 : 2.5, dt);
    const free = (1 - expr.stretchSmile) * (1 - clamp(Math.max(mouth, mouthHold) * 2.5, 0, 1));
    emo(ex, 'happy', expr.happy * (1 - expr.sleepy), free, smile * (1 - expr.sleepy));
    emo(ex, surprisedName, expr.surprised, free);
    emo(ex, 'sad', expr.sad, free);
    emo(ex, 'angry', expr.angry, free);
    emo(ex, 'relaxed', expr.relaxed * (1 - smile), free);
    ex.setValue('blink', smile > 0.4 ? 0 : blinkV);
    // Гласные вместе раскрывают рот не шире одной «а» целиком.
    let sum = 0;
    const vow = LIP_SHAPES.map((k) => {
      const v = Math.min(1, mouth * lip[k] * LIP_GAIN[k] * 1.25);
      sum += v;
      return v;
    });
    LIP_SHAPES.forEach((k, j) => ex.setValue(k, sum > 1 ? vow[j] / sum : vow[j]));
  }

  // --- применяем позу ---
  // Записанное движение (стойка → ходьба → жест), сверху процедурная поза с весом ov, сверху добавки.
  const idleAt = frameAt(motions.idle, idleT);
  const walkAt = w.walk > 0.001 && frameAt(motions.walk, walkT);
  const gm = gk > 0.001 && motions[gest.name];
  const gestAt = gm && frameAt(gm, gest.t);
  const talkAt = tk > 0.001 && frameAt(motions.talk, talkT);
  // Сглаживание поверх всех смешиваний: никаких рывков при смене ходьбы, жеста, позы.
  const poseRate = now < softUntil ? 5 : 14;
  for (const name in bones) {
    // Кости, которых нет в записи (пальцы в старых клипах), берут процедурную позу.
    const p = pose[name] || ZERO;
    const base = tmpQ3.setFromEuler(tmpE.set(p[0], p[1], p[2]));
    const q = tmpQ.copy(sampleBone(motions.idle, idleAt, name, tmpQ2) || base);
    // Жест, сделанный вручную, задаёт не все кости: остальные (ноги, вторая рука) остаются от стойки.
    const layer = (m, at, k) => {
      const s = sampleBone(m, at, name, tmpQ2);
      if (s) q.slerp(s, k);
      else if (!m.noHips) q.slerp(base, k);
    };
    if (talkAt) layer(motions.talk, talkAt, tk);
    if (walkAt) layer(motions.walk, walkAt, w.walk);
    if (gestAt) layer(gm, gestAt, gk);
    if (ov[name] > 0) q.slerp(base, Math.min(1, ov[name]));
    const e = extra[name];
    if (e) q.multiply(tmpQ2.setFromEuler(tmpE.set(e[0], e[1], e[2])));
    // Страховка: одна испорченная кость (NaN) прячет голову и волосы навсегда — такую не применяем.
    if (!Number.isFinite(q.x + q.y + q.z + q.w)) q.identity();
    const prev = (smoothQ[name] ||= q.clone());
    prev.slerp(q, 1 - Math.exp(-poseRate * dt));
    if (HINGES[name]) limitHinge(prev, HINGES[name]);
    bones[name].quaternion.copy(prev);
    // Модели VRM 0.x развёрнуты на 180°: их кости поворачиваем зеркально по X и Z.
    if (v0) bones[name].quaternion.set(-prev.x, prev.y, -prev.z, prev.w);
  }
  // Таз из записи: покачивание и шаг. Сидя, в руке и в полёте — на месте.
  const hips = sampleHips(motions.idle, idleAt, tmpV);
  if (talkAt) hips.lerp(sampleHips(motions.talk, talkAt, tmpV2), tk);
  if (walkAt) hips.lerp(sampleHips(motions.walk, walkAt, tmpV2), w.walk);
  if (gestAt && !gm.noHips) hips.lerp(sampleHips(gm, gestAt, tmpV2), gk);
  hipsSmooth.lerp(hips.multiplyScalar(1 - Math.max(w.sit, w.drag, w.fall)), 1 - Math.exp(-poseRate * dt));
  bones.hips.position.copy(restHips).add(hipsSmooth);
  if (v0) bones.hips.position.set(restHips.x - hipsSmooth.x, restHips.y + hipsSmooth.y, restHips.z - hipsSmooth.z);

  // Модель «живёт» в мире вместе с окном: так волосы и одежда отстают при движении.
  const sitDrop = smooth(w.sit) * (hipsHeight - 0.14); // попа на нижнем краю окна = на краю панели
  const bob = -land * 0.07 - sitDrop;
  const baseX = pos.x * mpp;
  const baseY = -pos.y * mpp;
  vrm.scene.position.set(baseX, baseY + bob, 0);
  vrm.scene.rotation.y = facing + (v0 ? Math.PI : 0); // модели VRM 0.x изначально смотрят назад
  placeCamera(baseX, baseY);
  sun.position.set(baseX + 0.6, baseY + 1.4, 2);
  sun.target.position.set(baseX, baseY + 0.8, 0);
  lookTarget.position.set(headWorld.x + eye.x * 1.4, headWorld.y + eye.y * 1.4, headWorld.z + 1.4);

  if (resetSprings) {
    resetSprings = false;
    vrm.scene.updateMatrixWorld(true);
    springFrom.copy(vrm.scene.position);
    springCenter.position.copy(vrm.scene.position);
    springCenter.updateMatrixWorld();
    springFelt.set(0, 0, 0);
    springAcc = 0;
    vrm.springBoneManager?.reset();
  }
  // Волосы и юбку считаем отдельно, ровными шагами (stepSprings), остальное — как обычно.
  const springs = vrm.springBoneManager;
  vrm.springBoneManager = null;
  vrm.update(dt);
  vrm.springBoneManager = springs;
  stepSprings(dt);
  // Поза этого кадра уже готова: подгоняем кадр под руки сразу, без отставания на кадр.
  fitArms(dt);
  placeCamera(baseX, baseY);

  // --- сердечки, когда гладят, и «Z», когда спит ---
  const top = headWorld.clone().add(new T.Vector3(0, 0.16, 0));
  if (pet.active && now > nextHeart) {
    nextHeart = now + rand(280, 450);
    spawn(heartTex, rand(0.07, 0.1), top.clone().add(new T.Vector3(rand(-0.1, 0.1), 0, 0.1)), { x: rand(-0.04, 0.04), y: 0.16 });
  }
  if (w.sleep > 0.6 && now > nextZ) {
    nextZ = now + 1300;
    spawn(zzzTex, rand(0.08, 0.11), top.clone().add(new T.Vector3(0.12, -0.05, 0.1)), { x: 0.05, y: 0.08 });
  }
  updateParticles(dt);
  updateProps(dt, now);
}

// ---------- дела руками: значки, окна, предметы ----------
// Главный процесс (src/pc/desk.js) просит: подлететь к кнопке окна и нажать (press), или взять значок
// и унести (carry). Она отвечает шагами grab / drop / hit — в этот миг делается настоящее действие — и done.

const emojiTex = {};
function emojiSprite(e, size) {
  emojiTex[e] ||= spriteTexture((g, s) => {
    g.font = `${s * 0.78}px "Segoe UI Emoji", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(e, s / 2, s * 0.54);
  });
  return newSprite(emojiTex[e], size);
}
function newSprite(tex, size) {
  const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.renderOrder = 11;
  sp.scale.setScalar(size);
  scene.add(sp);
  return sp;
}
function dropSprite(sp) {
  if (!sp) return;
  scene.remove(sp);
  if (!Object.values(emojiTex).includes(sp.material.map)) sp.material.map?.dispose();
  sp.material.dispose();
}
// Точка в ладони: чуть ниже и впереди кисти.
const handAt = (side, out) => vrm.humanoid.getRawBoneNode(`${side}Hand`).getWorldPosition(out).add(tmpPalm);
const tmpPalm = new T.Vector3(0, -0.03, 0.06);
const handPx = { x: 0, y: 0, ok: false }; // где правая ладонь относительно левого верхнего угла окна, пикселей

// Предметы во время занятий: эмодзи в руке с доли жеста from по to. ground — вырастает у ног и остаётся.
const PROPS = {
  drink: { e: '🧋', hand: 'left', from: 0.12, to: 0.88 },
  phone: { e: '📱', hand: 'right' },
  lantern: { e: '🏮', hand: 'right' },
  water: { e: '🚿', hand: 'right', drops: true },
  open: { e: '🎁', feet: true, to: 0.6, burst: '💖' }, // подарок стоит перед ней, она наклоняется и открывает
  throw: { e: '🏐', hand: 'right', to: 0.42, fly: true },
  harvest: { e: '🥕', hand: 'right', from: 0.5, to: 1 },
};
// Работа на коленях (fiddle, plant) из набора не берём: окно кончается у её ступней, и колени уходят под панель задач.
const HOBBIES = Object.keys(PROPS);
let lastHobby = '';
// Занятие от скуки: что-то пьёт, звонит, поливает, чинит, сажает цветок, открывает подарок, бросает мяч.
function hobby() {
  const pick = HOBBIES.filter((n) => motions[n] && n !== lastHobby);
  const name = pick[Math.floor(Math.random() * pick.length)];
  if (!name) return start('idle', rand(4, 8));
  lastHobby = name;
  gesture(name, motions[name].loop ? rand(5, 8) : 0);
}
let prop = { gest: '', sp: null, done: false };
const flying = []; // брошенные предметы и цветы у ног: { sp, vx, vy, life, max, ground }
function updateProps(dt, now) {
  const def = gest.name && PROPS[gest.name];
  const k = gest.name ? gest.t / gest.dur : 0;
  if (prop.gest !== gest.name) {
    dropSprite(prop.sp);
    prop = { gest: gest.name, sp: null, done: false };
  }
  if (def && !def.ground) {
    const show = k >= (def.from || 0) && k <= (def.to ?? 1);
    if (show && !prop.sp && !prop.done) prop.sp = emojiSprite(def.e, 0.12);
    if (prop.sp && def.feet) prop.sp.position.set(pos.x * mpp, -pos.y * mpp + 0.07, 0.25); // у ног (ступни — в точке модели)
    else if (prop.sp) handAt(def.hand, prop.sp.position);
    if (!show && prop.sp && k > (def.to ?? 1)) {
      // Конец «держит»: мяч улетает, подарок раскрывается сердечками.
      if (def.fly) flying.push({ sp: prop.sp, vx: rand(-0.3, 0.3), vy: 2.2, life: 0, max: 1.4 });
      else dropSprite(prop.sp);
      if (def.burst) for (let i = 0; i < 6; i++) spawn(heartTex, rand(0.06, 0.09), prop.sp.position.clone(), { x: rand(-0.12, 0.12), y: rand(0.1, 0.22) });
      prop.sp = null;
      prop.done = true;
    }
    if (prop.sp && def.drops && now > nextDrop) {
      nextDrop = now + 120;
      spawn(dropTex, 0.035, prop.sp.position.clone().add(new T.Vector3(0.05, -0.04, 0)), { x: 0.02, y: -0.35 });
    }
    if (prop.sp && def.spark && now > nextDrop) {
      nextDrop = now + rand(250, 500);
      spawn(sparkTex, rand(0.04, 0.06), prop.sp.position.clone(), { x: rand(-0.08, 0.08), y: 0.12 });
    }
  }
  if (def?.ground && k >= def.from && !prop.done) {
    prop.done = true;
    const sp = emojiSprite(def.ground, 0.1);
    handAt('right', sp.position);
    sp.position.y = -pos.y * mpp + 0.05; // у ног
    flying.push({ sp, vx: 0, vy: 0, life: 0, max: 9, ground: true });
  }
  for (let i = flying.length - 1; i >= 0; i--) {
    const f = flying[i];
    f.life += dt;
    if (!f.ground) {
      f.vy -= 3 * dt;
      f.sp.position.x += f.vx * dt;
      f.sp.position.y += f.vy * dt;
    } else f.sp.scale.setScalar(0.1 * Math.min(1, f.life * 2)); // вырастает
    f.sp.material.opacity = 1 - smooth(clamp((f.life - f.max + 0.6) / 0.6, 0, 1));
    if (f.life >= f.max) {
      dropSprite(f.sp);
      flying.splice(i, 1);
    }
  }
}
let nextDrop = 0;
const dropTex = spriteTexture((g, s) => {
  g.fillStyle = '#5fb4ff';
  g.beginPath();
  g.moveTo(s / 2, s * 0.1);
  g.quadraticCurveTo(s * 0.85, s * 0.6, s / 2, s * 0.9);
  g.quadraticCurveTo(s * 0.15, s * 0.6, s / 2, s * 0.1);
  g.fill();
});
const sparkTex = spriteTexture((g, s) => {
  g.fillStyle = '#ffd34d';
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? s * 0.14 : s * 0.46;
    const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
    g.lineTo(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r);
  }
  g.fill();
});

let chore = null; // { id, kind, phase, from, to, at, play, sp, t, wander }
// hand — где была ладонь в этот миг (точки экрана): для самопроверки, что она дотянулась до цели.
const choreStep = (step) => chore && api.chore?.({ id: chore.id, step, hand: { x: Math.round(pos.x + handPx.x), y: Math.round(pos.y + handPx.y) } });
// Поза в воздухе и жесты там же: обычный gesture() в полёте не играет.
// Без имени — просто стойка (в полёте ноги поджаты, см. w.fly): запись «парит» разводила руки, как в Т-позе.
function airPose(name, dur) {
  gest = name ? { name, t: 0, dur: dur || clipLength(name) } : { name: '', t: 0, dur: 0 };
  softUntil = performance.now() + 400;
}
api.onChore?.((c) => {
  const can = vrm && !press?.dragging && cfg.walk !== false && cfg.mode !== 'quiet' && !chore;
  if (!can || (c.kind === 'carry' && c.play && (busy() || seated()))) {
    if (vrm && c.kind === 'press' && !press?.dragging) gesture('magic'); // «колдует» на месте
    return api.chore?.({ id: c.id, step: 'skip' });
  }
  if (seated()) tell('woke');
  chore = { ...c, phase: 'go', t: 0, sp: null };
  if (c.kind === 'carry') {
    if (c.img) {
      const img = new Image();
      img.src = c.img;
      const tex = new T.Texture(img);
      tex.colorSpace = T.SRGBColorSpace;
      img.onload = () => (tex.needsUpdate = true);
      chore.tex = tex;
    }
  }
  perch = null;
  vel.x = vel.y = 0;
  start('fly', Infinity);
  airPose('');
  surprisedUntil = performance.now() + 500;
});

function endChore() {
  choreStep('done');
  if (chore?.sp) dropSprite(chore.sp);
  chore = null;
  gest.name = '';
  // Отпускает магию — падает на пол или на окно, как после броска.
  start('idle', rand(3, 6));
}

// Куда лететь сейчас: точка, к которой подвести ладонь.
function choreTarget() {
  const c = chore;
  if (c.kind === 'press') return c.at;
  if (c.phase === 'go' || c.phase === 'grab') return c.from;
  if (c.phase === 'play') return c.wander;
  return c.to || c.from;
}

function flyStep(dt, now) {
  const c = chore;
  if (!c) return start('idle', 2);
  c.t += dt;
  const tg = choreTarget();
  // Ладонь — к цели; пока руку ещё не измерили, ставим цель в середину окна.
  const hx = handPx.ok ? handPx.x : W / 2;
  const hy = handPx.ok ? handPx.y : H / 2;
  const want = { x: tg.x - hx, y: tg.y - hy };
  // Сбоку от цели, а не телом поверх неё: ладонь тянется из-за края.
  want.x = clamp(want.x, area.x - W * 0.45, area.x + area.width - W * 0.55);
  want.y = clamp(want.y, area.y - H * 0.4, ground());
  const dx = want.x - pos.x;
  const dy = want.y - pos.y;
  const dist = Math.hypot(dx, dy);
  const sp = Math.min(900, dist * 3.2 + 40);
  if (dist > 1) {
    pos.x += (dx / dist) * Math.min(dist, sp * dt);
    pos.y += (dy / dist) * Math.min(dist, sp * dt);
  }
  const arrived = dist < 8;
  // Летит — лицом по ходу, на месте — к зрителю.
  c.dir = dist > 30 ? Math.sign(dx) : 0;
  if (now > nextDrop && dist > 30) {
    nextDrop = now + 90;
    spawn(sparkTex, rand(0.03, 0.05), new T.Vector3(pos.x * mpp + rand(-0.08, 0.08), -pos.y * mpp - 0.02, 0.05), { x: 0, y: -0.15 });
  }
  const gk = gest.name ? gest.t / gest.dur : 0;
  if (c.phase === 'go' && arrived) {
    c.phase = c.kind === 'press' ? 'hit' : 'grab';
    airPose(c.kind === 'press' ? (c.hard ? 'punch' : 'press') : 'pickup');
    c.stepped = false;
  } else if (c.phase === 'hit') {
    if (!c.stepped && gk > 0.45) {
      c.stepped = true;
      choreStep('hit');
      for (let i = 0; i < 5; i++) spawn(sparkTex, rand(0.05, 0.08), handAt('right', new T.Vector3()), { x: rand(-0.2, 0.2), y: rand(-0.1, 0.2) });
    }
    if (!gest.name || gk >= 1) endChore();
  } else if (c.phase === 'grab') {
    if (!c.stepped && gk > 0.5) {
      c.stepped = true;
      choreStep('grab');
      c.sp = c.tex ? newSprite(c.tex, 0.15) : emojiSprite(c.emoji || '📄', 0.15);
    }
    if (!gest.name || gk >= 1) {
      c.phase = c.play ? 'play' : c.to ? 'carry' : 'toss';
      c.t = 0;
      c.wander = { x: c.from.x + rand(-260, 260), y: c.from.y + rand(-80, 160) };
      airPose(c.phase === 'toss' ? 'throw' : '');
      c.stepped = false;
      happyUntil = now + 2000;
    }
  } else if (c.phase === 'play') {
    // Играет: летает со значком, подбрасывает и ловит.
    if (arrived || c.t % 2.5 < dt) c.wander = { x: c.from.x + rand(-300, 300), y: c.from.y + rand(-60, 200) };
    if (c.t > 6) {
      c.phase = 'carry';
      c.t = 0;
    }
  } else if (c.phase === 'carry' && arrived) {
    c.phase = 'drop';
    airPose('pickup');
    c.stepped = false;
  } else if (c.phase === 'drop') {
    if (!c.stepped && gk > 0.5) {
      c.stepped = true;
      choreStep('drop');
      dropSprite(c.sp);
      c.sp = null;
    }
    if (!gest.name || gk >= 1) endChore();
  } else if (c.phase === 'toss') {
    if (!c.stepped && gk > 0.52) {
      c.stepped = true;
      choreStep('drop');
      if (c.sp) flying.push({ sp: c.sp, vx: rand(-0.6, 0.6), vy: 1.8, life: 0, max: 1.3 });
      c.sp = null;
    }
    if (!gest.name || gk >= 1) endChore();
  }
  if (chore?.sp) {
    handAt('right', chore.sp.position);
    if (chore.phase === 'play') chore.sp.position.y += Math.abs(Math.sin(chore.t * 3.2)) * 0.25; // подбрасывает
  }
  if (c.t > 30) endChore(); // страховка: что-то пошло не так — заканчиваем
}

// ---------- прозрачные места пропускают клики ----------

const pixel = new Uint8Array(4);
let hitFrame = 0;
function hitTest() {
  if (press || !mouseIn || ++hitFrame % 3) return;
  const d = renderer.getPixelRatio();
  const x = Math.floor(mouse.x * d);
  const y = Math.floor(canvas.height - mouse.y * d - 1);
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  const hit = pixel[3] > 40;
  if (hit !== hover) setHover(hit);
}

// ---------- цикл ----------

// На мониторе 144 Гц кадр рисовался 144 раза в секунду и занимал почти половину встроенной видеокарты.
// Глазу хватает ~60–90 кадров: пропускаем кадры чаще чем раз в MIN_FRAME мс (на 144 Гц выходит 72 к/с, на 60 Гц — все 60).
const MIN_FRAME = 11;
let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  if (now - last < MIN_FRAME) return;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!vrm) return;
  update(dt, now);
  renderer.render(scene, camera);
  hitTest();
}

// Для проверки поз в браузере: character/index.html?debug.
if (location.search.includes('debug')) {
  window.__debug = {
    start,
    chat,
    act,
    pos,
    pet,
    set idle(v) {
      userIdle = v;
    },
    emote: (name) => (emotion = { name, until: performance.now() + 60000 }),
    gesture,
    hobby,
    get choreNow() {
      return chore;
    },
    bones,
    window: (info) => onWindow(info),
    jump: () => jumpTo(plat),
    // Перетаскивание мышью без мыши: dragTo(x, y) в координатах экрана, потом drop().
    dragTo(x, y) {
      if (!press) {
        const now = performance.now();
        press = { sx: pos.x, sy: pos.y, offX: 0, offY: 0, at: now, moved: now, dragging: false };
      }
      press.moved = performance.now();
      dragMove(x, y);
    },
    drop: () => endPress(false),
    get perch() {
      return perch;
    },
    headSpot,
    renderer,
    get vrm() {
      return vrm;
    },
    w,
    expr,
    camera,
    smoothQ,
    get fit() {
      return fit;
    },
  };
}

(async function init() {
  applyConfig(await api.config());
  await loadModel();
  const w0 = await api.activeWindow?.().catch(() => null);
  if (w0) {
    w0.area = await api.area(w0.x + w0.w / 2, w0.y + 20).catch(() => area);
    plat = w0;
  }
  requestAnimationFrame(loop);
})().catch((err) => console.error('character:', err));
