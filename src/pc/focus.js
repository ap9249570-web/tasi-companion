// Строгий режим: Таси попросила заняться делом, а человек полез в YouTube.
// Работает, только если включены «Хозяйничать на компьютере» и «Строгий режим» и есть задача ([[ФОКУС: …]]).
// Сначала предупреждает в своём характере, с отсчётом ~10 с и анимацией (подходит к окну, качает головой).
// Отменить: «стоп» (словом или голосом), клик по ней, кнопка в чате или просто вернуться к делу.
// Сворачивает окно или закрывает вкладку; закрыть может только браузер, и никогда — окно с несохранённой работой.
const { screen } = require('electron');
const winwatch = require('../senses/winwatch');
const play = require('./pcplay');

const COUNTDOWN = 10; // секунд на «одумайся»
const GRACE_MS = 3000; // мельком переключился — не считается
const SNOOZE_MS = 10 * 60 * 1000; // после «стоп» не пристаёт 10 минут
const WINDOW_SNOOZE_MS = 3 * 60 * 1000; // в это окно после отмены не пристаёт 3 минуты

// [что показать, по заголовку вкладки браузера]
const SITES = [
  ['YouTube', /youtube|ютуб/i],
  ['Twitch', /twitch/i],
  ['TikTok', /tiktok|тикток/i],
  ['ВКонтакте', /вконтакте|vk\.com|\bvk\b/i],
  ['Reddit', /reddit/i],
  ['Instagram', /instagram|инстаграм/i],
  ['Twitter', /twitter|\bx\.com\b/i],
  ['Netflix', /netflix/i],
  ['Кинопоиск', /кинопоиск|kinopoisk/i],
  ['аниме', /anime|аниме|crunchyroll|jut\.?su|shikimori|animego|anilibria/i],
  ['Пикабу', /pikabu|пикабу/i],
  ['Rutube', /rutube/i],
  ['9GAG', /9gag/i],
];
// [что показать, по имени процесса] — это не браузеры: их только сворачиваем.
const APPS = [
  ['Discord', /^discord/i],
  ['Telegram', /^telegram/i],
  ['Steam', /^steam(webhelper)?$/i],
];

let hooks = {
  warn: () => {}, // { id, text, seconds, action, title }
  done: () => {}, // { id, outcome: 'done' | 'cancelled' | 'failed', text }
  info: () => {}, // текст от неё в чат (время фокуса вышло)
  body: () => {}, // { phase: 'warn' | 'act' | 'cancel', x, y, sec, happy }
  settings: () => ({}),
};

let task = null; // { text, until }
let pending = null; // предупреждение с отсчётом
let candidate = null; // { info, timer } — отвлечение замечено, ждём GRACE_MS
let snoozeUntil = 0;
const windowSnooze = new Map(); // hwnd → до какого времени
let seq = 0;
let expireTimer = null;
const recent = []; // { at, text } — для подсказки модели: что она сама сделала

function init(h) {
  hooks = { ...hooks, ...h };
}

function active(s = hooks.settings()) {
  return Boolean(task && task.until > Date.now() && play.allowed(s, 'pcStrict'));
}

// Включить или выключить слежку под текущие настройки.
function sync() {
  if (task && !play.allowed(hooks.settings(), 'pcStrict')) {
    task = null;
    clearTimeout(expireTimer);
  }
  if (active()) winwatch.watch('focus', onForeground);
  else {
    winwatch.unwatch('focus');
    dropCandidate();
    if (pending) cancel('off');
  }
}

function setTask(text, minutes) {
  clearTask();
  task = { text: String(text || 'дело').trim().slice(0, 120) || 'дело', until: Date.now() + minutes * 60000 };
  snoozeUntil = 0;
  windowSnooze.clear();
  clearTimeout(expireTimer);
  expireTimer = setTimeout(() => {
    const t = task;
    clearTask();
    if (t) hooks.info(`Время на «${t.text}» вышло, больше не слежу. Ты молодец!`);
  }, minutes * 60000);
  sync();
  // Уже сидит в YouTube, когда договорились, — проверяем сразу.
  const now = winwatch.latest?.();
  if (now) onForeground(now);
  return task;
}

function clearTask() {
  const had = Boolean(task);
  task = null;
  clearTimeout(expireTimer);
  sync();
  return had;
}

// Чем отвлёкся (или null). Если задача сама про это («лекция на YouTube») — не отвлечение.
function distraction(info) {
  if (!info || !info.id) return null;
  const browser = play.isBrowser(info);
  let label = null;
  if (browser) label = SITES.find(([, re]) => re.test(info.title))?.[0];
  else label = APPS.find(([, re]) => re.test(info.proc))?.[0];
  if (!label) return null;
  const all = [...SITES, ...APPS].find(([l]) => l === label);
  if (task && (all[1].test(task.text) || task.text.toLowerCase().includes(label.toLowerCase()))) return null;
  return { label, browser };
}

// Что сделать: вкладку закрыть лучше, чем свернуть, а свернуть лучше, чем закрыть браузер.
// Не браузер — только свернуть. Несохранённое — ничего не закрываем.
function chooseAction(info, d, s) {
  const risky = play.unsaved(info.title);
  if (d.browser && play.allowed(s, 'pcCloseTab') && !risky) return 'tab';
  if (play.allowed(s, 'pcMinimize')) return 'min';
  if (d.browser && play.allowed(s, 'pcCloseWindow') && !risky) return 'close';
  return 'none';
}

const ACTION = {
  tab: ['закрою эту вкладку', 'Закрываю вкладку'],
  min: ['сверну окно', 'Сворачиваю окно'],
  close: ['закрою браузер', 'Закрываю браузер'],
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function warnText(label, action) {
  const t = task.text;
  if (action === 'none') {
    return pick([
      `Эй, ${label}? Мы же договорились: ${t}. Давай вернёмся к делу.`,
      `Так-так, ${label} вместо «${t}»? Я всё вижу. Возвращайся!`,
    ]);
  }
  const a = ACTION[action][0];
  return pick([
    `Эй! Мы же договорились: ${t}. ${label} подождёт. Через ${COUNTDOWN} секунд ${a}, скажи «стоп», если это по делу.`,
    `Так-так, это что, ${label}? А как же «${t}»? Считаю до ${COUNTDOWN}, потом ${a}. «Стоп» — если правда надо.`,
    `Попался! ${label} вместо «${t}». ${COUNTDOWN} секунд, и ${a}. Скажи «стоп» или кликни по мне, если я не права.`,
  ]);
}

function onForeground(info) {
  if (pending) {
    // Ушёл с этого окна или вкладка уже не та — значит, одумался.
    if (!info || info.id !== pending.info.id || info.pid !== pending.info.pid || info.title !== pending.info.title || !distraction(info)) cancel('switched');
    else pending.info = info;
    return;
  }
  if (!active()) return;
  const d = distraction(info);
  if (!d) return dropCandidate();
  if (candidate?.info.id === info.id) {
    candidate.info = info;
    return;
  }
  dropCandidate();
  if (Date.now() < snoozeUntil || (windowSnooze.get(info.id) || 0) > Date.now()) return;
  candidate = { info, timer: setTimeout(() => confirmCandidate(), GRACE_MS) };
}

function dropCandidate() {
  if (candidate) clearTimeout(candidate.timer);
  candidate = null;
}

function confirmCandidate() {
  const c = candidate;
  candidate = null;
  if (!c || pending || !active()) return;
  const now = winwatch.latest?.() || c.info;
  if (now.id !== c.info.id) return;
  const d = distraction(now);
  if (!d) return;
  warn(now, d);
}

// Начать предупреждение. Вынесено отдельно, чтобы самопроверка могла вызвать его напрямую.
function warn(info, d = distraction(info)) {
  if (!d || pending || !active()) return null;
  const s = hooks.settings();
  const action = chooseAction(info, d, s);
  const id = ++seq;
  const text = warnText(d.label, action);
  pending = { id, info, action, label: d.label, timer: null };
  hooks.warn({ id, text, seconds: action === 'none' ? 0 : COUNTDOWN, action, actionLabel: ACTION[action]?.[1] || '', title: info.title });
  hooks.body({ phase: 'warn', x: info.x + info.w / 2, y: info.y + 40, sec: COUNTDOWN + 3 });
  if (action === 'none') {
    // Только пожурила: действовать не разрешено. Окно не трогаем и какое-то время не пристаём.
    windowSnooze.set(info.id, Date.now() + WINDOW_SNOOZE_MS);
    pending = null;
    remember(`пожурила за ${d.label} (действовать не разрешено)`);
    return id;
  }
  pending.timer = setTimeout(() => execute(id), COUNTDOWN * 1000);
  return id;
}

// reason: stop (сказал «стоп» или кнопка) | click (клик по ней) | switched (вернулся к делу) | off (выключили)
function cancel(reason = 'stop') {
  if (!pending) return false;
  const p = pending;
  pending = null;
  clearTimeout(p.timer);
  if (reason === 'stop' || reason === 'click') snoozeUntil = Date.now() + SNOOZE_MS;
  windowSnooze.set(p.info.id, Date.now() + WINDOW_SNOOZE_MS);
  const text = {
    stop: pick(['Ладно-ладно, не трогаю. Но я за тобой слежу.', 'Хорошо, раз по делу. Десять минут не пристаю.']),
    click: pick(['Ой! Хорошо-хорошо, не буду.', 'Поняла, поняла, убираю руки.']),
    switched: pick(['Вот и умничка, возвращаемся к делу.', 'Так-то лучше!']),
    off: 'Ладно, не слежу.',
  }[reason];
  hooks.done({ id: p.id, outcome: 'cancelled', reason, text });
  hooks.body({ phase: 'cancel', happy: reason === 'switched' });
  remember(`предупредила про ${p.label}, но ${reason === 'switched' ? 'пользователь сам вернулся к делу' : 'пользователь отменил'}`);
  return true;
}

async function execute(id) {
  const p = pending;
  if (!p || p.id !== id) return;
  pending = null;
  const s = hooks.settings();
  // Перед действием всё проверяем заново: разрешения, то же ли окно на виду, не появилось ли несохранённое.
  const now = winwatch.latest?.();
  const fresh = now && now.id === p.info.id && now.pid === p.info.pid && now.title === p.info.title ? now : null;
  const d = distraction(fresh);
  const action = p.action;
  if (!d || !active(s) || chooseAction(fresh, d, s) !== action) {
    hooks.done({ id, outcome: 'cancelled', reason: 'switched', text: 'Ладно, вижу, ты уже не там.' });
    hooks.body({ phase: 'cancel', happy: true });
    return;
  }
  let r;
  try {
    // Края окна в точках экрана: персонаж подлетит и нажмёт рукой (src/pc/desk.js).
    const b = screen.dipToScreenRect(null, { x: fresh.x, y: fresh.y, width: fresh.w, height: fresh.h });
    const rect = [b.x, b.y, b.x + b.width, b.y + b.height];
    r = await play.actOn({ h: fresh.id, pid: fresh.pid, title: fresh.title, r: rect }, action, { foreground: true });
  } catch (err) {
    r = err?.message || 'error';
  }
  windowSnooze.set(fresh.id, Date.now() + 30000);
  if (r !== 'ok') {
    hooks.done({ id, outcome: 'failed', text: `Хотела ${ACTION[action][0]}, но не вышло. Ладно, просто вернись к делу, хорошо?` });
    return;
  }
  const title = fresh.title;
  const how = {
    tab: `Закрыла вкладку «${title}». Вернуть: Ctrl+Shift+T в браузере или скажи «верни как было».`,
    min: `Свернула «${title}». Вернуть: щёлкни по нему на панели задач или скажи «верни как было».`,
    close: `Закрыла браузер. Вернуть вкладки: открой браузер и нажми Ctrl+Shift+T.`,
  }[action];
  if (action !== 'close') play.pushUndo({ kind: 'window', what: action, h: fresh.id, pid: fresh.pid, title });
  remember(`${{ tab: 'закрыла вкладку', min: 'свернула окно', close: 'закрыла браузер' }[action]} «${title}», потому что пользователь отвлёкся от «${task?.text || 'дела'}»`);
  hooks.done({ id, outcome: 'done', action, text: `${pick(['Всё, ', 'Бац! ', 'Готово. '])}${how} А теперь — ${task?.text || 'за дело'}!` });
}

function remember(text) {
  recent.push({ at: Date.now(), text });
  while (recent.length > 5) recent.shift();
}

// Для подсказки модели: идёт ли слежка и что она недавно сделала сама.
function note() {
  const lines = [];
  if (task && task.until > Date.now()) {
    const left = Math.round((task.until - Date.now()) / 60000);
    lines.push(`Сейчас включён строгий режим: ты следишь, чтобы пользователь занимался «${task.text}» (ещё ${left} мин).`);
  }
  const fresh = recent.filter((e) => Date.now() - e.at < 30 * 60 * 1000);
  if (fresh.length) {
    lines.push(`Недавно ты сама (через приложение): ${fresh.map((e) => `${e.text} (${Math.round((Date.now() - e.at) / 60000)} мин назад)`).join('; ')}.`);
  }
  return lines.join(' ');
}

const state = () => ({ task, pending: pending ? { id: pending.id, action: pending.action, hwnd: pending.info.id } : null });

module.exports = { init, sync, setTask, clearTask, cancel, warn, onForeground, distraction, chooseAction, note, state, COUNTDOWN };
