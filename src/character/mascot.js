// Окно 3D-персонажа: прозрачное, поверх всех окон, без значка на панели задач.
// Где стоять и куда идти, решает само окно (src/character), здесь только окно, мышь и меню.
const { BrowserWindow, screen, ipcMain, Menu, powerMonitor } = require('electron');
const path = require('path');
const winwatch = require('../senses/winwatch');
const clicks = require('../senses/clicks');

const PRESETS = [
  [300, 'Маленькая'],
  [400, 'Средняя'],
  [520, 'Большая'],
];
const LOOKS = [
  ['shino', 'Шино'],
  ['vita', 'Вита'],
  ['neko', 'Нэко (кошкодевочка)'],
  ['neko2', 'Мия (кошкодевочка)'],
  ['classic', 'Прежняя Таси'],
];
const RATIO = 0.6; // ширина окна от высоты: хватает места для взмаха рукой

let win = null;
let cursorTimer = null;
let settings = {};
let hooks = {}; // showChat, hideAll, saveSettings — передаёт main.js
let saveTimer = null;
let idle = 0;
// Что сейчас с телом персонажа и что с ним недавно было — для ИИ, чтобы она знала о своём теле.
let body = null; // { act, perch, petting, dragging, air, height }
const bodyEvents = []; // { kind, at, sec }

const EVENT_TEXT = {
  pet: (e) => `тебя гладили по голове${e.sec ? ` (${Math.round(e.sec)} с)` : ''}`,
  picked: () => 'тебя взяли курсором и понесли',
  thrown: () => 'тебя подбросили курсором',
  dropped: () => 'тебя перенесли и отпустили',
  landed: () => 'ты упала и приземлилась',
  jumped: () => 'ты запрыгнула на окно',
  hopdown: () => 'ты спрыгнула с окна',
  slept: () => 'ты заснула',
  woke: () => 'ты проснулась',
  clicked: () => 'на тебя кликнули',
  startled: () => 'ты вздрогнула: мышь вдруг резко дёрнулась',
  resized: (e) => `тебя сделали ${e.bigger ? 'больше' : 'меньше'}`,
  hidden: () => 'ты спряталась, потому что игра или видео было во весь экран',
};

function ago(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} с назад`;
  return `${Math.round(s / 60)} мин назад`;
}

function bodyEvent(kind, extra = {}) {
  bodyEvents.push({ kind, at: Date.now(), ...extra });
  while (bodyEvents.length > 12) bodyEvents.shift();
}

function bodyNote() {
  if (!win) return 'Сейчас тебя убрали с рабочего стола (персонаж выключен), тела на экране не видно.';
  const lines = [];
  const b = body || {};
  let now = 'стоишь на панели задач';
  if (fsHidden) now = 'спряталась, пока открыта игра или видео во весь экран';
  else if (!win.isVisible()) now = 'скрыта (пользователь спрятал окна)';
  else if (b.dragging) now = 'висишь на курсоре: тебя держат и несут';
  else if (b.air) now = 'летишь по воздуху';
  else if (b.act === 'sleep') now = `спишь, сидя на краю ${b.perch ? 'окна' : 'панели задач'}`;
  else if (b.act === 'sit') now = `сидишь на краю ${b.perch ? 'окна' : 'панели задач'}, ноги свисают вниз`;
  else if (b.act === 'walk') now = `идёшь${b.perch ? ' по верхнему краю окна' : ' по панели задач'}`;
  else if (b.perch) now = 'стоишь на верхнем краю окна';
  lines.push(`Сейчас ты ${now}.`);
  if (b.petting) lines.push('Прямо сейчас тебя гладят по голове.');
  if (b.height) lines.push(`Твой рост на экране — ${b.height} точек (от 200 до 720).`);
  const recent = bodyEvents.filter((e) => Date.now() - e.at < 10 * 60 * 1000).slice(-6);
  if (recent.length) lines.push(`Недавно: ${recent.map((e) => `${EVENT_TEXT[e.kind]?.(e) || e.kind} (${ago(Date.now() - e.at)})`).join('; ')}.`);
  return lines.join('\n');
}

let fsHidden = false; // спрятана, пока открыта игра или видео во весь экран
let activeWin = null;

// Активное окно Windows: персонаж может на нём сидеть и ехать вместе с ним.
// Во весь экран (игра, фильм) — прячется, чтобы не мешать, и возвращается потом.
let lastGeo = '';
function onActiveWindow(info) {
  // Заголовок окна меняется часто (вкладки браузера), а персонажу важны только место и размер окна.
  const geo = info ? JSON.stringify([info.id, info.x, info.y, info.w, info.h, info.min, info.max, info.full]) : 'null';
  if (geo === lastGeo) return;
  lastGeo = geo;
  activeWin = info;
  const full = Boolean(info?.full);
  if (full && !fsHidden && win?.isVisible()) {
    fsHidden = true;
    win.hide();
    bodyEvent('hidden');
  } else if (!full && fsHidden) {
    fsHidden = false;
    if (win && hooks.shouldShow?.()) win.showInactive();
  }
  send('char:window', info);
}
function watchWindows() {
  if (win && settings.characterWindows !== false) winwatch.watch('mascot', onActiveWindow);
  else {
    winwatch.unwatch('mascot');
    lastGeo = '';
    activeWin = null;
    send('char:window', null);
    if (fsHidden && win && hooks.shouldShow?.()) win.showInactive();
    fsHidden = false;
  }
}

function size(s) {
  const height = s.characterHeight || 400;
  return { width: Math.round(height * RATIO), height };
}

// Новый размер, ноги остаются на месте.
function resize(height) {
  const { width } = size({ characterHeight: height });
  const b = win.getBounds();
  win.setBounds({ x: Math.round(b.x + (b.width - width) / 2), y: b.y + b.height - height, width, height });
}

function areaAt(x, y) {
  return screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
}

function config() {
  const bounds = win.getBounds();
  return {
    mode: settings.mode,
    walk: settings.characterWalk !== false,
    model: settings.characterModel || 'shino',
    bounds,
    area: areaAt(bounds.x + bounds.width / 2, bounds.y + bounds.height),
  };
}

// Страховка: если окно оказалось за пределами экранов (бросок, отключили монитор, сменили
// разрешение), ставим её на панель задач ближайшего экрана. Рисовать окно за экраном Windows
// перестаёт, поэтому само окно вернуться не сможет — проверяем отсюда.
function rescue() {
  if (!win || !win.isVisible()) return;
  const b = win.getBounds();
  // Мышь над окном — её держат и тащат, не мешаем.
  const m = screen.getCursorScreenPoint();
  if (m.x >= b.x && m.x < b.x + b.width && m.y >= b.y && m.y < b.y + b.height) return;
  const cx = b.x + b.width / 2;
  const area = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(b.y + b.height / 2) }).workArea;
  const seen =
    cx >= area.x && cx <= area.x + area.width && b.y + b.height * 0.6 >= area.y && b.y + b.height * 0.4 <= area.y + area.height;
  if (seen) return;
  const x = Math.round(Math.min(Math.max(b.x, area.x), area.x + area.width - b.width));
  win.setBounds({ x, y: area.y + area.height - b.height, width: b.width, height: b.height });
  send('char:config', { ...config(), rescued: true });
}

function create(near) {
  const { width, height } = size(settings);
  const area = screen.getPrimaryDisplay().workArea;
  // Встаёт слева от окна чата, на панель задач.
  const x = near ? near.x - width + 30 : area.x + area.width - width - 420;
  win = new BrowserWindow({
    width,
    height,
    x: Math.max(area.x, x),
    y: area.y + area.height - height,
    title: 'Tasi',
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false, // клик по персонажу не отнимает фокус у других программ
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => hooks.shouldShow?.() && win?.showInactive());
  win.on('closed', () => {
    win = null;
    winwatch.unwatch('mascot');
    lastGeo = '';
    clicks.stop();
    clearInterval(cursorTimer);
    cursorTimer = null;
  });
  // Положение мыши — чтобы следить за ней глазами и не терять её при перетаскивании.
  // Раз в секунду ещё и сколько человек не трогал компьютер: тогда она садится и засыпает.
  let tick = 0;
  cursorTimer = setInterval(() => {
    if (!win || !win.isVisible()) return;
    if (tick++ % 30 === 0) idle = powerMonitor.getSystemIdleTime();
    win.webContents.send('char:cursor', { ...screen.getCursorScreenPoint(), idle });
  }, 33);
  clicks.start(onClick);
}

// Клик где-то на экране — она оглядывается туда. Клики по самому Tasi (персонаж, чат) не считаем:
// на них у персонажа свои реакции.
function onClick() {
  if (!win || !win.isVisible()) return;
  const p = screen.getCursorScreenPoint();
  const ours = BrowserWindow.getAllWindows().some((w) => {
    if (!w.isVisible()) return false;
    const b = w.getBounds();
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  });
  if (!ours) send('char:click', p);
}

function destroy() {
  if (win) win.destroy();
  win = null;
}

// Применить настройки: включить, выключить, поменять размер или режим.
function apply(next, near) {
  settings = next;
  if (next.characterEnabled === false) return destroy();
  if (!win) {
    create(near);
    return watchWindows();
  }
  watchWindows();
  if (win.getBounds().height !== size(next).height) resize(size(next).height);
  win.webContents.send('char:config', config());
}

const isVisible = () => Boolean(win && win.isVisible());
const show = () => win && !fsHidden && !win.isVisible() && win.showInactive();
const hide = () => win && win.hide();
const send = (channel, value) => win && !win.isDestroyed() && win.webContents.send(channel, value);

function menu() {
  if (!win) return;
  const sizeItem = ([height, label]) => ({
    label,
    type: 'radio',
    checked: settings.characterHeight === height,
    click: () => hooks.saveSettings({ characterHeight: height }),
  });
  Menu.buildFromTemplate([
    { label: 'Открыть чат', click: () => hooks.showChat() },
    {
      label: 'Залезать на окна',
      type: 'checkbox',
      checked: settings.characterWindows !== false,
      click: (item) => hooks.saveSettings({ characterWindows: item.checked }),
    },
    {
      label: 'Гулять по экрану',
      type: 'checkbox',
      checked: settings.characterWalk !== false,
      click: (item) => hooks.saveSettings({ characterWalk: item.checked }),
    },
    { label: 'Размер (или колесо мыши над ней)', submenu: PRESETS.map(sizeItem) },
    {
      label: 'Внешность',
      submenu: LOOKS.map(([id, label]) => ({
        label,
        type: 'radio',
        checked: (settings.characterModel || 'shino') === id,
        click: () => hooks.saveSettings({ characterModel: id }),
      })),
    },
    { type: 'separator' },
    { label: 'Убрать с рабочего стола', click: () => hooks.saveSettings({ characterEnabled: false }) },
    { label: 'Скрыть всё (Ctrl+Shift+Space)', click: () => hooks.hideAll() },
  ]).popup({ window: win });
}

function init(h) {
  hooks = h;
  ipcMain.handle('char:config', () => (win ? config() : null));
  ipcMain.handle('char:window', () => activeWin);
  ipcMain.handle('char:area', (_e, x, y) => areaAt(Number(x) || 0, Number(y) || 0));
  ipcMain.on('char:move', (_e, x, y) => {
    if (!win) return;
    const { width, height } = size(settings);
    // setBounds, а не setPosition: на экранах с масштабом 125% setPosition понемногу меняет размер окна.
    win.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
  });
  // Колесо мыши над персонажем: меняем размер сразу, а сохраняем, когда колесо остановится.
  ipcMain.on('char:resize', (_e, h) => {
    if (!win) return;
    const height = Math.round(Math.min(720, Math.max(200, Number(h) || 400)));
    settings = { ...settings, characterHeight: height };
    resize(height);
    send('char:config', config());
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => hooks.saveSettings({ characterHeight: height }), 600);
  });
  ipcMain.on('char:ignore', (_e, v) => win?.setIgnoreMouseEvents(Boolean(v), { forward: true }));
  ipcMain.on('char:open', () => hooks.showChat());
  ipcMain.on('char:body', (_e, m) => {
    if (m?.state && typeof m.state === 'object') body = m.state;
    if (m?.event && EVENT_TEXT[m.event.kind]) bodyEvent(m.event.kind, { sec: Number(m.event.sec) || 0, bigger: Boolean(m.event.bigger) });
    // Клик по ней во время предупреждения «сейчас закрою вкладку» — отмена (src/pc/focus.js).
    if (m?.event?.kind === 'clicked') hooks.onClicked?.();
  });
  ipcMain.on('char:menu', menu);
  // Состояние и голос приходят из окна чата и передаются персонажу.
  ipcMain.on('char:state', (_e, s) => send('char:state', s));
  ipcMain.on('char:say', (_e, s) => send('char:say', s));
  const recheck = () => {
    rescue();
    if (win) send('char:config', config());
  };
  screen.on('display-metrics-changed', recheck);
  screen.on('display-removed', recheck);
  setInterval(rescue, 1500);
}

// Её сейчас держат мышкой или она летит: в это время ничего тяжёлого не делаем, чтобы не дёргалась.
const handled = () => Boolean(body && (body.dragging || body.air || body.petting));

module.exports = { init, apply, show, hide, isVisible, send, bodyNote, handled, stopWatching: () => winwatch.stop() };
