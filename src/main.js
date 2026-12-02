const { app, BrowserWindow, ipcMain, globalShortcut, Tray, Menu, nativeImage, session, screen, shell, powerMonitor, Notification, desktopCapturer, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const settingsStore = require('./settings');
const { ChatSession, listNvidiaModels } = require('./chat');
const stt = require('./stt');
const tts = require('./tts');
const { fixName, addressed } = require('./namefix');
const listen = require('./listen');
const memory = require('./memory');
const { memorizeLater } = require('./memorize');
const mascot = require('./mascot');
const pc = require('./pc');
const senses = require('./senses');
const eyes = require('./eyes');
const hearing = require('./hearing');
const updates = require('./updates');

// Размеры мини-окна: компактное и развёрнутое (с историей переписки).
const WIDTH = 380;
const HEIGHT_COMPACT = 230;
const HEIGHT_EXPANDED = 620;
const MARGIN = 16;

let win = null;
let tray = null;
let allHidden = false; // всё скрыто горячей клавишей или из трея: персонажа тоже не показываем
const chat = new ChatSession();

// Своя картинка пользователя (%APPDATA%\tasi\icon.png) важнее встроенной иконки.
function customIcon() {
  const p = path.join(app.getPath('userData'), 'icon.png');
  return fs.existsSync(p) ? p : null;
}

function appIcon() {
  return customIcon() || path.join(__dirname, 'icon.png');
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT_COMPACT,
    x: area.x + area.width - WIDTH - MARGIN,
    y: area.y + area.height - HEIGHT_COMPACT - MARGIN,
    title: 'Tasi',
    icon: appIcon(),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Чат прячут в трей, а «Всегда слушать» должно работать и тогда: без этого Chromium
      // притормаживает скрытое окно, и звук с микрофона перестаёт обрабатываться.
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => (win = null));
}

function showChat() {
  allHidden = false;
  if (!win) createWindow();
  win.show();
  win.focus();
  mascot.show();
}

function hideAll() {
  allHidden = true;
  win?.hide();
  mascot.hide();
}

// Ctrl+Shift+Space и трей: открытый чат прячем вместе с персонажем, иначе показываем оба.
function toggleWindow() {
  if (win && win.isVisible()) hideAll();
  else showChat();
}

// Сохранить настройки не из окна чата (меню персонажа, трей) и показать их в чате.
function saveSettings(patch) {
  const s = settingsStore.save(patch);
  applyCharacter(s);
  win?.webContents.send('settings:changed', settingsStore.publicView(s));
  return s;
}

function applyCharacter(s) {
  syncUpdates(s);
  mascot.apply(s, win?.getBounds());
  eyes.sync(); // «Смотреть постоянно» включили или выключили
  hearing.sync(); // «Слушать постоянно»
  if (tray) tray.setContextMenu(trayMenu());
}

// Меняем высоту, сохраняя нижний край окна на месте, и не выходим за экран.
function setExpanded(expanded) {
  if (!win) return;
  const b = win.getBounds();
  const h = expanded ? HEIGHT_EXPANDED : HEIGHT_COMPACT;
  const area = screen.getDisplayMatching(b).workArea;
  let y = b.y + b.height - h;
  y = Math.max(area.y, Math.min(y, area.y + area.height - h));
  win.setBounds({ x: b.x, y, width: WIDTH, height: h });
}

function createTray() {
  // Иконка трея: src/tray.png (16×16), для экранов с масштабом Electron сам возьмёт tray@2x.png.
  const custom = customIcon();
  const icon = custom
    ? nativeImage.createFromPath(custom).resize({ width: 16, height: 16, quality: 'best' })
    : nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  tray = new Tray(icon);
  tray.setToolTip(trayTip());
  tray.setContextMenu(trayMenu());
  tray.on('click', toggleWindow);
}

// В подсказке трея видно, смотрит ли и слушает ли компаньон.
function trayTip() {
  const s = settingsStore.load();
  const on = [s.seeEnabled && 'видит экран', s.hearEnabled && (s.hearAlways ? 'слушает звук компьютера постоянно' : 'слышит звук компьютера')].filter(Boolean);
  return on.length ? `Tasi: ${on.join(', ')}` : 'Tasi';
}

function trayMenu() {
  const s = settingsStore.load();
  tray?.setToolTip(trayTip());
  return Menu.buildFromTemplate([
    { label: 'Показать / скрыть (Ctrl+Shift+Space)', click: toggleWindow },
    {
      label: 'Персонаж на рабочем столе',
      type: 'checkbox',
      checked: settingsStore.load().characterEnabled !== false,
      click: (item) => {
        saveSettings({ characterEnabled: item.checked });
        if (item.checked) showChat();
      },
    },
    {
      // Когда чат скрыт, кнопки с ухом не видно: выключить микрофон можно отсюда.
      label: 'Всегда слушать (Ctrl+Shift+L в чате)',
      type: 'checkbox',
      checked: Boolean(settingsStore.load().alwaysListen),
      click: (item) => saveSettings({ alwaysListen: item.checked }),
    },
    // Глаза и уши здесь можно только выключить: включают их в настройках, где объяснено, что это значит.
    { label: 'Видеть экран', type: 'checkbox', checked: true, visible: Boolean(s.seeEnabled), click: () => saveSettings({ seeEnabled: false }) },
    { label: 'Слышать звук компьютера', type: 'checkbox', checked: true, visible: Boolean(s.hearEnabled), click: () => saveSettings({ hearEnabled: false }) },
    { type: 'separator' },
    { label: 'Выход', click: () => app.quit() },
  ]);
}

// Второй экземпляр не запускаем — просто показываем уже открытое окно.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) showChat();
  });
}

// Своя группа на панели задач Windows (иначе при запуске из исходников там значок Electron).
if (process.platform === 'win32') app.setAppUserModelId('com.tasi.companion');

app.whenReady().then(() => {
  // Разрешаем микрофон, а звук компьютера — только окну чата и только при включённом «Слышать звук компьютера».
  const hearAllowed = (wc) => Boolean(settingsStore.load().hearEnabled) && wc === win?.webContents;
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (permission === 'display-capture') return cb(hearAllowed(wc) || eyes.eyeDisplayFor(wc) != null);
    cb(permission === 'media' && (details.mediaTypes || []).every((t) => t === 'audio'));
  });
  // Звук компьютера (loopback, то, что играет в колонках). Видео Chromium требует вместе со звуком,
  // окно чата сразу его останавливает: картинку экрана так не снимаем.
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    const wc = req.frame && webContents.fromFrame(req.frame);
    // Невидимое окно постоянных глаз: только картинка нужного экрана, без звука.
    const eyeDisplay = eyes.eyeDisplayFor(wc);
    if (eyeDisplay != null) {
      return desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const src = sources.find((x) => String(x.display_id) === String(eyeDisplay)) || sources[0];
          cb(src ? { video: src } : {});
        })
        .catch(() => cb({}));
    }
    if (!hearAllowed(wc)) return cb({});
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => (sources[0] ? cb({ video: sources[0], audio: 'loopback' }) : cb({})))
      .catch(() => cb({}));
  });

  createWindow();
  try {
    createTray();
  } catch {
    // в некоторых окружениях Linux трей недоступен — это не критично
  }
  mascot.init({ showChat, hideAll, saveSettings, shouldShow: () => !allHidden });
  applyCharacter(settingsStore.load());
  globalShortcut.register('CommandOrControl+Shift+Space', toggleWindow);
  pc.initTimers(timerFired);

  // Загружаем голос и распознавание речи заранее, чтобы первый ответ не ждал.
  setTimeout(() => {
    const voice = settingsStore.load().voice || '';
    if (voice.startsWith('neural:')) tts.warmUp(voice.slice(7));
    stt.warmUp();
  }, 1500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Выход посреди распознавания речи роняет sherpa-onnx: сначала дожидаемся его (обычно 1–2 с).
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  listenWaiting = [];
  // Не ждём дольше 5 секунд, чтобы зависшее распознавание не мешало выйти.
  Promise.race([stt.idle(), new Promise((r) => setTimeout(r, 5000))]).then(() => app.quit());
});

app.on('will-quit', () => {
  eyes.stop();
  globalShortcut.unregisterAll();
  mascot.stopWatching();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC ----

ipcMain.handle('win:expand', (_e, expanded) => setExpanded(Boolean(expanded)));
ipcMain.handle('win:hide', () => win?.hide());
ipcMain.handle('win:quit', () => app.quit());

// Открываем во внешнем браузере только известные страницы получения ключей.
const KEY_PAGES = {
  nvidia: 'https://build.nvidia.com/settings/api-keys',
  claude: 'https://platform.claude.com/settings/keys',
  fish: 'https://fish.audio/',
};
ipcMain.handle('open:keyPage', (_e, which) => {
  if (KEY_PAGES[which]) shell.openExternal(KEY_PAGES[which]);
});

// Ссылки-источники, которые компаньон нашёл в интернете: открываем в браузере только их.
const webLinks = new Set();
ipcMain.handle('open:url', (_e, url) => {
  if (webLinks.has(url)) shell.openExternal(url);
});

ipcMain.handle('settings:get', () => settingsStore.publicView(settingsStore.load()));

ipcMain.handle('settings:save', (_e, next) => {
  const clean = { ...next };
  // пустое поле ключа означает «не менять»
  if (!clean.apiKey) delete clean.apiKey;
  if (!clean.nvidiaKey) delete clean.nvidiaKey;
  if (!clean.fishKey) delete clean.fishKey;
  const s = settingsStore.save(clean);
  applyCharacter(s);
  return settingsStore.publicView(s);
});

// Метка движения из ответа ((помахать)) — персонажу.
const bodyAction = (name) => mascot.send('char:act', name);

ipcMain.handle('chat:send', async (e, text) => {
  const s = settingsStore.load();
  if (s.memoryEnabled) s.memory = memory.promptBlock();
  s.body = mascot.bodyNote();
  if (s.seeEnabled && s.seeAlways) s.seenLog = eyes.contextText();
  if (hearing.isOn()) s.seenLog = [s.seenLog, hearing.contextText()].filter(Boolean).join('\n\n');
  const sender = e.sender;
  const res = await chat.send(
    s,
    String(text),
    (delta) => {
      if (!sender.isDestroyed()) sender.send('chat:delta', delta);
    },
    (ev) => {
      for (const src of ev.sources || []) if (/^https?:\/\//.test(src.url)) webLinks.add(src.url);
      if (!sender.isDestroyed()) sender.send('chat:web', ev);
    },
    bodyAction,
    (cmd, signal) => (senses.COMMANDS[cmd.kind] ? runSense(sender, s, cmd, signal) : runPc(sender, cmd, signal))
  );
  // Если пришлось сменить снятую с поддержки модель NVIDIA — запоминаем новую.
  if (res.modelChanged) {
    settingsStore.save({ nvidiaModel: res.modelChanged });
    s.nvidiaModel = res.modelChanged;
  }
  // В фоне обновляем память по этому обмену репликами.
  if (s.memoryEnabled && !res.aborted && res.text) {
    memorizeLater(s, String(text), res.text)
      .then(({ added, changed }) => {
        if (changed && !sender.isDestroyed()) sender.send('memory:changed', added);
      })
      .catch((err) => console.warn('memory:', err?.message || err));
  }
  return res;
});

// ---- Управление компьютером ----
// Действие из белого списка (src/pc.js). Интерфейс показывает строку «Запускаю: …» и, если нужно,
// карточку «Да / Нет». Ответ ждём не дольше двух минут, молчание — это «нет».
const confirms = new Map();
let confirmSeq = 0;

function askConfirm(sender, question, detail, signal) {
  if (sender.isDestroyed()) return Promise.resolve({ yes: false });
  const id = ++confirmSeq;
  return new Promise((resolve) => {
    const done = (answer) => {
      if (!confirms.has(id)) return;
      confirms.delete(id);
      clearTimeout(timer);
      if (!sender.isDestroyed()) sender.send('pc:confirmDone', id, Boolean(answer.yes));
      resolve(answer);
    };
    const timer = setTimeout(() => done({ yes: false }), 120000);
    signal?.addEventListener('abort', () => done({ yes: false }));
    confirms.set(id, done);
    // Карточку не прячем в трее: показываем чат, раз нужен ответ.
    if (win && !win.isVisible() && !allHidden) win.show();
    sender.send('pc:confirm', { id, question, detail: detail || '' });
  });
}

ipcMain.handle('pc:answer', (_e, id, yes, said) => {
  confirms.get(Number(id))?.({ yes: Boolean(yes), said: said ? String(said).slice(0, 300) : '' });
});

async function runPc(sender, cmd, signal) {
  const label = pc.COMMANDS[cmd.kind]?.label || cmd.kind;
  const send = (ev) => !sender.isDestroyed() && sender.send('chat:pc', { kind: cmd.kind, arg: cmd.arg, label, ...ev });
  send({ stage: 'start' });
  bodyAction('press'); // персонаж «нажимает кнопку», пока выполняет команду
  const r = await pc.run(cmd, { signal, confirm: (q, detail) => askConfirm(sender, q, detail, signal) });
  send({ stage: r.ok ? 'done' : r.declined ? 'declined' : 'fail', show: r.show || '', error: r.ok ? '' : r.text.split('.')[0] });
  return r;
}

// Глаза и уши: строка «Смотрю на экран…» в чате, как у действий на компьютере.
async function runSense(sender, s, cmd, signal) {
  const label = senses.COMMANDS[cmd.kind].label;
  const send = (ev) => !sender.isDestroyed() && sender.send('chat:pc', { kind: cmd.kind, arg: cmd.arg, label, ...ev });
  send({ stage: 'start' });
  const r = await senses.run(cmd, s, signal);
  send({ stage: r.ok ? 'done' : 'fail', show: r.show || '', error: r.ok ? '' : r.show || r.text.split('.')[0] });
  return r;
}

// Оповещение «Клод закончил»: новый PR или влитый PR на GitHub — звук, фраза вслух и пузырь.
function syncUpdates(s) {
  if (s.githubAlerts === false) updates.stop();
  else updates.start(prAlert);
}

function prAlert(ev) {
  const text = ev.kind === 'merged'
    ? `Обновление влито: ${ev.title}. Перезапусти меня, чтобы оно появилось.`
    : `Клод закончил, есть обновление: ${ev.title}`;
  if (!allHidden) showChat();
  bodyAction('wave');
  if (win && !win.webContents.isDestroyed()) win.webContents.send('gh:update', text);
}

// Сработал таймер или будильник: говорим в чате, вслух и уведомлением Windows.
function timerFired(t) {
  const what = t.kind === 'alarm' ? 'Будильник' : 'Таймер';
  const text = `${what}${t.text ? ': ' + t.text : t.kind === 'alarm' ? '! Время вставать' : '! Время вышло'}${t.late ? ' (сработал, пока я была выключена)' : ''}`;
  try {
    if (Notification.isSupported()) new Notification({ title: 'Tasi', body: text, icon: appIcon() }).show();
  } catch {
    // уведомления отключены — достаточно чата
  }
  if (!allHidden) showChat();
  bodyAction('wave');
  win?.webContents.send('pc:timer', text);
}

ipcMain.handle('memory:list', () => memory.list());
ipcMain.handle('memory:add', (_e, text) => {
  memory.add(String(text), { manual: true });
  return memory.list();
});
ipcMain.handle('memory:update', (_e, id, text) => memory.update(String(id), String(text)));
ipcMain.handle('memory:remove', (_e, id) => memory.remove(String(id)));
ipcMain.handle('memory:clear', () => memory.clear());

ipcMain.handle('fish:voices', (_e, key, query) =>
  tts.fishVoices(String(key || '') || settingsStore.load().fishKey, String(query || '').trim())
);

ipcMain.handle('nvidia:models', async (_e, key) => {
  const apiKey = key || settingsStore.load().nvidiaKey;
  if (!apiKey) throw new Error('Сначала вставьте ключ NVIDIA.');
  return listNvidiaModels(apiKey);
});

// Компаньон заговаривает первым (по таймеру тишины в интерфейсе). Только если пользователь
// сейчас за компьютером, окно не скрыто и режим это разрешает.
ipcMain.handle('chat:proactive', async (_e, streak) => {
  const s = settingsStore.load();
  const view = settingsStore.publicView(s);
  if (!view.ready || s.mode === 'quiet' || s.initiative === 'off') return null;
  if (!win || !win.isVisible()) return null;
  if (powerMonitor.getSystemIdleTime() > 120) return null; // человек отошёл
  if (s.memoryEnabled) s.memory = memory.promptBlock();
  try {
    s.body = mascot.bodyNote();
    // «Иногда комментировать самой»: только в разговорном режиме, в рабочем и тихом не отвлекаем.
    if (s.mode === 'chatty' && s.senseComments && (s.seeEnabled || s.hearEnabled)) {
      if (s.seeAlways) s.seenNow = eyes.latestLine();
      if (hearing.isOn()) s.heardNow = hearing.latestLine();
      s.seen = await senses.glance(s);
      if (!win?.webContents.isDestroyed()) win?.webContents.send('senses:glanced', ['ЭКРАН', 'ЗВУК'], false);
    }
    return await chat.proactive(s, Number(streak) || 0, bodyAction);
  } catch (err) {
    console.warn('proactive:', err?.message || err);
    return null;
  }
});

ipcMain.handle('chat:stop', () => chat.stop());
ipcMain.handle('chat:reset', () => chat.reset());

ipcMain.handle('stt:transcribe', async (_e, audio) => {
  const samples = audio instanceof Float32Array ? audio : new Float32Array(audio);
  return fixName(await stt.transcribe(samples), settingsStore.load().name);
});

// Пока человек говорит, заранее открываем соединения с ИИ и облачным голосом: TLS-рукопожатие
// (~0,3–1 с) тогда не попадает в задержку ответа. Не чаще раза в 3 с.
let warmedAt = 0;
function warmNetwork() {
  if (Date.now() - warmedAt < 3000) return;
  warmedAt = Date.now();
  const s = settingsStore.load();
  const urls = [s.provider === 'nvidia' ? 'https://integrate.api.nvidia.com/v1/models' : 'https://api.anthropic.com/v1/models'];
  if (s.voice === 'neural:fish') urls.push('https://api.fish.audio/v1/tts');
  for (const url of urls) fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) }).catch(() => {});
}

// ---- Голосовой ввод: «Всегда слушать» и кнопка микрофона ----
// Звук приходит кусками, src/listen.js решает, когда человек договорил. Пока длится пауза, фраза
// уже распознаётся (пробно), поэтому к концу паузы текст обычно готов и второй раз не нужен.
// Если фразы идут быстрее, чем распознаются (телевизор, разговор рядом), очередь не копим:
// ждут не больше двух последних, иначе ответ на «Таси, …» пришёл бы через минуты.
const MAX_WAITING = 2;
let listenWaiting = [];
let listenRunning = false;
let listenError = '';
let listenMic = false; // запись по кнопке микрофона: первая же фраза — это и есть сообщение

async function drainListen() {
  if (listenRunning) return;
  listenRunning = true;
  try {
    while (listenWaiting.length && !quitting) {
      const { sender, phrase, mic } = listenWaiting.shift();
      if (sender.isDestroyed()) continue;
      sender.send('listen:transcribing', true);
      try {
        const name = settingsStore.load().name;
        const raw = phrase.text != null ? phrase.text : await stt.transcribe(phrase.samples);
        const text = fixName(raw, name);
        if (!sender.isDestroyed() && (text || mic)) {
          const named = text && addressed(text, name);
          sender.send('listen:heard', { text: named || text, named: Boolean(named), startedAt: phrase.startedAt, mic });
        }
      } catch (err) {
        console.warn('listen:', err?.message || err);
        if (mic && !sender.isDestroyed()) sender.send('listen:heard', { text: '', mic, error: err?.message || String(err) });
      } finally {
        if (!sender.isDestroyed()) sender.send('listen:transcribing', false);
      }
    }
  } finally {
    listenRunning = false;
  }
}

function queuePhrases(sender, phrases) {
  if (!phrases.length) return;
  for (const phrase of phrases) listenWaiting.push({ sender, phrase, mic: listenMic });
  listenWaiting = listenWaiting.slice(-MAX_WAITING);
  if (listenMic) listen.reset(true); // по кнопке — одна фраза, остальное не слушаем
  drainListen();
}

ipcMain.on('listen:audio', (e, audio) => {
  const sender = e.sender;
  const samples = audio instanceof Float32Array ? audio : new Float32Array(audio);
  let res;
  try {
    res = listen.feed(samples);
  } catch (err) {
    const msg = err?.message || String(err);
    if (msg !== listenError && !sender.isDestroyed()) sender.send('listen:error', msg);
    listenError = msg;
    return;
  }
  if (res.speaking) warmNetwork(); // человек говорит — заранее открываем соединения с ИИ и голосом
  if (!sender.isDestroyed()) sender.send('listen:speech', res.speaking || res.holding); // пока ждём продолжения фразы — тоже «слышу»
  if (res.check) {
    const { id, samples: audioToCheck } = res.check;
    stt
      .transcribe(audioToCheck)
      .then((text) => listen.judge(id, text, settingsStore.load().name))
      .catch(() => {});
  }
  queuePhrases(sender, res.phrases);
});

// Сброс: компаньон договорил, режим выключили или поставили на паузу. Всё, что ждало
// распознавания, сказано до этого момента — отвечать на это уже поздно. mic — началась запись по кнопке.
ipcMain.on('listen:reset', (_e, mic) => {
  listenError = ''; // после перезапуска снова сообщим об ошибке, если она повторится
  listenWaiting = [];
  listenMic = Boolean(mic);
  listen.reset(listenMic);
});

// Кнопку микрофона нажали ещё раз: не ждём паузы, отдаём сказанное сразу.
ipcMain.on('listen:flush', (e) => {
  const sender = e.sender;
  let phrases = [];
  try {
    phrases = listen.flush();
  } catch (err) {
    console.warn('listen:', err?.message || err);
  }
  if (!phrases.length) {
    if (!sender.isDestroyed()) sender.send('listen:heard', { text: '', mic: true });
    return;
  }
  // Обычно фраза одна. Если частей несколько, склеиваем их и распознаём вместе.
  const one =
    phrases.length === 1
      ? phrases[0]
      : { samples: Float32Array.from(phrases.flatMap((p) => Array.from(p.samples))), startedAt: phrases[0].startedAt, text: null };
  queuePhrases(sender, [one]);
});

// ---- Постоянное зрение (src/eyes.js) ----
eyes.init({
  settings: () => settingsStore.load(),
  // Не смотрим, когда всё скрыто (Ctrl+Shift+Space) и когда человек давно не трогал компьютер.
  // Пока она отвечает или её держат мышкой, видеокарту не занимаем: ответ и движения важнее.
  paused: () =>
    allHidden ? 'всё скрыто'
    : powerMonitor.getSystemIdleTime() > 15 * 60 ? 'вы давно не трогали компьютер'
    : chat.abort ? 'отвечает вам'
    : mascot.handled() ? 'её держат мышкой'
    : '',
  // Сменилось приложение — значок мигнёт, а в разговорном режиме можно отозваться пораньше.
  onChange: (newApp) => win && !win.webContents.isDestroyed() && win.webContents.send('senses:glanced', ['ЭКРАН'], newApp),
  onState: (st) => win && !win.webContents.isDestroyed() && win.webContents.send('eyes:status', st),
});
ipcMain.handle('eyes:status', () => eyes.status());

// Звук компьютера из окна чата: держим последние полминуты в памяти (на диск не пишем).
ipcMain.on('ears:audio', (_e, audio) => {
  const samples = audio instanceof Float32Array ? audio : new Float32Array(audio);
  senses.feedAudio(samples);
  if (hearing.isOn()) hearing.feed(samples);
});
ipcMain.on('ears:reset', () => {
  senses.resetAudio();
  hearing.resetStream();
});

// ---- Постоянный слух (src/hearing.js) ----
hearing.init({
  settings: () => settingsStore.load(),
  // Пауза, когда всё скрыто и когда компьютер давно никто не трогал (фильм, забытый на ночь).
  // Порог большой: серию аниме смотрят, не трогая мышь.
  paused: () => (allHidden ? 'всё скрыто' : powerMonitor.getSystemIdleTime() > 2 * 60 * 60 ? 'вы давно не трогали компьютер' : ''),
  nowPlaying: () => senses.nowPlaying(),
  onState: (st) => win && !win.webContents.isDestroyed() && win.webContents.send('hearing:status', st),
  onHeard: () => win && !win.webContents.isDestroyed() && win.webContents.send('hearing:heard'),
});
ipcMain.handle('hearing:status', () => hearing.status());

ipcMain.handle('tts:voices', () => tts.availableVoices());

ipcMain.handle('tts:speak', async (_e, text, voiceId, rate) => {
  const { fishKey, fishVoice } = settingsStore.load();
  return tts.synthesize(String(text).slice(0, 2000), String(voiceId), rate, { fishKey, fishVoice });
});

// Озвучка потоком (Fish Audio): куски звука уходят в окно по мере прихода, 'tts:chunk' с номером запроса.
// Последнее сообщение — { done: true } и, если поток не получился, целый результат запасного голоса.
const ttsStreams = new Map(); // номер запроса → AbortController
ipcMain.on('tts:stream', async (e, reqId, text, voiceId, rate) => {
  const sender = e.sender;
  const send = (msg) => !sender.isDestroyed() && sender.send('tts:chunk', reqId, msg);
  const controller = new AbortController();
  ttsStreams.set(reqId, controller);
  try {
    const { fishKey, fishVoice } = settingsStore.load();
    const res = await tts.stream(
      String(text).slice(0, 2000),
      String(voiceId),
      rate,
      { fishKey, fishVoice },
      (samples, sampleRate) => send({ samples, sampleRate }),
      controller.signal
    );
    send({ ...res, done: true });
  } catch (err) {
    send({ error: err?.message || String(err), done: true });
  } finally {
    ttsStreams.delete(reqId);
  }
});
ipcMain.on('tts:cancel', (_e, reqId) => ttsStreams.get(reqId)?.abort());
