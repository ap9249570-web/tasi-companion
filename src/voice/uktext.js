// Текст для украинского голоса Piper (src/voice/tts.js, голоса uk-*). Эта модель читает буквы, а не звуки:
// цифры, латиницу и русские буквы она просто пропускает. Поэтому до синтеза числа пишем словами,
// латиницу и русские буквы заменяем похожими украинскими, всё приводим к строчным.
'use strict';

const ONES = ['', 'один', 'два', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];
const ONES_F = ['', 'одна', 'дві', ...ONES.slice(3)]; // для тисяч: «дві тисячі»
const TEENS = ['десять', 'одинадцять', 'дванадцять', 'тринадцять', 'чотирнадцять', "п'ятнадцять", 'шістнадцять', 'сімнадцять', 'вісімнадцять', "дев'ятнадцять"];
const TENS = ['', '', 'двадцять', 'тридцять', 'сорок', "п'ятдесят", 'шістдесят', 'сімдесят', 'вісімдесят', "дев'яносто"];
const HUNDREDS = ['', 'сто', 'двісті', 'триста', 'чотириста', "п'ятсот", 'шістсот', 'сімсот', 'вісімсот', "дев'ятсот"];

function under1000(n, fem) {
  const out = [HUNDREDS[Math.floor(n / 100)]];
  const r = n % 100;
  if (r >= 10 && r < 20) out.push(TEENS[r - 10]);
  else out.push(TENS[Math.floor(r / 10)], (fem ? ONES_F : ONES)[r % 10]);
  return out.filter(Boolean).join(' ');
}

// «тисяча», «тисячі», «тисяч» по последним цифрам.
function plural(n, one, few, many) {
  const r = n % 100;
  if (r >= 11 && r <= 14) return many;
  return n % 10 === 1 ? one : n % 10 >= 2 && n % 10 <= 4 ? few : many;
}

function numberWords(n) {
  if (n === 0) return 'нуль';
  if (n >= 1e9) return String(n).split('').map((d) => (d === '0' ? 'нуль' : ONES[d])).join(' ');
  const parts = [];
  const mln = Math.floor(n / 1e6);
  const th = Math.floor((n % 1e6) / 1000);
  const rest = n % 1000;
  if (mln) parts.push(under1000(mln, false), plural(mln, 'мільйон', 'мільйони', 'мільйонів'));
  if (th) parts.push(under1000(th, true), plural(th, 'тисяча', 'тисячі', 'тисяч'));
  if (rest) parts.push(under1000(rest, false));
  return parts.filter(Boolean).join(' ');
}

const LAT = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'і', j: 'дж', k: 'к', l: 'л', m: 'м',
  n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'і', z: 'з',
};
// Частые названия — как их говорят вслух.
const WORDS = {
  youtube: 'ютуб', telegram: 'телеграм', discord: 'діскорд', google: 'гугл', windows: 'віндовс', steam: 'стім',
  chrome: 'хром', spotify: 'спотіфай', tiktok: 'тікток', instagram: 'інстаграм', dota: 'дота', minecraft: 'майнкрафт',
  brave: 'брейв', word: 'ворд', excel: 'ексель', ok: 'окей', wifi: 'вайфай', github: 'гітхаб', claude: 'клод',
};
const LAT_PAIRS = [['ou', 'у'], ['sh', 'ш'], ['ch', 'ч'], ['th', 'т'], ['ph', 'ф'], ['oo', 'у'], ['ee', 'і'], ['ck', 'к'], ['qu', 'кв']];
const RU = { ы: 'и', э: 'е', ъ: "'", ё: 'йо' };

function normalize(text) {
  let t = String(text || '').toLowerCase();
  t = t.replace(/[’ʼ`´]/g, "'");
  t = t.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => `${h} ${m === '00' ? '' : m}`); // «7:30» → «сім тридцять»
  t = t.replace(/(\d+)[.,](\d+)/g, (_, a, b) => `${a} кома ${b}`);
  t = t.replace(/(\d)\s+(?=\d{3}\b)/g, '$1'); // «10 000» → «10000»
  t = t.replace(/\d+/g, (d) => ` ${numberWords(Number(d))} `);
  t = t.replace(/%/g, ' відсотків');
  t = t.replace(/[a-z]+/g, (w) => WORDS[w] || w);
  for (const [a, b] of LAT_PAIRS) t = t.split(a).join(b);
  t = t.replace(/[a-z]/g, (c) => LAT[c]);
  t = t.replace(/[ыэъё]/g, (c) => RU[c]);
  t = t.replace(/[«»"“”„()[\]{}]/g, ' ').replace(/[–-]/g, ' ').replace(/…/g, '.');
  return t.replace(/\s+/g, ' ').trim();
}

module.exports = { normalize, numberWords };
