// Голосовой ввод: интерфейс присылает звук с микрофона кусками (моно, 16 кГц), Silero VAD находит
// в нём фразы (начало и конец речи), а мы решаем, когда человек договорил, и отдаём фразу дальше.
// Работает и для «Всегда слушать», и для кнопки микрофона (запись сама заканчивается, когда замолчали).
const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('../core/models');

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
const LONG_HOLD = 4 * RATE; // человек сам попросил подождать («секунду», «дай подумать»)
const MAX_PHRASE = 25 * RATE; // длиннее распознавать одним куском незачем
let held = null; // законченная, но ещё не отданная фраза: { start, end, startedAt, id, text, complete, long, drawl, asked }
let seq = 0;

// Слова, на которых фраза явно не кончается.
const HANGING = new Set(
  ('и а но или либо что чтобы как когда если потому поэтому зато хотя в во на с со к ко по за из у о об про для от до ' +
    'при над под через без ну это вот типа короче ещё еще так же мне меня мой моя мои мою твой твоя мы я ты он она они ' +
    'бы ли не ни очень самый самая какой какая какое какие который которая которые где куда чем ' +
    'между после перед около вместо кроме среди причем притом чтоб будто словно например общем допустим ' +
    'слушай смотри знаешь представь представляешь the a an and or to of in on')
    .split(' ')
);

// Звуки раздумья: «э», «эээ», «эм», «ммм», «хм».
const FILLER = /^(э+м*|м{2,}|х+м+|а+м+)$/;
// Человек сам просит подождать: ждём продолжения дольше обычного (LONG_HOLD).
const WAIT = /(подожди|погоди|секунд\S*|сек|минут(ку|очку)|(сейчас|щас) (подумаю|скажу|вспомню|соображу)|дай(те)? (подумать|вспомнить|соображу)|как (бы )?(это )?сказать|как его|как же (это|его))[\s.,!?…]*$/;

function asksToWait(text) {
  return WAIT.test(String(text || '').toLowerCase().replace(/ё/g, 'е'));
}

// Тянет ли человек последний звук на ровной ноте («и-и-и…», «та-а-ак…»): так говорят, когда задумались,
// а законченную фразу голос обычно роняет вниз. Смотрим 0,4 с перед концом речи: всё это время звучит
// голос (не согласные), громкость держится, высота тона почти не меняется и не падает.
function drawl(samples) {
  const F = 320; // 20 мс
  const n = Math.floor(samples.length / F);
  if (n < 24) return false;
  const rms = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let j = i * F; j < (i + 1) * F; j++) e += samples[j] * samples[j];
    rms[i] = Math.sqrt(e / F);
  }
  let peak = 0;
  for (const r of rms) peak = Math.max(peak, r);
  if (peak < 1e-3) return false;
  let last = n - 1;
  while (last > 0 && rms[last] < 0.15 * peak) last--; // конец речи: дальше тишина
  const from = last - 19; // 20 кадров = 0,4 с
  if (from < 1) return false;
  const pitches = [];
  for (let i = from; i <= last; i++) {
    if (rms[i] < 0.25 * peak) return false; // громкость проваливается — это слоги, а не протяжный звук
    // Высота тона по автокорреляции окна 40 мс: задержки 40–200 отсчётов (80–400 Гц).
    const a = (i - 1) * F;
    let best = 0;
    let lag = 0;
    for (let L = 40; L <= 200; L++) {
      let c = 0;
      let e1 = 0;
      let e2 = 0;
      for (let j = a; j < a + 2 * F - L; j++) {
        c += samples[j] * samples[j + L];
        e1 += samples[j] * samples[j];
        e2 += samples[j + L] * samples[j + L];
      }
      const r = c / Math.sqrt(e1 * e2 + 1e-12);
      if (r > best) [best, lag] = [r, L];
    }
    if (best > 0.6) pitches.push(RATE / lag);
  }
  if (pitches.length < 17) return false; // местами не голос: шипящие, взрывные — обычный конец слова
  const sorted = [...pitches].sort((x, y) => x - y);
  const mid = sorted[pitches.length >> 1];
  if (pitches.filter((f) => Math.abs(f - mid) > 0.12 * mid).length > 3) return false; // тон гуляет
  const avg = (xs) => xs.reduce((x, y) => x + y, 0) / xs.length;
  return avg(pitches.slice(-5)) > 0.92 * avg(pitches.slice(0, 5)); // тон не падает к концу
}

// Звучит ли распознанный текст законченной фразой. name — имя компаньона: «Таси…» без продолжения — ещё не всё.
function finished(text, name = '') {
  const t = String(text || '').trim();
  if (!t) return true; // шум без слов — ждать нечего
  if (/[,:;—–-]$/.test(t)) return false;
  const words = t.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\d]+/gu) || [];
  if (!words.length) return true;
  const last = words[words.length - 1];
  if (HANGING.has(last) || FILLER.test(last)) return false;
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
    // Эхо её же «угу» из колонок (если эхоподавление его пропустило) — не речь человека.
    if (echo && seg.start >= echo.from && end <= echo.to) continue;
    if (held && seg.start - held.end <= (held.long ? LONG_HOLD : HOLD) && end - held.start <= MAX_PHRASE) {
      // продолжение после паузы: прежний пробный текст уже не про этот звук
      Object.assign(held, { end, id: ++seq, text: null, complete: false, long: false, drawl: false });
      continue;
    }
    if (held) phrases.push(release());
    held = { start: seg.start, end, startedAt, id: ++seq, text: null, complete: false, long: false, drawl: false, asked: 0 };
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
  let react = null;
  if (held && !speaking) {
    const silent = fed - held.end;
    if (silent > (held.long ? LONG_HOLD : HOLD) || (held.complete && silent > QUICK)) phrases.push(release());
    else if (held.asked !== held.id) {
      held.asked = held.id;
      check = { id: held.id, samples: audioOf(held) };
    } else react = backchannel(silent);
  }
  return { phrases, speaking, holding: Boolean(held), check, react };
}

// Результат пробного распознавания фразы id. Если за это время речь не продолжилась, запоминаем текст:
// его отдадим вместе с фразой (второй раз распознавать не придётся) и по нему решим, договорил ли человек.
function judge(id, text, name) {
  if (!held || held.id !== id) return;
  held.text = text;
  held.long = asksToWait(text);
  // Интонацию смотрим здесь, а не до распознавания: так она не задерживает его старт. Хватает последней секунды.
  held.drawl = drawl(slice(Math.max(held.start, held.end - RATE), held.end));
  held.complete = !held.drawl && !held.long && finished(text, name);
}

// ---- Короткие реакции слушателя («угу», «понимаю») ----
// Человек говорит долго и задумался посреди мысли (текст оборван, отвечать рано): изредка даём знать,
// что слушаем. Без ИИ: слово по смыслу уже распознанного. Лучше промолчать, чем «угукать» на каждую паузу.
const BC_PAUSE = Math.round(0.6 * RATE); // только в паузе, не поверх речи
const BC_SPEECH = Math.round(2.5 * RATE); // после короткой фразы реакция не нужна
const BC_GAP = 15000; // не чаще раза в 15 с
const BC_CHANCE = 0.5;
let bcAt = 0;
let bcLast = '';
let echo = null; // { from, to }: отсчёты, где в микрофоне может быть её «угу»

function reaction(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const words = /(не (работает|получается|могу|выходит|успеваю)|проблем|слома|ошибк|устал|груст|плохо|тяжело|болит|бесит|надоел|сложно|никак|обидно|страшно)/.test(t)
    ? ['понимаю', 'м-м, понимаю']
    : /(представляешь|прикинь|оказывается|вдруг|внезапно|неожиданно|офигеть|прикол)/.test(t)
      ? ['ого', 'интересно']
      : ['угу', 'ага', 'м-м'];
  const pick = words.filter((w) => w !== bcLast);
  return (bcLast = pick[Math.floor(Math.random() * pick.length)]);
}

function backchannel(silent) {
  const h = held;
  if (h.bc === h.id || h.text == null || h.complete || silent < BC_PAUSE) return null;
  if (h.end - h.start < BC_SPEECH || Date.now() - bcAt < BC_GAP) return null;
  h.bc = h.id; // одна попытка на паузу
  if (Math.random() > BC_CHANCE) return null;
  bcAt = Date.now();
  return { word: reaction(h.text), text: h.text };
}

// Её «угу» звучит ms миллисекунд: речь в микрофоне за это время не считаем словами человека.
function echoed(ms) {
  echo = { from: fed, to: fed + Math.round(((ms + 300) / 1000) * RATE) };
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
  echo = null;
  starts.length = 0;
}

// ---- Перебивание (barge-in) ----
// Пока компаньон говорит или думает, окно чата присылает звук микрофона сюда маленькими кусками (32 мс)
// и само решает по громкости, не эхо ли это её голоса. Отдельный Silero VAD отвечает на другой вопрос:
// речь ли это вообще (а не стук клавиатуры, кашель или музыка). Свой экземпляр, чтобы не сбить
// основной: тот в это время ничего не получает.
let bargeVad = null;

function getBargeVad() {
  if (bargeVad) return bargeVad;
  const model = path.join(modelsDir(), 'vad', 'silero_vad.onnx');
  if (!fs.existsSync(model)) throw new Error('модель определения речи не найдена');
  bargeVad = new sherpa.Vad(
    {
      sileroVad: {
        model,
        threshold: 0.5,
        minSilenceDuration: 0.1,
        minSpeechDuration: 0.15, // сколько речи подряд нужно, чтобы сказать «да, говорят»
        maxSpeechDuration: 20,
        windowSize: 512,
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: false,
    },
    30 // её голос в микрофоне — тоже речь, отрезок может тянуться до maxSpeechDuration
  );
  return bargeVad;
}

// Кусок звука → слышна ли сейчас речь.
function bargeFeed(samples) {
  const v = getBargeVad();
  v.acceptWaveform(samples);
  const detected = v.isDetected();
  while (!v.isEmpty()) v.pop(); // сами фразы не нужны, только «говорят ли сейчас»
  return detected;
}

function bargeReset() {
  bargeVad?.reset();
}

module.exports = { feed, judge, flush, reset, finished, asksToWait, drawl, reaction, echoed, bargeFeed, bargeReset };
