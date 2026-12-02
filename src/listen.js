// Голосовой ввод: интерфейс присылает звук с микрофона кусками (моно, 16 кГц), Silero VAD находит
// в нём фразы (начало и конец речи), а мы решаем, когда человек договорил, и отдаём фразу дальше.
// Работает и для «Всегда слушать», и для кнопки микрофона (запись сама заканчивается, когда замолчали).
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
let cutOff = CUT_OFF; // для кнопки микрофона 0: там речь с первой же секунды — не обрывок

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
        // Такая пауза — повод проверить, договорил ли человек. Короткая: дальше решаем по смыслу (см. HOLD).
        minSilenceDuration: 0.3,
        minSpeechDuration: 0.25, // короче — щелчок или кашель, не речь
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

// Когда фраза закончена. Раньше ждали ~2,2 с тишины на любую фразу. Теперь, как только VAD услышал
// паузу, фраза сразу уходит на пробное распознавание (оно быстрое, ~0,2 с). Если текст звучит законченно
// («Какая завтра погода?»), хватает QUICK тишины. Если оборвался на полуслове («Слушай, а что…»),
// ждём продолжения до HOLD и склеиваем обе части в одну фразу.
const QUICK = Math.round(0.55 * RATE);
const HOLD = Math.round(1.4 * RATE);
const MAX_PHRASE = 25 * RATE; // длиннее распознавать одним куском незачем
let held = null; // законченная, но ещё не отданная фраза: { start, end, startedAt, id, text, complete, asked }
let seq = 0;

// Слова, на которых фраза явно не кончается.
const HANGING = new Set(
  ('и а но или либо что чтобы как когда если потому поэтому зато хотя в во на с со к ко по за из у о об про для от до ' +
    'при над под через без ну это вот типа короче ещё еще так же мне меня мой моя мои мою твой твоя мы я ты он она они ' +
    'бы ли не ни очень самый самая какой какая какое какие который которая которые где куда чем the a an and or to of in on')
    .split(' ')
);

// Звучит ли распознанный текст законченной фразой. name — имя компаньона: «Таси…» без продолжения — ещё не всё.
function finished(text, name = '') {
  const t = String(text || '').trim();
  if (!t) return true; // шум без слов — ждать нечего
  if (/[,:;—–-]$/.test(t)) return false;
  const words = t.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\d]+/gu) || [];
  if (!words.length) return true;
  const last = words[words.length - 1];
  if (HANGING.has(last)) return false;
  if (name && last === String(name).toLowerCase().replace(/ё/g, 'е')) return false;
  return true;
}

function audioOf(h) {
  const from = Math.max(h.start - PRE_ROLL, history[0]?.at ?? 0);
  return slice(from, h.end);
}

function release() {
  const h = held;
  held = null;
  // text: распознанный текст ровно этого звука (если пробное распознавание успело), иначе null.
  return { samples: audioOf(h), startedAt: h.startedAt, text: h.text };
}

// Разбирает фразы, которые VAD уже выделил.
function drain(v, phrases) {
  while (!v.isEmpty()) {
    // false: копия звука — внешние буферы в Electron запрещены
    const seg = v.front(false);
    v.pop();
    const startedAt = starts.shift() || Date.now();
    const end = seg.start + seg.samples.length;
    // Фраза началась ещё до сброса (человек заговорил, пока компаньон отвечал): у нас только
    // её хвост, вроде «…нож на три» вместо «умножь на три». Такой обрывок не отправляем.
    if (!held && seg.start < cutOff) continue;
    if (held && seg.start - held.end <= HOLD && end - held.start <= MAX_PHRASE) {
      // продолжение после паузы: прежний пробный текст уже не про этот звук
      Object.assign(held, { end, id: ++seq, text: null, complete: false });
      continue;
    }
    if (held) phrases.push(release());
    held = { start: seg.start, end, startedAt, id: ++seq, text: null, complete: false, asked: 0 };
  }
}

// Принимает кусок звука. Возвращает законченные фразы, слышна ли речь прямо сейчас и, если надо,
// звук для пробного распознавания (check: { id, samples }) — его результат передают в judge().
function feed(samples) {
  const v = getVad();
  remember(samples);
  v.acceptWaveform(samples);
  const detected = v.isDetected();
  if (detected && !speaking) starts.push(Date.now() - 300);
  speaking = detected;
  const phrases = [];
  drain(v, phrases);
  let check = null;
  if (held && !speaking) {
    const silent = fed - held.end;
    if (silent > HOLD || (held.complete && silent > QUICK)) phrases.push(release());
    else if (held.asked !== held.id) {
      held.asked = held.id;
      check = { id: held.id, samples: audioOf(held) };
    }
  }
  return { phrases, speaking, holding: Boolean(held), check };
}

// Результат пробного распознавания фразы id. Если за это время речь не продолжилась, запоминаем текст:
// его отдадим вместе с фразой (второй раз распознавать не придётся) и по нему решим, договорил ли человек.
function judge(id, text, name) {
  if (!held || held.id !== id) return;
  held.text = text;
  held.complete = finished(text, name);
}

// Человек сам закончил запись (кнопка микрофона): отдаём всё, что успел сказать, не дожидаясь паузы.
function flush() {
  const v = getVad();
  v.flush();
  speaking = false;
  const phrases = [];
  drain(v, phrases);
  if (held) phrases.push(release());
  return phrases;
}

// Забыть недослушанное: после озвучки ответа, паузы или выключения. mic — началась запись по кнопке.
function reset(mic = false) {
  cutOff = mic ? 0 : CUT_OFF;
  vad?.reset();
  speaking = false;
  history = [];
  fed = 0;
  held = null;
  starts.length = 0;
}

module.exports = { feed, judge, flush, reset, finished };
