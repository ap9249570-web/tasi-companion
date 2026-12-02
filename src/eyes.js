// Постоянные глаза («Смотреть постоянно»).
// 1. Мгновенные события: фоновый PowerShell сообщает, какое окно сейчас активно (программа, заголовок
//    вкладки, во весь экран ли), а раз в 20 секунд — что играет в плеере Windows.
// 2. Картинка: каждые несколько секунд снимок экрана смотрит своя модель зрения на видеокарте
//    (Ollama, без интернета). Если кадр почти не изменился, модель не дёргаем. Нет Ollama — на подхвате
//    облако NVIDIA/Claude, но редко (раз в минуту и при смене окна).
// Снимки нигде не сохраняются, описания живут только в памяти. Банки, пароли и оплату не смотрим,
// в полноэкранных играх по умолчанию ставим на паузу и освобождаем видеопамять.
const { BrowserWindow, desktopCapturer, nativeImage, screen } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const senses = require('./senses');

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
const SAME_WINDOW_MIN_MS = 12000;
const KEEP_MS = 30 * 60 * 1000;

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
let state = { running: false, reason: '' };
let lastMedia = '';
let mediaTimer = null;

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
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(require('./pstypes').cacheTypes(script), 'utf16le').toString('base64')],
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
  try {
    const res = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const names = ((await res.json()).models || []).map((m) => m.name);
    const want = settings.eyesModel ? [settings.eyesModel, ...LOCAL_MODELS] : LOCAL_MODELS;
    const model = want.find((m) => !badModels.has(m) && (names.includes(m) || names.includes(`${m}:latest`)));
    if (model) {
      if (engine.kind !== 'local' || engine.model !== model) engine = { kind: 'local', model, ms: 0 };
      return engine;
    }
  } catch {
    // Ollama не установлена или не запущена
  }
  engine = { kind: senses.cloudReady(settings) ? 'cloud' : 'none', model: '', ms: 0 };
  return engine;
}

const PROMPT =
  'Это снимок экрана компьютера пользователя. В 2–3 предложениях по-русски скажи, чем он сейчас занят: какая программа или сайт, ' +
  'что именно открыто (название видео, игры, документа; если видео или игра — что происходит в кадре). Переписку не пересказывай. ' +
  'Маленькое окно чата и 3D-девушку с тёмно-синими волосами поверх окон не описывай: это сам компаньон. ' +
  'Названия видео, игр и сайтов бери из заголовка активного окна и текста на экране. Если название игры не видно, не угадывай его, ' +
  'напиши просто «какая-то игра» и что в ней происходит.';

async function askLocal(model, jpeg, title) {
  const t0 = Date.now();
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: '10m',
      think: false,
      options: { num_predict: 180, temperature: 0.2 },
      messages: [{ role: 'user', content: `${PROMPT}${title ? `\nАктивное окно: ${title}.` : ''}`, images: [jpeg] }],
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

// Отпечаток кадра 32×18 в оттенках серого: по нему видно, поменялось ли что-то на экране.
function signature(img) {
  const bmp = img.resize({ width: 32, height: 18 }).toBitmap(); // BGRA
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

// ---------- главный цикл ----------

function setState(running, reason = '') {
  if (state.running === running && state.reason === reason) return;
  state = { running, reason };
  hooks.onState(status());
}

async function tick() {
  if (busy) return;
  const s = hooks.settings();
  if (!s.seeEnabled || !s.seeAlways) return;
  const pause = hooks.paused();
  if (pause) {
    unload();
    restEye();
    return setState(false, pause);
  }
  if (fg && senses.isPrivate(fg)) {
    restEye();
    return setState(false, 'открыто личное окно');
  }
  if (fg && fg.full && !MEDIA_APPS.test(fg.proc) && !s.eyesInGames) {
    unload(); // видеокарта нужна игре
    restEye();
    return setState(false, 'игра во весь экран');
  }
  busy = true;
  try {
    const eng = await checkEngine(s);
    if (eng.kind === 'none') return setState(false, 'нет модели зрения');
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
    // Снимок экрана идёт в главном процессе, поэтому без нужды его не делаем: в том же окне ждём,
    // сначала берём крошечный кадр (почти бесплатно) и только если он изменился — полноразмерный.
    if (sameWin && Date.now() - lastLookAt < SAME_WINDOW_MIN_MS) return setState(true);
    const display = displayForFg();
    const { sig } = await look(display, 0);
    const diff = frameDiff(sig, lastSig);
    if (sameWin && diff < 4 && Date.now() - lastLookAt < SAME_FRAME_REFRESH_MS) return setState(true); // ничего не поменялось
    if (hooks.paused()) return; // пока снимали, вы начали разговор или взяли её мышкой
    const { jpeg } = await look(display, 1024);
    const title = fg ? `«${fg.title || fg.proc}» (${fg.proc})` : '';
    let desc;
    if (eng.kind === 'local') {
      unloaded = false;
      desc = await askLocal(eng.model, jpeg, title);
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
    now = { at: Date.now(), title, desc, key };
    const last = seen[seen.length - 1];
    if (last && last.key === key && Date.now() - last.at < 60000) seen[seen.length - 1] = now;
    else seen.push(now);
    seen = seen.filter((e) => Date.now() - e.at < KEEP_MS).slice(-8);
    setState(true);
  } catch (err) {
    console.warn('eyes:', err?.message || err);
    engineCheckedAt = 0; // перепроверим, жива ли Ollama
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
    engineCheckedAt = 0;
    tick();
  } else if (!on && timer) {
    clearInterval(timer);
    clearInterval(mediaTimer);
    timer = mediaTimer = null;
    stopFg();
    unload();
    closeEye();
    eyeBroken = false;
    forget();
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
  const lines = ['Ты постоянно видишь экран пользователя (он сам это включил): твои глаза обновляются каждые несколько секунд.'];
  if (fg) lines.push(`Активное окно сейчас: «${fg.title || fg.proc}» (${fg.proc})${fg.full ? ', во весь экран' : ''}.`);
  if (now) {
    lines.push(`Что ты видишь (${ago(now.at)}): ${now.desc}`);
    if (engine.kind === 'local') lines.push('(Это описание от твоего быстрого зрения: оно может путать названия игр и мелкий текст. Заголовок окна точнее.)');
  }
  else if (state.reason) lines.push(`Картинку сейчас не смотришь: ${state.reason}.`);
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
  return { on: true, running: state.running, text: state.running ? `смотрит: ${where}` : `пауза: ${state.reason || '…'}`, engine: engine.kind };
}

module.exports = { init, sync, stop, eyeDisplayFor, look, forget, contextText, latestLine, status, signature, frameDiff, checkEngine, askLocal, grab, LOCAL_MODELS };
