// Распознавание речи на компьютере пользователя через sherpa-onnx. Звук никуда не отправляется.
// Основная модель — GigaAM v4 (русский и английский, сама ставит знаки препинания): короткую фразу
// распознаёт за ~0,2 с. Whisper turbo тратил ~3 с на любую фразу (он всегда считает 30 с звука)
// и обрезал концы фраз; он остаётся запасным, если GigaAM ещё не скачана.
// Украинский (и смесь украинского с русским): Parakeet TDT v3 от NVIDIA — понимает 25 европейских языков,
// сам определяет язык и ставит знаки препинания, ~0,3 с на фразу. Весит 670 МБ, поэтому в сборку не входит:
// скачивается по кнопке на вкладке «Голос», когда выбран украинский. Лицензия CC BY 4.0.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('../core/models');

const recognizers = new Map(); // 'giga' | 'uk' → Promise<OfflineRecognizer>
let lang = 'ru'; // язык разговора из настроек: ru | uk | auto
const threads = () => Math.max(1, Math.min(4, os.cpus().length - 1));

const UK_FILES = ['decoder.int8.onnx', 'joiner.int8.onnx', 'encoder.int8.onnx', 'tokens.txt']; // tokens.txt последним: есть он — модель целая
const UK_URL = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main/';
const UK_BYTES = 670577000;

// Модель для украинского: в сборке (если её туда положили) или скачанная в папку данных приложения.
function ukDir() {
  const bundled = path.join(modelsDir(), 'asr', 'parakeet');
  if (fs.existsSync(path.join(bundled, 'tokens.txt'))) return bundled;
  return path.join(app.getPath('userData'), 'models', 'parakeet');
}
const ukReady = () => fs.existsSync(path.join(ukDir(), 'tokens.txt'));

// Какая модель распознаёт: для украинского и «обоих языков» — Parakeet, если он скачан, иначе GigaAM.
const kind = () => (lang !== 'ru' && ukReady() ? 'uk' : 'giga');

function ukConfig() {
  const dir = ukDir();
  return {
    featConfig: { sampleRate: 16000, featureDim: 128 },
    modelConfig: {
      transducer: {
        encoder: path.join(dir, 'encoder.int8.onnx'),
        decoder: path.join(dir, 'decoder.int8.onnx'),
        joiner: path.join(dir, 'joiner.int8.onnx'),
      },
      modelType: 'nemo_transducer',
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: threads(),
      provider: 'cpu',
    },
  };
}

function recognizerConfig() {
  const giga = path.join(modelsDir(), 'asr', 'gigaam');
  if (fs.existsSync(path.join(giga, 'tokens.txt'))) {
    return {
      giga: true,
      featConfig: { sampleRate: 16000, featureDim: 64 },
      modelConfig: {
        transducer: {
          encoder: path.join(giga, 'encoder.int8.onnx'),
          decoder: path.join(giga, 'decoder.onnx'),
          joiner: path.join(giga, 'joiner.onnx'),
        },
        modelType: 'nemo_transducer',
        tokens: path.join(giga, 'tokens.txt'),
        numThreads: threads(),
        provider: 'cpu',
      },
    };
  }
  const whisper = path.join(modelsDir(), 'asr', 'whisper-turbo');
  if (fs.existsSync(path.join(whisper, 'tokens.txt'))) {
    return {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        whisper: {
          encoder: path.join(whisper, 'encoder.int8.onnx'),
          decoder: path.join(whisper, 'decoder.int8.onnx'),
          language: 'ru',
          task: 'transcribe',
        },
        tokens: path.join(whisper, 'tokens.txt'),
        numThreads: threads(),
        provider: 'cpu',
      },
    };
  }
  throw new Error('модель распознавания речи не найдена. Переустановите Tasi или запустите npm run fetch-models.');
}

// Возвращает { recognizer, giga } для текущего языка (или для заданной модели k).
async function getRecognizer(k = kind()) {
  if (!recognizers.has(k)) {
    let giga = false;
    let config;
    if (k === 'uk') config = ukConfig();
    else ({ giga, ...config } = recognizerConfig());
    const attempt = sherpa.OfflineRecognizer.createAsync(config).then((recognizer) => ({ recognizer, giga: Boolean(giga) }));
    recognizers.set(k, attempt);
    attempt.catch(() => {
      if (recognizers.get(k) === attempt) recognizers.delete(k);
    });
  }
  return recognizers.get(k);
}

// Язык из настроек. Ненужную модель выгружаем, чтобы не держать в памяти обе (~1 ГБ на двоих).
// В режиме «оба языка» нужны обе: см. decode.
function setLang(next) {
  lang = ['uk', 'auto'].includes(next) ? next : 'ru';
  const k = kind();
  for (const key of [...recognizers.keys()]) if (key !== k && !(lang === 'auto' && key === 'giga') && !running) recognizers.delete(key);
}

// Скачивание модели для украинского. onProgress({ done, total }) в байтах. Повторный вызов во время
// скачивания возвращает то же обещание.
let ukDownload = null;
function downloadUk(onProgress = () => {}) {
  if (ukReady()) return Promise.resolve();
  if (ukDownload) return ukDownload;
  ukDownload = (async () => {
    const dir = ukDir();
    fs.mkdirSync(dir, { recursive: true });
    let base = 0;
    for (const file of UK_FILES) {
      const dst = path.join(dir, file);
      if (fs.existsSync(dst)) {
        base += fs.statSync(dst).size;
        continue;
      }
      const part = `${dst}.part`;
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await fetch(UK_URL + file);
          if (!res.ok) throw new Error(`ошибка ${res.status}`);
          const out = fs.createWriteStream(part);
          let got = 0;
          let last = 0;
          for await (const chunk of res.body) {
            got += chunk.length;
            if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
            if (Date.now() - last > 250) (last = Date.now(), onProgress({ done: base + got, total: UK_BYTES }));
          }
          await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
          fs.renameSync(part, dst);
          base += got;
          break;
        } catch (err) {
          fs.rmSync(part, { force: true });
          if (attempt >= 3) throw new Error(`не удалось скачать модель для украинского (${err.message || err})`);
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
    }
    onProgress({ done: UK_BYTES, total: UK_BYTES });
  })().finally(() => {
    ukDownload = null;
  });
  return ukDownload;
}

const ukStatus = () => ({ ready: ukReady(), downloading: Boolean(ukDownload), sizeMb: Math.round(UK_BYTES / 1e6) });

// GigaAM часто выбрасывает обращение в самом начале фразы: «Таси, открой Дискорд» → «Открой Discord»,
// а посреди фразы («Слушай, Таси, ты тут?») имя сохраняет. Для «Всегда слушать» имя важно, поэтому
// перед фразой подкладываем записанное голосом Ирины «Слушай,» и потом убираем его из текста.
// На проверке синтезированными голосами имя в начале фразы сохранилось в 19 случаях из 21, а без этого — в 12.
let carrier = null;
async function makeCarrier() {
  try {
    const { samples, sampleRate } = await require('./tts').synthesize('Слушай,', 'irina', 1);
    const n = Math.floor((samples.length * 16000) / sampleRate);
    const voice = new Float32Array(n);
    for (let i = 0; i < n; i++) voice[i] = samples[Math.floor((i * sampleRate) / 16000)] || 0;
    let a = 0;
    let b = n;
    while (a < b && Math.abs(voice[a]) < 0.01) a++;
    while (b > a && Math.abs(voice[b - 1]) < 0.01) b--;
    const out = new Float32Array(b - a + Math.round(0.12 * 16000)); // и короткая пауза после него
    out.set(voice.subarray(a, b), 0);
    carrier = out;
  } catch {
    carrier = null; // голоса Ирины нет — распознаём как есть
  }
}
const CARRIER_TEXT = /^\s*слушай[\s,.!?…-]*/i;

// Модель большая: загружаем её заранее, чтобы первое распознавание не ждало.
function warmUp() {
  try {
    getRecognizer().catch(() => {});
    if (!carrier) makeCarrier();
  } catch {
    // модели нет — сообщим, когда пользователь нажмёт на микрофон
  }
}

// На тишине Whisper «додумывает» фразы из субтитров, на которых учился. Такое не отправляем.
const HALLUCINATION = /^(продолжение следует|субтитры (создавал|сделал|делал|подготовил)|редактор субтитров|спасибо за просмотр|подписывайтесь на канал)|dimatorzok/i;

function isSilence(audio) {
  let peak = 0;
  for (let i = 0; i < audio.length; i++) peak = Math.max(peak, Math.abs(audio[i]));
  return peak < 0.01;
}

// Сколько распознаваний идёт сейчас. Выход посреди распознавания роняет sherpa-onnx,
// поэтому перед выходом дожидаемся их (см. idle).
let inflight = Promise.resolve();
let running = 0;

function idle() {
  return running ? inflight.then(idle, idle) : Promise.resolve();
}

// audio: Float32Array, моно, 16 кГц
async function transcribe(audio) {
  if (!audio.length || isSilence(audio)) return '';
  running++;
  const job = decode(audio);
  inflight = job.catch(() => {});
  try {
    return await job;
  } finally {
    running--;
  }
}

// Короткую фразу («Так, добре») Parakeet иногда пишет латиницей, приняв за польский или чешский.
// Если в ней нет ни одной кириллической буквы, переводим в кириллицу по-украински.
const LATIN_UK = [
  [/sz/g, 'ш'], [/cz/g, 'ч'], [/ch/g, 'х'], [/rz/g, 'ж'], [/ja/g, 'я'], [/ju/g, 'ю'], [/je/g, 'є'], [/ji/g, 'ї'],
  [/[śš]/g, 'ш'], [/[żžź]/g, 'ж'], [/[čć]/g, 'ч'], [/ł/g, 'л'], [/ě/g, 'є'], [/ń/g, 'нь'], [/ó/g, 'о'], [/[ąá]/g, 'а'], [/[ęé]/g, 'е'],
];
const LATIN_ONE = { a: 'а', b: 'б', c: 'ц', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'г', i: 'і', j: 'й', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з', í: 'і', ú: 'у', ů: 'у', ý: 'и' };
function latinToUk(text) {
  if (/[\p{Script=Cyrillic}]/u.test(text) || !/\p{L}/u.test(text)) return text;
  return text.replace(/\p{L}+/gu, (w) => {
    const up = w[0] !== w[0].toLowerCase();
    let t = w.toLowerCase();
    for (const [re, to] of LATIN_UK) t = t.replace(re, to);
    t = t.replace(/\p{Script=Latin}/gu, (c) => LATIN_ONE[c] || '');
    return up ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  });
}

// «Оба языка»: Parakeet слышит и украинский, и русский, но русский GigaAM распознаёт заметно точнее
// (на проверке «открой ютуб» Parakeet услышал как «открою туб»). Если в тексте Parakeet есть чисто русские
// буквы (ы, э, ъ, ё), фразу ещё раз распознаёт GigaAM (+0,1–0,2 с только для русских фраз).
async function decode(audio) {
  let text = await decodeWith(kind(), audio);
  if (kind() !== 'uk') return text;
  text = latinToUk(text);
  if (lang === 'auto' && /[ыэъё]/i.test(text)) {
    try {
      text = (await decodeWith('giga', audio)) || text;
    } catch {
      // GigaAM нет — оставляем как услышал Parakeet
    }
  }
  return text;
}

async function decodeWith(k, audio) {
  const { recognizer, giga } = await getRecognizer(k);
  const withCarrier = giga && carrier;
  if (withCarrier) {
    const x = new Float32Array(carrier.length + audio.length);
    x.set(carrier, 0);
    x.set(audio, carrier.length);
    audio = x;
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples: audio });
  await recognizer.decodeAsync(stream);
  let text = (recognizer.getResult(stream).text || '').trim();
  if (withCarrier && CARRIER_TEXT.test(text)) {
    text = text.replace(CARRIER_TEXT, '');
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  if (HALLUCINATION.test(text.replace(/^[^\p{L}]+/u, ''))) return '';
  // Whisper ставит «…» в конце, когда речь кажется ему оборванной, — в сообщении это лишнее.
  return text.replace(/\s*(?:\.{2,}|…)+$/u, '');
}

module.exports = { transcribe, warmUp, idle, busy: () => running > 0, setLang, downloadUk, ukStatus };
