// Режим «Всегда слушать»: интерфейс присылает звук с микрофона кусками (моно, 16 кГц),
// Silero VAD находит в нём фразы (начало и конец речи), а мы отдаём их на распознавание.
const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('./models');

const RATE = 16000;
// VAD замечает речь с опозданием и съедает начало фразы — как раз короткое «Таси,».
// Поэтому храним недавний звук и добавляем к фразе полсекунды до найденного начала.
const PRE_ROLL = Math.round(0.5 * RATE);
const CUT_OFF = Math.round(0.25 * RATE); // речь с самого начала после сброса — обрывок
const HISTORY = 30 * RATE; // столько звука помним (не меньше максимальной длины фразы)

let vad = null;
let speaking = false; // VAD сейчас слышит речь
const starts = []; // когда началась каждая ещё не выданная фраза (Date.now())
let history = []; // последние куски звука: { at, samples }, at — номер первого отсчёта с начала
let fed = 0; // сколько отсчётов отдано VAD после сброса

function remember(samples) {
  history.push({ at: fed, samples });
  fed += samples.length;
  while (history.length > 1 && fed - history[1].at > HISTORY) history.shift();
}

// Звук с отсчёта from по to (не включая) из истории.
function slice(from, to) {
  const out = new Float32Array(Math.max(0, to - from));
  for (const { at, samples } of history) {
    const a = Math.max(from, at);
    const b = Math.min(to, at + samples.length);
    if (a < b) out.set(samples.subarray(a - at, b - at), a - from);
  }
  return out;
}

function getVad() {
  if (vad) return vad;
  const model = path.join(modelsDir(), 'vad', 'silero_vad.onnx');
  if (!fs.existsSync(model)) {
    throw new Error('модель определения речи не найдена. Переустановите Tasi или запустите npm run fetch-models.');
  }
  vad = new sherpa.Vad(
    {
      sileroVad: {
        model,
        threshold: 0.5,
        minSilenceDuration: 0.7, // такая пауза считается концом фразы
        minSpeechDuration: 0.3, // короче — щелчок или кашель, не речь
        maxSpeechDuration: 20, // длинный поток (телевизор) режем на куски
        windowSize: 512,
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: false,
    },
    30
  );
  return vad;
}

// Человек часто делает паузу посреди фразы («Что ты умеешь? Что… ещё можешь»). VAD считает
// паузу в 0,7 с концом фразы, поэтому законченную фразу мы ещё немного придерживаем: если за
// это время речь продолжилась, склеиваем обе части в одну. Итого фраза считается законченной
// после ~2 с тишины.
const HOLD = Math.round(1.5 * RATE);
const MAX_PHRASE = 25 * RATE; // Whisper берёт не больше 30 с звука за раз
let held = null; // законченная, но ещё не отданная фраза: { start, end, startedAt }

function release() {
  const h = held;
  held = null;
  const from = Math.max(h.start - PRE_ROLL, history[0]?.at ?? 0);
  return { samples: slice(from, h.end), startedAt: h.startedAt };
}

// Принимает кусок звука. Возвращает законченные фразы и то, слышна ли речь прямо сейчас.
function feed(samples) {
  const v = getVad();
  remember(samples);
  v.acceptWaveform(samples);
  const detected = v.isDetected();
  if (detected && !speaking) starts.push(Date.now() - 300);
  speaking = detected;
  const phrases = [];
  while (!v.isEmpty()) {
    // false: копия звука — внешние буферы в Electron запрещены
    const seg = v.front(false);
    v.pop();
    const startedAt = starts.shift() || Date.now();
    const end = seg.start + seg.samples.length;
    // Фраза началась ещё до сброса (человек заговорил, пока компаньон отвечал): у нас только
    // её хвост, вроде «…нож на три» вместо «умножь на три». Такой обрывок не отправляем.
    if (!held && seg.start < CUT_OFF) continue;
    if (held && seg.start - held.end <= HOLD && end - held.start <= MAX_PHRASE) {
      held.end = end; // продолжение после паузы
      continue;
    }
    if (held) phrases.push(release());
    held = { start: seg.start, end, startedAt };
  }
  // Пауза затянулась и речь не продолжилась — фраза закончена.
  if (held && !speaking && fed - held.end > HOLD) phrases.push(release());
  return { phrases, speaking, holding: Boolean(held) };
}

// Забыть недослушанное: после озвучки ответа, паузы или выключения.
function reset() {
  vad?.reset();
  speaking = false;
  history = [];
  fed = 0;
  held = null;
  starts.length = 0;
}

module.exports = { feed, reset };
