// Распознавание речи на компьютере пользователя: Whisper large-v3-turbo через sherpa-onnx.
// Модель встроена в сборку, звук никуда не отправляется.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('./models');

let recognizerPromise = null;

function modelPath() {
  return path.join(modelsDir(), 'asr', 'whisper-turbo');
}

function getRecognizer() {
  if (recognizerPromise) return recognizerPromise;
  const dir = modelPath();
  if (!fs.existsSync(path.join(dir, 'tokens.txt'))) {
    throw new Error('модель распознавания речи не найдена. Переустановите Tasi или запустите npm run fetch-models.');
  }
  const attempt = sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: path.join(dir, 'encoder.int8.onnx'),
        decoder: path.join(dir, 'decoder.int8.onnx'),
        language: 'ru',
        task: 'transcribe',
      },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: Math.max(1, Math.min(4, os.cpus().length - 1)),
      provider: 'cpu',
    },
  });
  recognizerPromise = attempt;
  attempt.catch(() => {
    if (recognizerPromise === attempt) recognizerPromise = null;
  });
  return attempt;
}

// Модель большая: загружаем её заранее, чтобы первое распознавание не ждало.
function warmUp() {
  try {
    getRecognizer().catch(() => {});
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
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples: audio });
  await recognizer.decodeAsync(stream);
  const text = (recognizer.getResult(stream).text || '').trim();
  if (HALLUCINATION.test(text.replace(/^[^\p{L}]+/u, ''))) return '';
  // Whisper ставит «…» в конце, когда речь кажется ему оборванной, — в сообщении это лишнее.
  return text.replace(/\s*(?:\.{2,}|…)+$/u, '');
}

module.exports = { transcribe, warmUp, idle, busy: () => running > 0 };
