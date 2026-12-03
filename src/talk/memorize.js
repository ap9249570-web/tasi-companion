// После каждого обмена репликами просим ИИ выделить из слов пользователя важные факты
// и обновить память. Работает в фоне и не мешает разговору.
const memory = require('./memory');
const { complete } = require('./chat');

const SYSTEM = [
  'Ты модуль долговременной памяти ИИ-компаньона. Тебе дают список того, что уже сохранено о пользователе, ' +
    'и последний обмен репликами. Реши, что нужно добавить, исправить или удалить в памяти.',
  'Сохраняй только устойчивые и полезные в будущем сведения о самом пользователе: имя и как к нему обращаться, ' +
    'возраст, учёба или работа, город, интересы и увлечения, любимое и нелюбимое, привычки и режим дня, ' +
    'близкие люди и питомцы, цели и планы (с датой, если она названа), пожелания к тому, как с ним общаться, ' +
    'а также друзья и как они записаны в мессенджерах: ники в Telegram и Discord, имя в контактах, номер телефона друга ' +
    '(например «Макс — в Discord ник Sunshyne», «Номер Макса: +44…»).',
  'Не сохраняй: сиюминутное («я устал», «сейчас ем»), общие вопросы и темы разговора, сведения о компаньоне, ' +
    'догадки, а также пароли, номера карт и документов (номера телефонов друзей можно). Бери факты только из слов пользователя, ' +
    'а не из ответа компаньона. Если пользователь прямо просит что-то запомнить — сохрани.',
  'Каждый факт — одно короткое предложение по-русски от третьего лица, например «Пользователя зовут Артём», ' +
    '«Учится на 2 курсе, на программиста», «Не любит, когда отвечают длинно».',
  'Если новое сведение уточняет или противоречит сохранённому — исправь тот пункт (update), а не добавляй новый. ' +
    'Если пользователь просит что-то забыть — удали (remove). Не добавляй то, что уже есть.',
  'Ответь ТОЛЬКО JSON без пояснений: {"add": ["..."], "update": [{"n": 1, "text": "..."}], "remove": [2]}. ' +
    'n — номер пункта из списка сохранённого. Если менять ничего не нужно, ответь {"add": [], "update": [], "remove": []}.',
].join('\n\n');

function parseJson(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

// Похоже на секрет — такое не храним, даже если модель решила иначе.
const SECRET = /парол|password|\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b|cvv|nvapi-|sk-ant-|паспорт\D*\d/i;

// Возвращает { added: [тексты], changed: boolean }.
async function memorize(settings, userText, botText) {
  const user = String(userText || '').trim();
  if (user.length < 4) return { added: [], changed: false };
  const items = memory.list();
  const known = items.length ? items.map((m, i) => `${i + 1}. ${m.text}`).join('\n') : '(пока ничего)';
  const prompt =
    `Сохранено о пользователе:\n${known}\n\n` +
    `Пользователь сказал: «${user.slice(0, 2000)}»\n` +
    `Компаньон ответил: «${String(botText || '').slice(0, 1000)}»`;

  const out = parseJson(await complete(settings, SYSTEM, prompt));
  if (!out) return { added: [], changed: false };

  const byNumber = (n) => items[Number(n) - 1];
  let changed = false;
  const added = [];

  for (const u of Array.isArray(out.update) ? out.update : []) {
    const item = byNumber(u?.n);
    if (item && typeof u.text === 'string' && u.text.trim() && !SECRET.test(u.text) && u.text.trim() !== item.text) {
      memory.update(item.id, u.text);
      changed = true;
    }
  }
  for (const n of Array.isArray(out.remove) ? out.remove : []) {
    const item = byNumber(n);
    if (item) {
      memory.remove(item.id);
      changed = true;
    }
  }
  for (const text of Array.isArray(out.add) ? out.add : []) {
    if (typeof text !== 'string' || SECRET.test(text)) continue;
    const item = memory.add(text);
    if (item) {
      added.push(item.text);
      changed = true;
    }
  }
  return { added, changed };
}

// Запросы идут по очереди, чтобы два быстрых сообщения не перезаписали память друг другу.
let queue = Promise.resolve();
function memorizeLater(settings, userText, botText) {
  const run = queue.then(() => memorize(settings, userText, botText));
  queue = run.catch(() => {});
  return run;
}

module.exports = { memorizeLater, parseJson };
