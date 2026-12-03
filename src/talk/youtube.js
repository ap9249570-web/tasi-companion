// Конкретное видео на YouTube по запросу: «открой видео Юджина», «другое видео».
// Берём страницу поиска YouTube и вынимаем из неё ролики (без ключей API). Показанные ролики
// запоминаем, чтобы «другое видео» дало новый ролик, а не тот же самый.

let netFetch = fetch;
try {
  const electron = require('electron');
  if (electron?.net?.fetch) netFetch = (url, opts) => electron.net.fetch(url, opts);
} catch {
  // не Electron
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

// Ролики из ytInitialData страницы поиска: id, название, длительность в секундах (0 — эфир или неизвестно).
function parseResults(html) {
  const out = [];
  const seen = new Set();
  const re = /"videoRenderer":\{"videoId":"([\w-]{11})"/g;
  const hits = [...html.matchAll(re)];
  for (let i = 0; i < hits.length; i++) {
    const m = hits[i];
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    // Только свой кусок: до следующего ролика, чтобы не взять чужую длительность.
    const chunk = html.slice(m.index, Math.min(hits[i + 1]?.index ?? Infinity, m.index + 20000));
    const title = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(chunk);
    const len = /"lengthText":.{0,300}?"simpleText":"([\d:]+)"/.exec(chunk);
    let seconds = 0;
    if (len) for (const p of len[1].split(':')) seconds = seconds * 60 + Number(p);
    let name = title ? title[1] : '';
    try {
      name = JSON.parse(`"${name}"`);
    } catch {}
    out.push({ id: m[1], title: name, seconds });
  }
  return out;
}

async function search(query) {
  // sp=EgIQAQ== — только видео (без каналов и плейлистов).
  const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '&sp=EgIQAQ%253D%253D';
  const res = await netFetch(url, {
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.7' },
  });
  if (!res.ok) throw new Error('YouTube ответил ' + res.status);
  return parseResults(await res.text());
}

const shown = new Set();
let last = { query: '', list: [] };

const ANOTHER = /^(друг(ое|ой|ую)|ещ[её]|следующ\S*|ново\S*|не то|другое видео|ещё одно)$/i;
// Общие просьбы без темы («видео», «что-нибудь», «любое») — подбираем случайное из популярного.
const ANY = /^(видео|ролик|что[- ]?(нибудь|то)|любое|случайное|какое[- ]?нибудь|рандом\S*)?$/i;
const RANDOM_TOPICS = ['смешные видео', 'интересное видео', 'аниме', 'топ видео недели', 'музыкальный клип', 'игры обзор'];

const clean = (s) => String(s || '').trim().replace(/^(видео|ролик)\s+/i, '').replace(/\s+(на )?(youtube|ютуб\S*)$/i, '').trim();

// Подобрать ролик: { id, title, url, query } или null. Короткие (<60 с, шортсы) — только если других нет.
async function pick(arg) {
  let q = clean(arg);
  let random = false;
  if (ANOTHER.test(q) || /^(друго\S*|ещ[её])\s+(видео|ролик)/i.test(String(arg).trim())) {
    q = last.query;
    random = true;
  }
  if (!q || ANY.test(q)) {
    q = RANDOM_TOPICS[Math.floor(Math.random() * RANDOM_TOPICS.length)];
    random = true;
  }
  let list = last.query === q && last.list.length ? last.list : await search(q);
  last = { query: q, list };
  let fresh = list.filter((v) => !shown.has(v.id));
  if (!fresh.length) {
    list = await search(q + ' ' + ['новое', 'лучшее', '2026', 'часть 2'][Math.floor(Math.random() * 4)]);
    fresh = list.filter((v) => !shown.has(v.id));
  }
  if (!fresh.length) return null;
  const full = fresh.filter((v) => !v.seconds || v.seconds >= 60);
  const pool = full.length ? full : fresh;
  // Для «другого» и случайного — из первых восьми, иначе самое подходящее (первое).
  const v = random ? pool[Math.floor(Math.random() * Math.min(8, pool.length))] : pool[0];
  shown.add(v.id);
  return { ...v, query: q, url: 'https://www.youtube.com/watch?v=' + v.id };
}

// Адрес страницы поиска YouTube → запрос из него (или null).
function resultsQuery(u) {
  if (!/(^|\.)youtube\.com$/i.test(u.hostname) || u.pathname !== '/results') return null;
  return u.searchParams.get('search_query') || u.searchParams.get('q') || null;
}

function remember(url) {
  const m = /[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})/.exec(url);
  if (m) shown.add(m[1] || m[2]);
}

module.exports = { parseResults, search, pick, resultsQuery, remember };
