// Озвучка нейросетевыми голосами Piper через sherpa-onnx. Работает без интернета.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('../core/models');
const uktext = require('./uktext');

// Голоса, встроенные в сборку. model — имя папки в models/tts (по умолчанию совпадает с id).
// «Аниме» — та же Ирина, но выше и живее: модель говорит медленнее, а звук играется быстрее,
// поэтому голос поднимается на pitch раз, а темп речи остаётся прежним. Места на диске не занимает.
// Украинские голоса — одна модель Piper на троих (sid — номер диктора). Она читает буквы, а не звуки
// (chars), поэтому текст для неё готовит uktext.js, а данные произношения espeak ей не нужны.
const VOICES = [
  { id: 'irina', name: 'Ирина (женский)', lang: 'ru' },
  { id: 'dmitri', name: 'Дмитрий (мужской)', lang: 'ru' },
  { id: 'anime', name: 'Аниме (милый женский)', model: 'irina', pitch: 1.3, noiseScale: 0.8, lang: 'ru' },
  { id: 'uk-tetiana', name: 'Тетяна (жіночий)', model: 'ukrainian', sid: 2, chars: true, lang: 'uk' },
  { id: 'uk-anime', name: 'Аніме (милий жіночий)', model: 'ukrainian', sid: 2, chars: true, pitch: 1.25, lang: 'uk' },
  { id: 'uk-lada', name: 'Лада (жіночий)', model: 'ukrainian', sid: 0, chars: true, lang: 'uk' },
  { id: 'uk-mykyta', name: 'Микита (чоловічий)', model: 'ukrainian', sid: 1, chars: true, lang: 'uk' },
];

// Голоса Microsoft Edge: бесплатные, но работают только через интернет. Без сети говорит свой голос (fallback).
const ONLINE = { id: 'svetlana', name: 'Светлана милая (нужен интернет)', voice: 'ru-RU-SvetlanaNeural', pitch: '+30%', rate: 8, fallback: 'irina', lang: 'ru' };
const ONLINE_UK = { id: 'polina', name: 'Поліна мила (потрібен інтернет)', voice: 'uk-UA-PolinaNeural', pitch: '+25%', rate: 8, fallback: 'uk-tetiana', lang: 'uk' };
const ONLINES = [ONLINE, ONLINE_UK];
const onlineById = (id) => ONLINES.find((v) => v.id === id);
const voiceById = (id) => VOICES.find((v) => v.id === id) || { id };
const modelOf = (v) => v.model || v.id;

const engines = new Map();

function availableVoices() {
  const dir = path.join(modelsDir(), 'tts');
  const local = VOICES.filter((v) => fs.existsSync(path.join(dir, modelOf(v), 'model.onnx')));
  // Fish Audio говорит на обоих языках, его голос — в обоих списках.
  return [...local, ...ONLINES, FISH].map(({ id, name, lang }) => ({ id, name, lang: lang || 'any' }));
}

// Fish Audio: самый живой голос, нужен интернет и бесплатный ключ с fish.audio.
// Бесплатная модель s2.1-pro-free; голос выбирается из их библиотеки по id (reference_id).
const FISH = { id: 'fish', name: 'Fish Audio (живой, нужен интернет и ключ)', model: 's2.1-pro-free' };
let fishDownUntil = 0;

async function fishFetch(url, init) {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error('Fish Audio: нет связи, проверьте интернет');
  }
}

async function fishSpeak(text, rate, { fishKey, fishVoice, lang }) {
  if (!fishKey) throw new Error('не задан ключ Fish Audio');
  const res = await fishFetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fishKey}`, model: FISH.model, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      ...(fishVoice ? { reference_id: fishVoice } : {}),
      format: 'mp3',
      mp3_bitrate: 64,
      latency: 'balanced',
      language: lang === 'uk' ? 'uk' : 'ru',
      prosody: { speed: rate },
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    let msg = `ошибка ${res.status}`;
    try {
      msg = (await res.json()).message || msg;
    } catch {}
    throw new Error(`Fish Audio: ${msg}`);
  }
  const mp3 = Buffer.from(await res.arrayBuffer());
  if (!mp3.length) throw new Error('Fish Audio: пустой ответ');
  return mp3;
}

// Русские голоса из библиотеки Fish Audio (самые популярные), можно искать по названию.
async function fishVoices(fishKey, query = '') {
  if (!fishKey) throw new Error('Сначала вставьте ключ Fish Audio.');
  const q = new URLSearchParams({ page_size: '40', language: 'ru', sort_by: 'score' });
  if (query) q.set('title', query);
  const res = await fishFetch(`https://api.fish.audio/model?${q}`, {
    headers: { Authorization: `Bearer ${fishKey}` },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401) throw new Error('Fish Audio не принял ключ.');
  if (!res.ok) throw new Error(`Fish Audio: ошибка ${res.status}`);
  const data = await res.json();
  return (data.items || []).map((m) => ({ id: m._id, title: m.title, likes: m.like_count || 0 }));
}

// Скачивает фразу у Microsoft и возвращает mp3. Сервис часто обрывает запись на середине (это приходит как ошибка) — тогда пробуем ещё раз.
async function edgeSpeak(text, rate, voice = ONLINE) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
  for (let attempt = 1; ; attempt++) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voice.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const pct = Math.round((rate * (1 + voice.rate / 100) - 1) * 100);
      const { audioStream } = tts.toStream(escapeXml(text), { pitch: voice.pitch, rate: `${pct >= 0 ? '+' : ''}${pct}%` });
      const chunks = [];
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('нет ответа')), 15000);
        audioStream.on('data', (c) => chunks.push(c));
        audioStream.on('end', () => (clearTimeout(timer), resolve()));
        audioStream.on('error', (e) => (clearTimeout(timer), reject(e)));
      });
      const mp3 = Buffer.concat(chunks);
      if (!mp3.length) throw new Error('пустой ответ');
      return mp3;
    } catch (err) {
      if (attempt >= 4) throw err;
    } finally {
      tts.close();
    }
  }
}

let onlineDownUntil = 0;
const escapeXml = (t) => t.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

function getEngine(id) {
  if (engines.has(id)) return engines.get(id);
  const voice = voiceById(id);
  const dir = path.join(modelsDir(), 'tts');
  const voiceDir = path.join(dir, modelOf(voice));
  if (!fs.existsSync(path.join(voiceDir, 'model.onnx'))) {
    throw new Error(`голос «${id}» не найден`);
  }
  const p = sherpa.OfflineTts.createAsync({
    model: {
      vits: {
        model: path.join(voiceDir, 'model.onnx'),
        tokens: path.join(voiceDir, 'tokens.txt'),
        ...(voice.chars ? {} : { dataDir: path.join(dir, 'espeak-ng-data') }),
        ...(voice.noiseScale ? { noiseScale: voice.noiseScale } : {}),
      },
      numThreads: Math.max(1, Math.min(2, os.cpus().length - 1)),
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });
  engines.set(id, p);
  p.catch(() => engines.delete(id));
  return p;
}

// Синтезирует фразу. rate — скорость речи (1 = обычная).
// Для голосов из интернета возвращает { mp3 }, для остальных — готовые отсчёты звука.
// Если голос из интернета не ответил, говорит запасной: Fish → Светлана → Ирина (по-украински Fish → Поліна → Тетяна).
// opts.lang — язык фразы ('uk' | 'ru'): для Fish Audio и запасного голоса после него. warning — почему.
// Кэш недавних фраз: короткие ответы вроде «Ага, поняла.» повторяются, и второй раз их не синтезируем.
const CACHE_MAX = 40;
const CACHE_TEXT = 120; // длиннее фразы почти не повторяются
const cache = new Map();
const cacheKey = (text, voiceId, rate, opts) => `${voiceId}|${rate}|${voiceId === FISH.id ? `${opts.fishVoice || ''}|${opts.lang || ''}` : ''}|${text}`;
function cacheGet(key) {
  const v = cache.get(key);
  if (v) (cache.delete(key), cache.set(key, v)); // свежее — в конец
  return v;
}
function cachePut(key, text, value) {
  if (text.length > CACHE_TEXT) return;
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

async function synthesize(text, voiceId, rate = 1, opts = {}) {
  const key = cacheKey(text, voiceId, rate, opts);
  const hit = cacheGet(key);
  if (hit) return hit;
  const res = await synthesizeNow(text, voiceId, rate, opts);
  if (!res.warning) cachePut(key, text, res);
  return res;
}

// Fish Audio потоком: сырой звук (16 бит, моно) приходит кусками, и первый кусок можно играть
// через ~0,6 с, а не ждать всю фразу (длинная фраза целиком готова только через ~3 с, замер 2 декабря 2026).
// onChunk(samples: Float32Array, sampleRate) вызывается по мере прихода звука. Если Fish не ответил
// до первого куска — возвращает целый результат запасного голоса, как synthesize.
const FISH_RATE = 44100;
async function stream(text, voiceId, rate, opts, onChunk, signal) {
  const key = cacheKey(text, voiceId, rate, opts);
  const hit = cacheGet(key);
  if (hit) return hit;
  if (voiceId !== FISH.id || Date.now() < fishDownUntil) return synthesize(text, voiceId, rate, opts);
  let sent = 0;
  const parts = [];
  try {
    if (!opts.fishKey) throw new Error('не задан ключ Fish Audio');
    const res = await fishFetch('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${opts.fishKey}`, model: FISH.model, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        ...(opts.fishVoice ? { reference_id: opts.fishVoice } : {}),
        format: 'pcm',
        sample_rate: FISH_RATE,
        latency: 'balanced',
        language: opts.lang === 'uk' ? 'uk' : 'ru',
        prosody: { speed: Math.min(2, Math.max(0.5, Number(rate) || 1)) },
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      let msg = `ошибка ${res.status}`;
      try {
        msg = (await res.json()).message || msg;
      } catch {}
      throw new Error(`Fish Audio: ${msg}`);
    }
    // Первый кусок отдаём, как только набралась четверть секунды, дальше — по полсекунды.
    let pending = [];
    let pendingBytes = 0;
    let odd = null; // байт, оставшийся от прошлого куска (отсчёт — 2 байта)
    const emit = () => {
      const buf = Buffer.concat(pending);
      pending = [];
      pendingBytes = 0;
      const n = buf.length >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
      parts.push(out);
      sent += n;
      onChunk(out, FISH_RATE);
    };
    for await (const c of res.body) {
      let chunk = Buffer.from(c);
      if (odd) (chunk = Buffer.concat([odd, chunk]), (odd = null));
      if (chunk.length & 1) (odd = chunk.subarray(chunk.length - 1), (chunk = chunk.subarray(0, chunk.length - 1)));
      pending.push(chunk);
      pendingBytes += chunk.length;
      if (pendingBytes >= FISH_RATE * 2 * (sent ? 0.5 : 0.25)) emit();
    }
    if (pendingBytes) emit();
    if (!sent) throw new Error('Fish Audio: пустой ответ');
    const all = new Float32Array(sent);
    let o = 0;
    for (const p of parts) (all.set(p, o), (o += p.length));
    cachePut(key, text, { samples: all, sampleRate: FISH_RATE });
    return { streamed: true };
  } catch (err) {
    if (signal?.aborted) return { streamed: true };
    if (sent) return { streamed: true, warning: 'Fish Audio оборвал фразу на середине.' };
    // Ничего не пришло — дальше как обычно: Светлана (Поліна), потом свой голос, с подсказкой почему.
    if (Date.now() >= fishDownUntil) fishDownUntil = Date.now() + 60000;
    const backup = opts.lang === 'uk' ? ONLINE_UK : ONLINE;
    const res = await synthesizeNow(text, backup.id, rate, opts);
    return { ...res, warning: `${err.message || err}. Пока говорю ${res.mp3 ? onlineName(backup) : localName(backup.fallback)}.` };
  }
}

// Свои голоса синтезируют по одной фразе за раз. Раньше все фразы ответа считались одновременно и
// делили процессор между собой и с распознаванием речи. Теперь фразу, которую отменили, пока она ждала
// очереди (компаньона перебили), не синтезируем вовсе, и процессор свободен для новой фразы человека.
let localQueue = Promise.resolve();
function generate(engine, args, signal) {
  const run = localQueue.then(() => {
    if (signal?.aborted) throw Object.assign(new Error('озвучка отменена'), { name: 'AbortError' });
    return engine.generateAsync(args);
  });
  localQueue = run.catch(() => {});
  return run;
}

// Имена в творительном падеже для подсказок «Пока говорю …».
const onlineName = (v) => (v === ONLINE_UK ? 'Поліною' : 'Светланой');
const localName = (id) => ({ irina: 'Ириной', 'uk-tetiana': 'Тетяною' })[id] || 'своим голосом';

async function synthesizeNow(text, voiceId, rate = 1, opts = {}) {
  let warning;
  if (voiceId === FISH.id) {
    const backup = opts.lang === 'uk' ? ONLINE_UK : ONLINE;
    try {
      if (Date.now() < fishDownUntil) throw new Error('');
      return { mp3: await fishSpeak(text, Math.min(2, Math.max(0.5, Number(rate) || 1)), opts) };
    } catch (err) {
      if (Date.now() >= fishDownUntil) {
        fishDownUntil = Date.now() + 60000;
        warning = `${err.message || err}. Пока говорю ${onlineName(backup)}.`;
      }
      voiceId = backup.id;
    }
  }
  const online = onlineById(voiceId);
  if (online) {
    try {
      // После неудачи минуту не ждём сеть на каждой фразе, а сразу говорим своим голосом.
      if (Date.now() < onlineDownUntil) throw new Error('нет сети');
      return { mp3: await edgeSpeak(text, Math.min(2, Math.max(0.5, Number(rate) || 1)), online), warning };
    } catch {
      if (Date.now() >= onlineDownUntil) onlineDownUntil = Date.now() + 60000;
      voiceId = online.fallback;
      // Светлана (Поліна) тоже не ответила: в подсказке называем голос, которым говорим на самом деле.
      if (warning) warning = warning.replace(onlineName(online), localName(voiceId));
    }
  }
  const engine = await getEngine(voiceId);
  const voice = voiceById(voiceId);
  const pitch = voice.pitch || 1;
  const speed = Math.min(2, Math.max(0.5, Number(rate) || 1)) / pitch;
  if (voice.chars) text = uktext.normalize(text);
  // В Electron внешние буферы памяти запрещены, поэтому просим копию данных.
  const audio = await generate(engine, { text, sid: voice.sid || 0, speed, enableExternalBuffer: false }, opts.signal);
  return { samples: audio.samples, sampleRate: Math.round(audio.sampleRate * pitch), warning };
}

function warmUp(voiceId) {
  if (voiceId === FISH.id) voiceId = ONLINE.id;
  if (onlineById(voiceId)) voiceId = onlineById(voiceId).fallback;
  try {
    getEngine(voiceId).catch(() => {});
  } catch {
    // голоса нет — останется системная озвучка
  }
}

module.exports = { synthesize, stream, availableVoices, warmUp, fishVoices, FISH_ID: FISH.id };
