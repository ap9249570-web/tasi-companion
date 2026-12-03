// Распознавание речи на компьютере пользователя через sherpa-onnx. Звук никуда не отправляется.
// Основная модель — GigaAM v4 (русский и английский, сама ставит знаки препинания): короткую фразу
// распознаёт за ~0,2 с. Whisper turbo тратил ~3 с на любую фразу (он всегда считает 30 с звука)
// и обрезал концы фраз; он остаётся запасным, если GigaAM ещё не скачана.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('../core/models');

let recognizerPromise = null;
let giga = false; // загружена GigaAM (а не запасной Whisper)
const threads = () => Math.max(1, Math.min(4, os.cpus().length - 1));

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

function getRecognizer() {
  if (recognizerPromise) return recognizerPromise;
  const { giga: isGiga, ...config } = recognizerConfig();
  giga = Boolean(isGiga);
  const attempt = sherpa.OfflineRecognizer.createAsync(config);
  recognizerPromise = attempt;
  attempt.catch(() => {
    if (recognizerPromise === attempt) recognizerPromise = null;
  });
  return attempt;
}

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

async function decode(audio) {
  const recognizer = await getRecognizer();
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

module.exports = { transcribe, warmUp, idle, busy: () => running > 0 };
