// Исправление ослышек имени компаньона в распознанной речи.
// Whisper не знает имя «Таси» и слышит вместо него «Тася», «такси», «Тоси» и т.п.
// Подсказку (prompt) движок sherpa-onnx для Whisper не поддерживает, поэтому
// исправляем текст после распознавания: похожее слово меняем на имя, но только
// там, где к компаньону обращаются (в начале фразы, после приветствия или
// между запятыми), чтобы не испортить обычные слова вроде «вызови такси».

const LAT = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л',
  m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс',
  y: 'и', z: 'з',
};

// Приводим слово к простой кириллической форме для сравнения.
function norm(word) {
  return word
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[a-z]/g, (ch) => LAT[ch] || ch)
    .replace(/[іїєґ']/g, (ch) => ({ і: 'и', ї: 'и', є: 'е', ґ: 'г', "'": '' })[ch]) // украинское «Тасі» = «Таси»
    .replace(/(.)\1+/g, '$1') // «тасси» → «таси»
    .replace(/[ыэ]/g, (ch) => (ch === 'ы' ? 'и' : 'е'))
    .replace(/[ьъ]/g, '');
}

function distance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

// Слово похоже на имя, но не совпадает с ним.
function isMishearing(word, name) {
  if (word === name) return false;
  const w = norm(word);
  const n = norm(name);
  if (!w || !n) return false;
  if (w === n) return true;
  if (n.length < 3) return false;
  const max = n.length <= 5 ? 1 : 2;
  const d = distance(w, n);
  if (Math.abs(w.length - n.length) <= max && d <= max) return true;
  // Короткое имя с потерянной или заменённой буквой («Ася» вместо «Таси»):
  // допускаем ещё одну ошибку, если сохранилась середина имени.
  return n.length <= 5 && d === 2 && w.length === n.length - 1 && w.includes(n.slice(1, -1));
}

const GREETINGS = new Set([
  'привет', 'приветик', 'здравствуй', 'здравствуйте', 'хай', 'эй', 'ну', 'слушай', 'скажи', 'спасибо',
  'пока', 'доброе', 'добрый', 'утро', 'утречко', 'день', 'вечер', 'ночи', 'спокойной', 'ой', 'а', 'о',
  'алло', 'дорогая', 'дорогой', 'милая', 'hi', 'hey', 'hello',
  // по-украински
  'привіт', 'вітаю', 'слухай', 'скажи', 'дякую', 'бувай', 'добрий', 'доброго', 'ранку', 'вечір', 'вечора',
  'добраніч', 'гей', 'люба', 'мила', 'агов',
]);

const WORD = /[\p{L}\p{M}'-]+/gu;

// text — распознанная фраза, name — имя компаньона из настроек.
function fixName(text, name) {
  name = String(name || '').trim();
  if (!text || !name || /\s/.test(name)) return text;
  const words = [...text.matchAll(WORD)];
  let out = '';
  let last = 0;
  let onlyGreetingsBefore = true; // с начала предложения стоят только приветствия
  let greeted = false; // и среди них было хотя бы одно
  words.forEach((m, i) => {
    const word = m[0];
    const before = text.slice(last, m.index);
    const after = text.slice(m.index + word.length, words[i + 1]?.index ?? text.length);
    if (i === 0 || /[.!?…]/.test(before)) {
      onlyGreetingsBefore = true;
      greeted = false;
    }
    // Обращение: «Тася, …», «Привет Тася …», «…, Тася» — но не «на такси» и не «Алисе я скажу».
    const standsAlone = /^\s*[,!?.…]/.test(after) || i === words.length - 1;
    const addressed = (onlyGreetingsBefore && (greeted || standsAlone)) || /,\s*$/.test(before);
    out += before;
    if (addressed && isMishearing(word, name)) out += name;
    else out += word;
    if (GREETINGS.has(word.toLowerCase())) greeted = true;
    else onlyGreetingsBefore = false;
    last = m.index + word.length;
  });
  return out + text.slice(last);
}

// Обращаются ли во фразе к компаньону по имени (для режима «Всегда слушать»). Вызывать после
// fixName. Возвращает фразу с исправленным именем или null, если компаньона не звали.
// Имя где угодно в фразе — зовут. Похожее слово первым (после приветствий) — тоже зовут, даже без
// запятой: Whisper на коротком «Таси» в начале фразы ошибается сильнее («Тасев», «Тальсив»).
function addressed(text, name) {
  name = String(name || '').trim();
  if (!text || !name) return null;
  // Имя из нескольких слов («Таси Чан»): зовут, если в фразе есть всё имя или его первое слово.
  if (/\s/.test(name)) {
    const first = norm(name.split(/\s+/)[0]);
    const said = [...String(text).matchAll(WORD)].map((m) => norm(m[0]));
    return said.includes(first) || norm(text).includes(norm(name)) ? text : null;
  }
  const n = norm(name);
  const words = [...String(text).matchAll(WORD)];
  if (words.some((m) => norm(m[0]) === n)) return text;
  const first = words.find((m) => !GREETINGS.has(m[0].toLowerCase()));
  if (!first || n.length < 4) return null;
  const w = norm(first[0]);
  const d = distance(w, n);
  // Одна ошибка — «Тоси», «Тася». Больше — только если начало и третья буква имени на месте:
  // «Тасев», «Таисев», «Тальсив» подходят, а «Танцы», «Тест», «Тогда» — нет.
  const close = d <= 1 || (d <= 3 && w.startsWith(n.slice(0, 2)) && w.includes(n[2]));
  if (w[0] !== n[0] || w.length > n.length + 3 || !close) return null;
  return text.slice(0, first.index) + name + text.slice(first.index + first[0].length);
}

// Подсказка для ИИ: как имя может исказиться при распознавании.
function mishearingHint(name) {
  return (
    `Твоё имя «${name}» распознаватель речи иногда искажает (например, пишет похожее слово вроде ` +
    `«${sampleVariants(name).join('», «')}»). Если похожим словом явно обращаются к тебе, считай, что это твоё имя.`
  );
}

function sampleVariants(name) {
  const n = name.toLowerCase();
  const v = new Set();
  if (n.length > 1) {
    const last = n.slice(-1);
    v.add(n.slice(0, -1) + (last === 'и' ? 'я' : last === 'я' ? 'и' : last === 'а' ? 'е' : 'а'));
  }
  if (n === 'таси') ['такси', 'тоси'].forEach((x) => v.add(x));
  return [...v].filter((x) => x !== n);
}

// Браузер Brave распознаватель слышит как «Брейл», «Блейз», «брейня», «Брейн»… Похожее слово меняем на Brave,
// только когда речь о браузере: рядом «браузер», «открой», «в/через», «сайт», «ютуб», «вкладка».
const BRAVE = /^(бр[еэ]йв\S*|бр[еэ]йл\S*|бл[еэ]йз\S*|бр[еэ]йн\S*|бр[еэ]йз\S*|бл[еэ]йв\S*|брав[еэ]|brave\S*|brail\S*|blaze\S*|brain\S*)$/i;
const BRAVE_SURE = /^(бр[еэ]йв\S*|бл[еэ]йв\S*|brave\S*)$/i;
const BROWSER_CTX = /^(браузер\S*|откр\S*|запуст\S*|развер\S*|сверн\S*|закр\S*|покаж\S*|в|во|через|сайт\S*|ютуб\S*|youtube|вкладк\S*|зайди|поиск\S*|видео|ролик\S*)$/i;

function fixBrave(text) {
  if (!text) return text;
  const words = [...String(text).matchAll(WORD)];
  let out = '';
  let last = 0;
  words.forEach((m, i) => {
    const w = m[0];
    const near = [words[i - 2], words[i - 1], words[i + 1], words[i + 2]].some((x) => x && BROWSER_CTX.test(x[0]));
    out += text.slice(last, m.index) + (BRAVE.test(w) && (BRAVE_SURE.test(w) || near) ? 'Brave' : w);
    last = m.index + w.length;
  });
  return out + text.slice(last);
}

module.exports = { fixName, fixBrave, mishearingHint, isMishearing, addressed };
