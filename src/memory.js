// Память компаньона: важные факты и предпочтения пользователя.
// Хранится только на этом компьютере, в папке данных приложения (userData/memory.json).
const { app } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_ITEMS = 200;
const MAX_LEN = 300;

function filePath() {
  return path.join(app.getPath('userData'), 'memory.json');
}

function readFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    return {
      items: Array.isArray(raw.items) ? raw.items.filter((m) => m && m.id && m.text) : [],
      forgotten: Array.isArray(raw.forgotten) ? raw.forgotten.filter((t) => typeof t === 'string') : [],
    };
  } catch {
    return { items: [], forgotten: [] };
  }
}

function list() {
  return readFile().items;
}

// forgotten — тексты, которые пользователь удалил: сама Таси их больше не сохраняет
// (иначе удалённый факт возвращается после следующего разговора). Вручную добавить можно.
function write(items, forgotten = readFile().forgotten) {
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  // Пишем во временный файл и переименовываем, чтобы не потерять память при сбое.
  const tmp = filePath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ items, forgotten: forgotten.slice(-MAX_ITEMS) }, null, 2), 'utf8');
  fs.renameSync(tmp, filePath());
  return items;
}

function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
}

const NEGATION = new Set(['не', 'ни', 'нет']);
const negated = (set) => [...set].some((w) => NEGATION.has(w));

// Для сравнения: без регистра, знаков и коротких служебных слов.
function words(text) {
  return new Set(
    clean(text)
      .toLowerCase()
      .replace(/ё/g, 'е')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 || NEGATION.has(w))
      .map((w) => w.slice(0, 6)) // грубо отбрасываем окончания
  );
}

// Факт уже есть в памяти (почти теми же словами).
function isDuplicate(text, items) {
  const a = words(text);
  if (!a.size) return true;
  return items.some((m) => {
    const b = words(m.text);
    if (negated(a) !== negated(b)) return false; // «Не любит кошек» — не повтор «Любит кошек»
    let common = 0;
    a.forEach((w) => b.has(w) && common++);
    return common / Math.min(a.size, b.size || 1) >= 0.8;
  });
}

// manual: пользователь сам добавил на вкладке «Память» — тогда и удалённое раньше можно вернуть.
function add(text, { manual = false } = {}) {
  text = clean(text);
  const { items, forgotten } = readFile();
  if (!text || isDuplicate(text, items)) return null;
  const asItems = (list) => list.map((t) => ({ text: t }));
  if (!manual && isDuplicate(text, asItems(forgotten))) return null;
  const now = Date.now();
  const item = { id: crypto.randomUUID(), text, createdAt: now, updatedAt: now };
  items.push(item);
  write(items.slice(-MAX_ITEMS), manual ? forgotten.filter((t) => !isDuplicate(t, [{ text }])) : forgotten);
  return item;
}

function update(id, text) {
  text = clean(text);
  if (!text) return remove(id);
  const { items, forgotten } = readFile();
  const item = items.find((m) => m.id === id);
  if (item) {
    // Старый вариант исправлен — его сама не возвращаем.
    const old = item.text;
    item.text = text;
    item.updatedAt = Date.now();
    write(items, old !== text ? [...forgotten, old] : forgotten);
  }
  return items;
}

function remove(id) {
  const { items, forgotten } = readFile();
  const gone = items.find((m) => m.id === id);
  return write(items.filter((m) => m.id !== id), gone ? [...forgotten, gone.text] : forgotten);
}

function clear() {
  return write([], []);
}

// Текст для системного промпта ИИ.
function promptBlock(items = list()) {
  if (!items.length) return '';
  return (
    'Что ты помнишь о пользователе из прошлых разговоров (используй это естественно, к месту, ' +
    'не перечисляй без надобности):\n' +
    items.map((m) => `- ${m.text}`).join('\n')
  );
}

module.exports = { list, add, update, remove, clear, promptBlock, isDuplicate };
