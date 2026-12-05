// Постоянные глаза («Смотреть постоянно»).
// 1. Мгновенные события: фоновый PowerShell сообщает, какое окно сейчас активно (программа, заголовок
//    вкладки, во весь экран ли), а раз в 20 секунд — что играет в плеере Windows.
// 2. Картинка, как в Gemini Live, но у себя: раз в секунду сверяем крошечный отпечаток экрана (почти
//    бесплатно) и замечаем перемены — резкую смену картинки, новый текст в части экрана, идущее видео.
//    Своя модель зрения на видеокарте (Ollama, без интернета) описывает кадр только по такому событию,
//    при смене окна или когда пользователь спрашивает про экран (тогда — свежий кадр под его вопрос).
//    Последние кадры держим в памяти, чтобы модель видела и «что было», и «что сейчас». Нет Ollama —
//    на подхвате облако NVIDIA/Claude, но редко (раз в минуту и при смене окна).
// 3. В играх во весь экран по умолчанию не следим, а смотрим только когда спросят, и сразу освобождаем видеокарту.
// Снимки нигде не сохраняются, описания живут только в памяти. Банки, пароли и оплату не смотрим,
// в полноэкранных играх по умолчанию ставим на паузу и освобождаем видеопамять.
const { BrowserWindow, desktopCapturer, nativeImage, screen } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const senses = require('./senses');
const local = require('../talk/local');

const WIN = process.platform === 'win32';
const OLLAMA = process.env.TASI_OLLAMA || 'http://127.0.0.1:11434';
// Модели зрения для Ollama по порядку предпочтения (берём первую скачанную). На RTX 4060 gemma3:4b
// отвечает за ~1,2 с; qwen3-vl в Ollama 0.40 рассуждает даже с think:false и возвращает пустой ответ.
const LOCAL_MODELS = ['gemma3:4b', 'qwen2.5vl:3b', 'gemma3:12b', 'qwen2.5vl:7b', 'minicpm-v', 'llava', 'qwen3-vl:4b', 'qwen3-vl:2b'];
const badModels = new Set(); // ответили пустым текстом — больше не берём

const LOCAL_EVERY_MS = 2500; // как часто смотреть своей моделью
const CLOUD_EVERY_MS = 60000; // облаком — не чаще раза в минуту (лимиты бесплатного ключа)
const CLOUD_MIN_GAP_MS = 10000; // и не чаще раза в 10 секунд даже при смене окна
const SAME_FRAME_REFRESH_MS = 60000; // тот же кадр всё равно пересматриваем раз в минуту
// В том же окне картинка меняется постоянно (видео, игра): смотрим не чаще раза в 8 секунд, чтобы
// видеокарта не работала без перерыва. Новое окно — сразу.
const SAME_WINDOW_MIN_MS = 8000;
const KEEP_MS = 30 * 60 * 1000;
// Детектор перемен: раз в секунду отпечаток 64×36, клетка «поменялась», если яркость сдвинулась сильнее CELL.
const WATCH_MS = 1000;
const CELL = 14;
const EVENT_MIN_MS = 6000; // по событию модель смотрит не чаще раза в 6 секунд
const MOTION_EVERY_MS = 8000; // идёт видео — обновляем описание раз в 8 секунд (в игре — раз в 30)
const FRAMES_KEEP = 4; // последние кадры для модели (JPEG в памяти, на диск не пишем)
const FRAMES_MS = 2 * 60 * 1000;
// Вопрос про экран: тогда перед ответом смотрим свежий кадр. Без \b — с кириллицей он не работает.
const ABOUT_SCREEN = /(экран|видишь|видно|смотри|посмотр|глянь|погляди|оцени|что это|что тут|что здесь|что там|что происходит|что за |кто это|кто тут|как тебе|на что|это видео|ролик|сцен|катк|игр[аеуыо]|играю|персонаж|картинк|мем|ошибк|делаю|занят|открыт|прочитай|прочти|написан|текст|вкладк|окн[оаеу]|окошк|сайт|страниц|глянь|сюда|екран|бачиш|подивис|що це|що тут|що там|що відбува|роблю|відкрит|вікн|сторінк)/i;

let hooks = { settings: () => ({}), paused: () => false, onChange: () => {}, onState: () => {} };
let fg = null; // активное окно: { proc, pid, title, cls, full, x, y, w, h }
let fgAt = 0;
let events = []; // { at, text }
let seen = []; // { at, title, desc }
let now = null; // последнее описание: { at, title, desc, key }
let timer = null;
let busy = false;
let lastSig = null;
let lastLookAt = 0;
let lastCloudAt = 0;
let privateOnScreen = false;
let privateCheckedAt = 0;
let engine = { kind: 'none', model: '', ms: 0 }; // local | cloud | none
let engineCheckedAt = 0;
let engineWhy = ''; // почему своя модель зрения не смотрит (пусто — смотрит)
let startTriedAt = 0; // когда последний раз сами запускали Ollama
const START_RETRY_MS = 60 * 1000;
let state = { running: false, reason: '' };
let lastMedia = '';
let mediaTimer = null;
let watchTimer = null;
let watchSig = null; // отпечаток прошлой секунды
let watchBusy = false;
let still = 0; // сколько секунд подряд экран стоит
let motion = 0; // сглаженная доля меняющихся клеток: > 0,05 — идёт видео или игра
let pending = ''; // замеченное событие, которое модель ещё не посмотрела
let frames = []; // { at, key, jpeg } последние кадры, которые смотрела модель

// ---------- активное окно (мгновенно) ----------

const FG_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TasiFg {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static int[] Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return new int[] { r.L, r.T, r.R - r.L, r.B - r.T }; }
  public static bool Full(IntPtr h) {
    if (IsIconic(h)) return false;
    RECT r; GetWindowRect(h, out r);
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
    return r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
  }
}
'@
[TasiFg]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) | Out-Null
$parent = [int]$args[0]
$last = ''
$names = @{}
$tick = 0
while ($true) {
  $h = [TasiFg]::GetForegroundWindow()
  if ($h -ne [IntPtr]::Zero) {
    $t = [TasiFg]::Title($h)
    $full = [TasiFg]::Full($h)
    $key = "$h|$t|$full"
    if ($key -ne $last) {
      $p = [TasiFg]::Pid($h)
      if (-not $names.ContainsKey($p)) { $names[$p] = (Get-Process -Id $p).ProcessName }
      $r = [TasiFg]::Rect($h)
      $o = [ordered]@{ proc = $names[$p]; pid = $p; title = $t; cls = [TasiFg]::Cls($h); full = $full; x = $r[0]; y = $r[1]; w = $r[2]; h = $r[3] }
      [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
      $last = $key
    }
  }
  Start-Sleep -Milliseconds 400
  if ((++$tick % 25) -eq 0 -and -not (Get-Process -Id $parent)) { exit }
}
`;

const SHELL = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|Windows\.UI\.Core\.CoreWindow|ForegroundStaging|MultitaskingViewFrame|TaskListThumbnailWnd|XamlExplorerHostIslandWindow|TopLevelWindowForOverflowXamlIsland)$/;
// Программы, которые во весь экран — это видео, а не игра: в них смотреть можно.
const MEDIA_APPS = /^(chrome|msedge|firefox|brave|opera|browser|yandex|vivaldi|vlc|mpc-hc64|mpc-hc|mpc-be64|potplayermini64|potplayer|wmplayer|video\.ui|microsoft\.media\.player|mpv|kmplayer|telegram|discord|spotify)$/i;

let fgChild = null;

function startFg() {
  if (!WIN || fgChild) return;
  const script = FG_SCRIPT.replace('[int]$args[0]', String(process.pid));
  fgChild = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(require('../core/pstypes').cacheTypes(script), 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  let buf = '';
  fgChild.stdout.setEncoding('utf8');
  fgChild.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) onFg(line.trim());
  });
  fgChild.on('exit', () => (fgChild = null));
  fgChild.on('error', () => (fgChild = null));
}

function stopFg() {
  fgChild?.kill();
  fgChild = null;
}

function onFg(line) {
  if (!line.startsWith('{')) return;
  let w;
  try {
    w = JSON.parse(line);
  } catch {
    return;
  }
  if (w.pid === process.pid || SHELL.test(w.cls || '')) return; // своё окно и рабочий стол не считаем
  const prev = fg;
  fg = { ...w, proc: w.proc || '', title: w.title || '' };
  fgAt = Date.now();
  const changedApp = !prev || prev.proc !== fg.proc;
  const changedTitle = !prev || prev.title !== fg.title;
  if (!changedApp && !changedTitle) return;
  if (senses.isPrivate(fg)) addEvent('открыто личное окно (банк, пароли или оплата), туда ты не смотришь');
  else addEvent(`${changedApp ? 'переключился на' : 'в том же окне теперь'} «${fg.title || fg.proc}» (${fg.proc})${fg.full ? ', во весь экран' : ''}`);
  hooks.onChange(changedApp);
  // Окно сменилось — смотрим сразу, не дожидаясь следующего шага.
  setTimeout(tick, 600);
}

function addEvent(text) {
  const last = events[events.length - 1];
  if (last && last.text === text) return;
  events.push({ at: Date.now(), text });
  events = events.filter((e) => Date.now() - e.at < KEEP_MS).slice(-12);
}

async function pollMedia() {
  const list = await senses.nowPlaying();
  const playing = list.find((m) => m.playing);
  const line = playing ? `${playing.artist ? playing.artist + ' — ' : ''}${playing.title} (${playing.app})` : '';
  if (line && line !== lastMedia) addEvent(`играет: ${line}`);
  lastMedia = line;
}

// ---------- своя модель (Ollama) ----------

async function checkEngine(settings) {
  if (Date.now() - engineCheckedAt < 60000 && engine.kind !== 'none') return engine;
  engineCheckedAt = Date.now();
  let names = await ollamaModels();
  // Ollama установлена, но не запущена — запускаем сами, как для разговора (не чаще раза в минуту).
  if (!names && Date.now() - startTriedAt > START_RETRY_MS) {
    startTriedAt = Date.now();
    if (await local.ensureRunning().catch(() => false)) names = await ollamaModels();
  }
  if (names) {
    const want = settings.eyesModel ? [settings.eyesModel, ...LOCAL_MODELS] : LOCAL_MODELS;
    const model = want.find((m) => !badModels.has(m) && (names.includes(m) || names.includes(`${m}:latest`)));
    if (model) {
      if (engine.kind !== 'local' || engine.model !== model) engine = { kind: 'local', model, ms: 0 };
      engineWhy = '';
      return engine;
    }
    engineWhy = 'в Ollama нет скачанной модели зрения (например, gemma3:4b)';
  } else {
    engineWhy = local.ollamaExe() ? 'Ollama не запущена, и запустить её не получилось' : 'не установлена Ollama';
  }
  engine = { kind: senses.cloudReady(settings) ? 'cloud' : 'none', model: '', ms: 0 };
  return engine;
}

async function ollamaModels() {
  try {
    const res = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    return ((await res.json()).models || []).map((m) => m.name);
  } catch {
    return null; // Ollama не установлена или не запущена
  }
}

const PROMPT =
  'Это снимок экрана компьютера пользователя. В 2–3 предложениях по-русски скажи, чем он сейчас занят: какая программа или сайт, ' +
  'что именно открыто (название видео, игры, документа; если видео или игра — что происходит в кадре). Переписку не пересказывай. ' +
  'Маленькое окно чата и 3D-девушку с тёмно-синими волосами поверх окон не описывай: это сам компаньон. ' +
  'Названия видео, игр и сайтов бери из заголовка активного окна и текста на экране. Если название игры не видно, не угадывай его, ' +
  'напиши просто «какая-то игра» и что в ней происходит.';

// extra — дополнительная просьба (вопрос пользователя, что было раньше); prev — кадр, который был до этого.
async function askLocal(model, jpeg, title, extra = '', prev = null, keep = '10m') {
  const t0 = Date.now();
  const before = prev ? `\nПервая картинка — экран ${Math.round((Date.now() - prev.at) / 1000)} с назад, вторая — сейчас. Описывай то, что сейчас; если заметно поменялось, скажи что.` : '';
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: keep,
      think: false,
      options: { num_predict: extra ? 240 : 180, temperature: 0.2 },
      messages: [{ role: 'user', content: `${PROMPT}${title ? `\nАктивное окно: ${title}.` : ''}${before}${extra ? `\n${extra}` : ''}`, images: prev ? [prev.jpeg, jpeg] : [jpeg] }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ответила ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
  const text = ((await res.json()).message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  engine.ms = Date.now() - t0;
  return text;
}

// Освободить видеопамять (игра во весь экран, глаза выключили или всё скрыто).
let unloaded = true;
function unload() {
  if (unloaded || engine.kind !== 'local') return;
  unloaded = true;
  fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: engine.model, keep_alive: 0 }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

// ---------- кадр ----------

function displayForFg() {
  if (!fg) return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const r = screen.screenToDipRect(null, { x: fg.x, y: fg.y, width: fg.w, height: fg.h });
  return screen.getDisplayNearestPoint({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
}

async function grab(display, width) {
  const scale = width / display.size.width;
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows не дал снимок экрана');
  return src.thumbnail;
}

// Список экранов для потока (обработчик getDisplayMedia). desktopCapturer.getSources держит главный поток
// ~400 мс на каждый вызов, поэтому список берём один раз и обновляем, только когда меняются мониторы.
let sourcesCache = null;
let watchingScreens = false;
function screenSources() {
  if (!watchingScreens) {
    watchingScreens = true;
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => (sourcesCache = null));
  }
  if (!sourcesCache) {
    sourcesCache = desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((list) => list.map((s) => ({ id: s.id, name: s.name, display_id: s.display_id })))
      .catch((err) => {
        sourcesCache = null;
        throw err;
      });
  }
  return sourcesCache;
}

// Кадры готовит невидимое окно (src/eye/eye.html): оно держит поток экрана и само уменьшает
// и сжимает картинку. Так главный процесс не стопорится на снимках и персонаж не дёргается.
let eyeWin = null;
let eyeLoaded = null;
let eyeDisplayId = null; // какой экран сейчас смотрит окно
let eyeBroken = false; // поток экрана не завёлся — снимаем по-старому

function eyeContents() {
  return eyeWin && !eyeWin.isDestroyed() ? eyeWin.webContents : null;
}

// Пока не смотрим (пауза, игра, личное окно), поток экрана закрываем.
function restEye() {
  const wc = eyeContents();
  if (wc && eyeDisplayId !== null) wc.executeJavaScript('stopEye()').catch(() => {});
  eyeDisplayId = null;
}

// Для обработчика в main.js: просит ли это окно поток экрана, и какой экран ему нужен.
function eyeDisplayFor(wc) {
  return wc && wc === eyeContents() && timer ? eyeDisplayId : null;
}

function closeEye() {
  if (eyeWin && !eyeWin.isDestroyed()) eyeWin.destroy();
  eyeWin = eyeLoaded = null;
}

async function grabFast(display, width) {
  if (!eyeWin || eyeWin.isDestroyed()) {
    eyeWin = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      skipTaskbar: true,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true },
    });
    eyeLoaded = eyeWin.loadFile(path.join(__dirname, 'eye', 'eye.html'));
  }
  await eyeLoaded;
  const wc = eyeWin.webContents;
  if (eyeDisplayId !== display.id) {
    // Другой экран (или поток был закрыт) — заводим заново; обработчик в main.js отдаст нужный.
    await wc.executeJavaScript('stopEye()');
    eyeDisplayId = display.id;
  }
  const r = await wc.executeJavaScript(`grabEye(${Number(width) || 0}, 0.7)`, true);
  return { sig: Uint8Array.from(r.sig), jpeg: r.jpeg, fast: true };
}

// Кадр для глаз: отпечаток и (если width) JPEG в base64. Не вышло через окно — снимаем по-старому.
async function look(display, width) {
  if (!eyeBroken) {
    try {
      return await grabFast(display, width);
    } catch (err) {
      eyeBroken = true;
      closeEye();
      console.warn('eyes: поток экрана не завёлся, снимаю по-старому:', err?.message || err);
    }
  }
  const img = await grab(display, width || 64);
  return { sig: signature(img), jpeg: width ? img.toJPEG(70).toString('base64') : '' };
}

// Отпечаток кадра 64×36 в оттенках серого: по нему видно, поменялось ли что-то на экране и где.
function signature(img) {
  const bmp = img.resize({ width: 64, height: 36 }).toBitmap(); // BGRA
  const out = new Uint8Array(bmp.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = (bmp[i * 4] + bmp[i * 4 + 1] * 2 + bmp[i * 4 + 2]) >> 2;
  return out;
}

function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Доля клеток отпечатка, которые заметно поменялись (0…1).
function changedShare(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > CELL) n++;
  return n / a.length;
}

// Что сейчас не даёт смотреть: пауза, личное окно, игра (если в играх смотреть не разрешили). '' — можно.
function blocked(s) {
  const pause = hooks.paused();
  if (pause) return pause;
  if (fg && senses.isPrivate(fg)) return 'открыто личное окно';
  if (privateOnScreen) return 'на экране личное окно';
  if (inGame() && !s.eyesInGames) return 'игра во весь экран';
  return '';
}

const inGame = () => Boolean(fg && fg.full && !MEDIA_APPS.test(fg.proc));

// Раз в секунду: сверяем отпечаток с прошлой секундой и замечаем события. Модель здесь не зовём.
async function watch() {
  const s = hooks.settings();
  if (watchBusy || !timer || blocked(s)) return void (watchSig = null);
  watchBusy = true;
  try {
    const { sig } = await look(displayForFg(), 0);
    const share = changedShare(sig, watchSig);
    if (watchSig) {
      motion = motion * 0.7 + share * 0.3;
      // Резкая смена картинки после спокойного экрана: новая сцена, загрузка, другое видео.
      if (share > 0.45 && still >= 2) pending = 'картинка резко сменилась';
      // Поменялась только часть спокойного экрана: пришёл текст, открылось меню, всплыло окно.
      else if (share > 0.01 && share < 0.3 && still >= 3 && !pending) pending = 'поменялась часть экрана';
      still = share < 0.005 ? still + 1 : 0;
    }
    watchSig = sig;
    if (pending && Date.now() - lastLookAt >= EVENT_MIN_MS) setTimeout(tick, 0);
  } catch {
    watchSig = null;
  } finally {
    watchBusy = false;
  }
}

const moving = () => motion > 0.05;

function keepFrame(key, jpeg) {
  frames.push({ at: Date.now(), key, jpeg });
  frames = frames.filter((f) => Date.now() - f.at < FRAMES_MS).slice(-FRAMES_KEEP);
}

// Прошлый кадр того же окна (не старше 2 минут), чтобы модель видела, что поменялось.
function prevFrame(key) {
  const f = frames.filter((x) => x.key === key && Date.now() - x.at > 3000 && Date.now() - x.at < FRAMES_MS);
  return f[f.length - 1] || null;
}

function remember(key, title, desc, extra = {}) {
  now = { at: Date.now(), title, desc, key, ...extra };
  const last = seen[seen.length - 1];
  if (last && last.key === key && Date.now() - last.at < 60000) seen[seen.length - 1] = now;
  else seen.push(now);
  seen = seen.filter((e) => Date.now() - e.at < KEEP_MS).slice(-8);
}

// Пользователь что-то сказал. Если это про экран — смотрим свежий кадр под его вопрос (своей моделью),
// чтобы ответ был про то, что на экране сейчас, а не несколько секунд назад. В игре во весь экран это
// единственный случай, когда глаза смотрят, и видеокарту сразу освобождаем. Ждём не дольше budget мс (первый кадр после загрузки модели ~5 с):
// не успели — ответ идёт по прежнему описанию, а свежее доберётся к следующей реплике.
async function fresh(question, budget = 8000) {
  if (!timer || !ABOUT_SCREEN.test(String(question || ''))) return false;
  const s = hooks.settings();
  const why = blocked({ ...s, eyesInGames: true });
  if (why) return false;
  const job = (async () => {
    for (let i = 0; busy && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
    if (busy) return false;
    busy = true;
    try {
      const eng = await checkEngine(s);
      if (eng.kind !== 'local') return false; // облако смотрит само командой ЭКРАН
      const game = inGame() && !s.eyesInGames;
      const { sig, jpeg } = await look(displayForFg(), 1024);
      const key = fg ? `${fg.proc}|${fg.title}` : '';
      const title = fg ? `«${fg.title || fg.proc}» (${fg.proc})` : '';
      unloaded = false;
      const desc = await askLocal(
        eng.model,
        jpeg,
        title,
        `Пользователь только что сказал: «${String(question).slice(0, 300)}». Опиши в первую очередь то, что относится к его словам.`,
        game ? null : prevFrame(key),
        game ? '0' : '10m'
      );
      if (game) unloaded = true; // keep_alive 0: Ollama сама выгрузила модель, видеокарта снова у игры
      else keepFrame(key, jpeg);
      lastSig = sig;
      lastLookAt = Date.now();
      pending = '';
      if (!desc) return false;
      remember(key, title, desc, { asked: true });
      return true;
    } catch (err) {
      console.warn('eyes fresh:', err?.message || err);
      return false;
    } finally {
      busy = false;
    }
  })();
  return Promise.race([job, new Promise((r) => setTimeout(() => r(false), budget))]);
}

// ---------- главный цикл ----------

let stateKey = '';
function setState(running, reason = '') {
  state = { running, reason };
  // Сообщаем и о смене движка (облако → своя модель): от этого зависит, честно ли «смотрит постоянно».
  const key = [running, reason, engine.kind, engine.model, problem()].join('|');
  if (key === stateKey) return;
  stateKey = key;
  hooks.onState(status());
}

// Что мешает смотреть постоянно, хотя глаза включены. Обычные паузы (игра, личное окно, ответ) — не беда.
function problem() {
  if (!timer || engine.kind === 'local') return '';
  if (engine.kind === 'cloud') return `своя модель зрения не работает (${engineWhy}), поэтому смотрю через облако только раз в минуту и при смене окна`;
  return engineWhy ? `не вижу экран: ${engineWhy}, а облачного ключа нет` : '';
}

async function tick() {
  if (busy) return;
  const s = hooks.settings();
  if (!s.seeEnabled || !s.seeAlways) return;
  const why = blocked(s);
  if (why) {
    if (why !== 'открыто личное окно' && why !== 'на экране личное окно') unload(); // видеокарта нужна игре или ответу
    restEye();
    pending = '';
    return setState(false, why === 'игра во весь экран' ? 'игра во весь экран — смотрю, только когда спросишь' : why);
  }
  busy = true;
  try {
    const eng = await checkEngine(s);
    if (eng.kind === 'none') return setState(false, `нет модели зрения: ${engineWhy || 'Ollama не отвечает'}`);
    // Раз в 30 секунд — все окна на экране: нет ли где-то сбоку банка или паролей.
    if (Date.now() - privateCheckedAt > 30000) {
      privateCheckedAt = Date.now();
      const wins = await senses.listWindows().catch(() => null);
      privateOnScreen = WIN ? !wins?.length || wins.some(senses.isPrivate) : false;
    }
    if (privateOnScreen) {
      restEye();
      return setState(false, 'на экране личное окно');
    }
    const key = fg ? `${fg.proc}|${fg.title}` : '';
    const sameWin = now && now.key === key;
    if (eng.kind === 'cloud') {
      const gap = Date.now() - lastCloudAt;
      if (gap < CLOUD_MIN_GAP_MS || (sameWin && gap < CLOUD_EVERY_MS)) return setState(true);
    }
    // В том же окне модель зовём только по делу: детектор заметил событие, идёт видео или игра
    // (тогда раз в 15 с), или давно не смотрели. Иначе хватает отпечатка, который сверяется раз в секунду.
    const since = Date.now() - lastLookAt;
    const game = inGame();
    if (sameWin) {
      const due = pending ? since >= (game ? 20000 : pending === 'картинка резко сменилась' ? EVENT_MIN_MS : SAME_WINDOW_MIN_MS)
        : moving() ? since >= (game ? 30000 : MOTION_EVERY_MS)
        : since >= SAME_WINDOW_MIN_MS;
      if (!due) return setState(true);
    }
    const display = displayForFg();
    const { sig } = await look(display, 0);
    const diff = frameDiff(sig, lastSig);
    if (sameWin && !pending && diff < 4 && since < SAME_FRAME_REFRESH_MS) return setState(true); // ничего не поменялось
    if (hooks.paused()) return; // пока снимали, вы начали разговор или взяли её мышкой
    const { jpeg } = await look(display, 1024);
    const title = fg ? `«${fg.title || fg.proc}» (${fg.proc})` : '';
    const event = sameWin ? pending : '';
    pending = '';
    let desc;
    if (eng.kind === 'local') {
      unloaded = false;
      // Тот же экран после события — покажем модели и прошлый кадр, чтобы она сказала, что поменялось.
      desc = await askLocal(eng.model, jpeg, title, '', event ? prevFrame(key) : null);
      keepFrame(key, jpeg);
      if (!desc) {
        badModels.add(eng.model); // модель молчит — берём следующую из скачанных
        engineCheckedAt = 0;
        console.warn('eyes: пустой ответ от', eng.model);
      }
    } else {
      lastCloudAt = Date.now();
      desc = await senses.describeBrief(s, nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64')));
    }
    lastSig = sig;
    lastLookAt = Date.now();
    if (!desc) return;
    remember(key, title, desc, event ? { event } : {});
    if (event) addEvent(`${event} в «${fg?.title || fg?.proc || 'окне'}»`);
    // Новая сцена — повод, чтобы в разговорном режиме она могла отозваться пораньше (как при смене окна).
    if (event === 'картинка резко сменилась') hooks.onChange(true);
    setState(true);
  } catch (err) {
    console.warn('eyes:', err?.message || err);
    engineCheckedAt = 0; // перепроверим, жива ли Ollama
    setState(false, 'не получилось посмотреть, пробую снова');
  } finally {
    busy = false;
  }
}

// ---------- наружу ----------

function init(h) {
  hooks = { ...hooks, ...h };
}

// Включить или выключить по настройкам (вызывается при запуске и при каждом сохранении настроек).
function sync() {
  const s = hooks.settings();
  const on = Boolean(s.seeEnabled && s.seeAlways);
  if (on && !timer) {
    startFg();
    timer = setInterval(tick, LOCAL_EVERY_MS);
    mediaTimer = setInterval(() => pollMedia().catch(() => {}), 20000);
    watchTimer = setInterval(watch, WATCH_MS);
    engineCheckedAt = 0;
    tick();
  } else if (!on && timer) {
    clearInterval(timer);
    clearInterval(mediaTimer);
    clearInterval(watchTimer);
    timer = mediaTimer = watchTimer = null;
    stopFg();
    unload();
    closeEye();
    eyeBroken = false;
    forget();
    engineWhy = '';
    startTriedAt = 0;
    setState(false, 'выключено');
  }
}

function forget() {
  fg = null;
  events = [];
  seen = [];
  now = null;
  lastSig = null;
  lastMedia = '';
  watchSig = null;
  frames = [];
  pending = '';
  motion = 0;
  still = 0;
}

function stop() {
  stopFg();
  unload();
  closeEye();
}

const hhmm = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s} с назад` : `${Math.round(s / 60)} мин назад`;
};

// Текст для системного промпта: что она видит прямо сейчас и что было недавно.
function contextText() {
  if (!timer) return '';
  const lines = [];
  if (!state.running) lines.push(`Постоянное зрение включено, но сейчас картинку ты не смотришь: ${state.reason || 'запускаешься'}. Если спросят про экран, честно скажи, что сейчас не видишь, и почему.`);
  else if (engine.kind === 'cloud') lines.push(`Ты видишь экран пользователя, но не постоянно: ${problem()}. Если спросят, честно так и скажи.`);
  else lines.push('Ты постоянно видишь экран пользователя (он сам это включил): глаза каждую секунду замечают перемены, а описание обновляется по событию.');
  if (fg) lines.push(`Активное окно сейчас: «${fg.title || fg.proc}» (${fg.proc})${fg.full ? ', во весь экран' : ''}.`);
  if (now) {
    lines.push(`${now.asked ? 'Ты только что посмотрела на экран под его слова' : state.running ? 'Что ты видишь' : 'Последнее, что ты видела'} (${ago(now.at)}): ${now.desc}`);
    if (state.running) lines.push(moving() ? 'На экране сейчас движение (идёт видео или игра).' : 'Экран сейчас спокоен.');
    if (engine.kind === 'local') lines.push('(Это описание от твоего быстрого зрения: оно может путать названия игр и мелкий текст. Заголовок окна точнее.)');
  }
  const before = seen.filter((e) => e !== now).slice(-4);
  if (before.length) lines.push('Раньше видела:', ...before.map((e) => `[${hhmm(e.at)}] ${e.title ? e.title + ': ' : ''}${e.desc}`));
  const ev = events.slice(-6);
  if (ev.length) lines.push('Что происходило:', ...ev.map((e) => `[${hhmm(e.at)}] ${e.text}`));
  lines.push(
    'Пользуйся этим естественно, как друг, который сидит рядом и видит тот же экран: можешь сослаться на то, чем он занят, ' +
      'но не пересказывай экран без повода и не комментируй переписку и личное. Если нужны мелкие подробности, посмотри внимательнее командой ЭКРАН.'
  );
  return lines.join('\n');
}

// Одна строка «что сейчас на экране» для того, чтобы заговорить первой.
function latestLine() {
  if (!now || Date.now() - now.at > 3 * 60 * 1000) return '';
  return `${now.title ? now.title + ' — ' : ''}${now.desc}`;
}

function status() {
  if (!timer) return { on: false, text: 'выключено' };
  const where =
    engine.kind === 'local'
      ? `своя модель ${engine.model} на видеокарте${engine.ms ? `, кадр за ${(engine.ms / 1000).toFixed(1)} с` : ''}`
      : engine.kind === 'cloud'
        ? 'облако (Ollama не найдена): раз в минуту и при смене окна'
        : 'нет модели зрения';
  return { on: true, running: state.running, text: state.running ? `следит каждую секунду, описывает по событию: ${where}` : `пауза: ${state.reason || '…'}`, engine: engine.kind, problem: problem() };
}

module.exports = { init, sync, stop, current: () => fg, latestAt: () => (timer && now ? now.at : 0), eyeDisplayFor, screenSources, look, fresh, forget, contextText, latestLine, status, signature, frameDiff, changedShare, checkEngine, askLocal, grab, ABOUT_SCREEN, LOCAL_MODELS };
