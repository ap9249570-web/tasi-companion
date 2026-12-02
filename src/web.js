// Доступ к интернету: поиск, новости, погода и чтение страницы по ссылке.
// Всё бесплатно и без ключей: DuckDuckGo (запасные — его облегчённая версия и Википедия), Google News RSS, Open-Meteo.

// В Electron берём сетевой стек Chromium (системный прокси, браузерный TLS — поисковики реже считают нас ботом),
// вне Electron (проверка из консоли) — обычный fetch.
let netFetch = fetch;
try {
  const electron = require('electron');
  if (electron?.net?.fetch) netFetch = (url, opts) => electron.net.fetch(url, opts);
} catch {
  // не Electron
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const MAX_BYTES = 3 * 1024 * 1024;
const PAGE_CHARS = 6000;

async function get(url, signal, accept = 'text/html,application/xhtml+xml,*/*;q=0.8') {
  const timeout = AbortSignal.timeout(15000);
  const res = await netFetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.7' },
    redirect: 'follow',
  });
  return res;
}

// Тело ответа с ограничением размера и правильной кодировкой (у части русских сайтов windows-1251).
async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > MAX_BYTES) break;
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const type = res.headers.get('content-type') || '';
  let charset = /charset=["']?([\w-]+)/i.exec(type)?.[1];
  if (!charset) charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1'))?.[1];
  try {
    return new TextDecoder(charset || 'utf-8').decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

// ---------- HTML в текст ----------

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…', copy: '©', deg: '°', minus: '−', times: '×', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

// Короткий кусок HTML (заголовок, сниппет) в одну строку текста.
function inline(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function htmlToText(html) {
  let h = html.replace(/<!--[\s\S]*?-->/g, '');
  h = h.replace(/<(script|style|noscript|svg|template|iframe|head|nav|header|footer|aside|form|button|select)\b[\s\S]*?<\/\1>/gi, ' ');
  // Если есть основной блок статьи, берём его: меньше меню и рекламы.
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(h);
  if (main && inline(main[2]).length > 400) h = main[2];
  h = h.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/blockquote|\/pre)\b[^>]*>/gi, '\n');
  h = h.replace(/<li\b[^>]*>/gi, '\n• ');
  h = h.replace(/<\/t[dh]>/gi, ' | ');
  const text = decodeEntities(h.replace(/<[^>]*>/g, ' '));
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').replace(/ ([,.;:!?»)\]])/g, '$1').replace(/([«(\[]) /g, '$1').trim())
    .filter((l) => l && l !== '|' && l !== '•')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

// ---------- безопасность ссылок ----------

// Страницы открывает модель, поэтому не пускаем её в локальную сеть и на сам компьютер.
function checkUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error('это не ссылка');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('открываю только http и https');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    /^(::1?|f[cd][0-9a-f]{2}:|fe80:)/.test(host);
  if (privateHost || u.username || u.password) throw new Error('эту ссылку открывать нельзя');
  return u.toString();
}

// ---------- поиск ----------

function ddgLink(href) {
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    return u.searchParams.get('uddg') || (u.hostname.endsWith('duckduckgo.com') ? null : u.toString());
  } catch {
    return null;
  }
}

function parseDuckDuckGo(html) {
  const out = [];
  for (const chunk of html.split(/<div class="result\b/).slice(1)) {
    if (/result--ad/.test(chunk.slice(0, 200))) continue;
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(chunk) ||
      /href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/.exec(chunk);
    if (!a) continue;
    const url = ddgLink(decodeEntities(a[1]));
    if (!url || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const snip = /class="result__snippet"[^>]*>([\s\S]*?)<\/(a|div|td)>/.exec(chunk);
    out.push({ title: inline(a[2]), url, snippet: inline(snip?.[1]) });
  }
  return out;
}

// Облегчённая версия DuckDuckGo: другая разметка, отвечает, когда основная просит подтвердить, что вы не робот.
function parseDuckDuckGoLite(html) {
  const out = [];
  const re = /<a\b[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class=['"]result-link['"]|$)/g;
  for (const m of html.matchAll(re)) {
    const url = ddgLink(decodeEntities(m[1]));
    if (!url || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const snip = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/.exec(m[3]);
    out.push({ title: inline(m[2]), url, snippet: inline(snip?.[1]) });
  }
  return out;
}

async function searchDuckDuckGo(query, signal) {
  const res = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=ru-ru`, signal);
  if (!res.ok) throw new Error(`DuckDuckGo ${res.status}`);
  return parseDuckDuckGo(await readText(res));
}

async function searchDuckDuckGoLite(query, signal) {
  const res = await get(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=ru-ru`, signal);
  if (!res.ok) throw new Error(`DuckDuckGo Lite ${res.status}`);
  return parseDuckDuckGoLite(await readText(res));
}

async function searchWikipedia(query, signal) {
  const lang = /[а-яё]/i.test(query) ? 'ru' : 'en';
  const res = await get(
    `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=5&srsearch=${encodeURIComponent(query)}`,
    signal,
    'application/json'
  );
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  const json = await res.json();
  return (json.query?.search || []).map((r) => ({
    title: r.title,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`,
    snippet: inline(r.snippet),
  }));
}

// Пробуем поисковики по очереди: какой-нибудь да ответит.
async function search(query, signal) {
  const errors = [];
  for (const engine of [searchDuckDuckGo, searchDuckDuckGoLite, searchWikipedia]) {
    try {
      const results = (await engine(query, signal)).filter((r) => r.title && r.url).slice(0, 6);
      if (results.length) return results;
    } catch (err) {
      if (signal?.aborted) throw err;
      errors.push(err?.message || String(err));
    }
  }
  if (errors.length === 3) throw new Error('поисковики не отвечают');
  return [];
}

// ---------- новости ----------

async function news(query, signal) {
  const q = query ? `search?q=${encodeURIComponent(query)}&` : '?';
  const res = await get(`https://news.google.com/rss/${q}hl=ru&gl=RU&ceid=RU:ru`, signal, 'application/rss+xml,*/*');
  if (!res.ok) throw new Error(`новости не загрузились (${res.status})`);
  const xml = await readText(res);
  const tag = (item, name) => {
    const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(item);
    return m ? inline(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')) : '';
  };
  // Google сортирует по смыслу, а нам важна свежесть: из первых 30 берём самые новые.
  return xml
    .split('<item>')
    .slice(1, 31)
    .map((item) => ({ item, date: new Date(tag(item, 'pubDate')) }))
    .sort((x, y) => (y.date.getTime() || 0) - (x.date.getTime() || 0))
    .slice(0, 8)
    .map(({ item, date }) => {
      return {
        title: tag(item, 'title'),
        url: tag(item, 'link'),
        snippet: [tag(item, 'source'), isNaN(date) ? '' : date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })]
          .filter(Boolean)
          .join(', '),
      };
    })
    .filter((r) => r.title);
}

// ---------- погода (Open-Meteo) ----------

const WEATHER = {
  0: 'ясно', 1: 'преимущественно ясно', 2: 'переменная облачность', 3: 'пасмурно', 45: 'туман', 48: 'изморозь и туман',
  51: 'слабая морось', 53: 'морось', 55: 'сильная морось', 56: 'ледяная морось', 57: 'сильная ледяная морось',
  61: 'небольшой дождь', 63: 'дождь', 65: 'сильный дождь', 66: 'ледяной дождь', 67: 'сильный ледяной дождь',
  71: 'небольшой снег', 73: 'снег', 75: 'сильный снег', 77: 'снежная крупа', 80: 'небольшой ливень', 81: 'ливень',
  82: 'сильный ливень', 85: 'снегопад', 86: 'сильный снегопад', 95: 'гроза', 96: 'гроза с градом', 99: 'сильная гроза с градом',
};

async function weather(place, signal) {
  const geo = await get(
    `https://geocoding-api.open-meteo.com/v1/search?count=1&language=ru&format=json&name=${encodeURIComponent(place)}`,
    signal,
    'application/json'
  );
  if (!geo.ok) throw new Error(`погода не загрузилась (${geo.status})`);
  const city = (await geo.json()).results?.[0];
  if (!city) throw new Error(`не нашла место «${place}»`);
  const res = await get(
    `https://api.open-meteo.com/v1/forecast?latitude=${city.latitude}&longitude=${city.longitude}` +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
      '&timezone=auto&forecast_days=3&wind_speed_unit=ms',
    signal,
    'application/json'
  );
  if (!res.ok) throw new Error(`погода не загрузилась (${res.status})`);
  const w = await res.json();
  const c = w.current || {};
  const r = Math.round;
  const lines = [
    `${city.name}${city.admin1 && city.admin1 !== city.name ? ', ' + city.admin1 : ''}${city.country ? ', ' + city.country : ''}.`,
    `Сейчас (местное время ${String(c.time || '').replace('T', ' ')}): ${r(c.temperature_2m)}°C, ощущается как ${r(c.apparent_temperature)}°C, ` +
      `${WEATHER[c.weather_code] || 'погода без описания'}, ветер ${r(c.wind_speed_10m)} м/с, влажность ${r(c.relative_humidity_2m)}%.`,
  ];
  const d = w.daily || {};
  (d.time || []).forEach((day, i) => {
    const name = ['Сегодня', 'Завтра', 'Послезавтра'][i] || day;
    lines.push(
      `${name} (${day}): от ${r(d.temperature_2m_min[i])} до ${r(d.temperature_2m_max[i])}°C, ${WEATHER[d.weather_code[i]] || ''}` +
        (d.precipitation_probability_max?.[i] != null ? `, вероятность осадков ${d.precipitation_probability_max[i]}%` : '') +
        '.'
    );
  });
  return { text: lines.join('\n'), source: { title: `Open-Meteo: ${city.name}`, url: `https://open-meteo.com/en/docs#latitude=${city.latitude}&longitude=${city.longitude}` } };
}

// ---------- страница по ссылке ----------

// Видеосайты текстом не читаются: вместо страницы приходит заглушка или согласие на cookies.
const VIDEO_HOST = /(^|\.)(youtube\.com|youtu\.be|rutube\.ru|twitch\.tv|vkvideo\.ru|tiktok\.com)$/i;
const NOT_READABLE = 'это видеосайт, его страницу прочитать нельзя. Чтобы включить видео, открой ссылку пользователю командой САЙТ';

async function readPage(rawUrl, signal) {
  const url = checkUrl(rawUrl);
  if (VIDEO_HOST.test(new URL(url).hostname)) throw new Error(NOT_READABLE);
  const res = await get(url, signal);
  checkUrl(res.url || url); // после переадресаций тоже не в локальную сеть
  // Страница согласия Google («Прежде чем перейти к YouTube») — пустая трата шага.
  if (/^consent\./i.test(new URL(res.url || url).hostname)) throw new Error(NOT_READABLE);
  if (!res.ok) throw new Error(`страница не открылась (код ${res.status})`);
  const type = res.headers.get('content-type') || '';
  if (!/text\/|html|xml|json/i.test(type)) throw new Error('это не текстовая страница (файл, картинка или видео)');
  const body = await readText(res);
  const isHtml = /html|xml/i.test(type) || /^\s*</.test(body);
  const title = isHtml ? inline(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]) : '';
  let text = isHtml ? htmlToText(body) : body.trim();
  if (text.length > PAGE_CHARS) text = text.slice(0, PAGE_CHARS) + '\n…(дальше обрезано)';
  return { title: title || res.url || url, url: res.url || url, text };
}

module.exports = { search, news, weather, readPage, checkUrl, parseDuckDuckGo, parseDuckDuckGoLite, htmlToText };
