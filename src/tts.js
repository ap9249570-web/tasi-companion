// Озвучка нейросетевыми голосами Piper через sherpa-onnx. Работает без интернета.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('./models');

// Голоса, встроенные в сборку. model — имя папки в models/tts (по умолчанию совпадает с id).
// «Аниме» — та же Ирина, но выше и живее: модель говорит медленнее, а звук играется быстрее,
// поэтому голос поднимается на pitch раз, а темп речи остаётся прежним. Места на диске не занимает.
const VOICES = [
  { id: 'irina', name: 'Ирина (женский)' },
  { id: 'dmitri', name: 'Дмитрий (мужской)' },
  { id: 'anime', name: 'Аниме (милый женский)', model: 'irina', pitch: 1.3, noiseScale: 0.8 },
];

// Голос Microsoft Edge: бесплатный, но работает только через интернет. Без сети говорит Ирина.
const ONLINE = { id: 'svetlana', name: 'Светлана милая (нужен интернет)', voice: 'ru-RU-SvetlanaNeural', pitch: '+30%', rate: 8, fallback: 'irina' };
const voiceById = (id) => VOICES.find((v) => v.id === id) || { id };
const modelOf = (v) => v.model || v.id;

const engines = new Map();

function availableVoices() {
  const dir = path.join(modelsDir(), 'tts');
  const local = VOICES.filter((v) => fs.existsSync(path.join(dir, modelOf(v), 'model.onnx')));
  return [...local, ONLINE, FISH].map(({ id, name }) => ({ id, name }));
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

async function fishSpeak(text, rate, { fishKey, fishVoice }) {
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
      language: 'ru',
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
async function edgeSpeak(text, rate) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
  for (let attempt = 1; ; attempt++) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(ONLINE.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const pct = Math.round((rate * (1 + ONLINE.rate / 100) - 1) * 100);
      const { audioStream } = tts.toStream(escapeXml(text), { pitch: ONLINE.pitch, rate: `${pct >= 0 ? '+' : ''}${pct}%` });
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
        dataDir: path.join(dir, 'espeak-ng-data'),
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
// Если голос из интернета не ответил, говорит запасной: Fish → Светлана → Ирина. warning — почему.
async function synthesize(text, voiceId, rate = 1, opts = {}) {
  let warning;
  if (voiceId === FISH.id) {
    try {
      if (Date.now() < fishDownUntil) throw new Error('');
      return { mp3: await fishSpeak(text, Math.min(2, Math.max(0.5, Number(rate) || 1)), opts) };
    } catch (err) {
      if (Date.now() >= fishDownUntil) {
        fishDownUntil = Date.now() + 60000;
        warning = `${err.message || err}. Пока говорю Светланой.`;
      }
      voiceId = ONLINE.id;
    }
  }
  if (voiceId === ONLINE.id) {
    try {
      // После неудачи минуту не ждём сеть на каждой фразе, а сразу говорим Ириной.
      if (Date.now() < onlineDownUntil) throw new Error('нет сети');
      return { mp3: await edgeSpeak(text, Math.min(2, Math.max(0.5, Number(rate) || 1))), warning };
    } catch {
      if (Date.now() >= onlineDownUntil) onlineDownUntil = Date.now() + 60000;
      voiceId = ONLINE.fallback;
    }
  }
  const engine = await getEngine(voiceId);
  const pitch = voiceById(voiceId).pitch || 1;
  const speed = Math.min(2, Math.max(0.5, Number(rate) || 1)) / pitch;
  // В Electron внешние буферы памяти запрещены, поэтому просим копию данных.
  const audio = await engine.generateAsync({ text, sid: 0, speed, enableExternalBuffer: false });
  // Светлана тоже не ответила: в подсказке называем голос, которым говорим на самом деле.
  if (warning) warning = warning.replace('Светланой', 'Ириной');
  return { samples: audio.samples, sampleRate: Math.round(audio.sampleRate * pitch), warning };
}

function warmUp(voiceId) {
  if (voiceId === ONLINE.id || voiceId === FISH.id) voiceId = ONLINE.fallback;
  try {
    getEngine(voiceId).catch(() => {});
  } catch {
    // голоса нет — останется системная озвучка
  }
}

module.exports = { synthesize, availableVoices, warmUp, fishVoices };
