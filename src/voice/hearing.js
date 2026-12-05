// Постоянный слух («Слушать постоянно»): Таси всё время слышит, что играет на компьютере
// (видео, аниме, стримы), и помнит, о чём там говорили последние минуты.
// Звук компьютера (loopback) уже приходит из окна чата для «Слышать звук компьютера». Здесь своя
// копия Silero VAD находит в нём речь, а Whisper распознаёт найденные куски по одному прямо на
// компьютере. Музыка без слов, игры и тишина до Whisper не доходят. Свой голос Таси не слышит:
// пока она говорит, окно чата звук не присылает.
// Нагрузка: распознаём не больше одного куска за раз, после каждого отдыхаем столько же, сколько
// распознавали (процессор занят не больше половины времени), очередь — максимум два свежих куска,
// а когда вы говорите с ней голосом, ваш микрофон распознаётся первым. Звук нигде не сохраняется,
// текст живёт только в памяти 15 минут.
const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { modelsDir } = require('../core/models');
const stt = require('./stt');

const RATE = 16000;
const KEEP_MS = 15 * 60 * 1000;
const MAX_LINES = 60;
const MAX_WAITING = 2;

let hooks = { settings: () => ({}), paused: () => '', nowPlaying: async () => [], onState: () => {}, onHeard: () => {} };
let on = false;
let vad = null;
let waiting = []; // { at, samples }
let draining = false;
let log = []; // { at, text, src }
let state = { running: false, reason: '' };
let lastDecodeMs = 0;
let media = { at: 0, line: '' };
let voiceAt = 0; // когда в колонках последний раз звучала речь (для «Смотреть вместе»: не говорить поверх героев)

function makeVad() {
  const model = path.join(modelsDir(), 'vad', 'silero_vad.onnx');
  if (!fs.existsSync(model)) throw new Error('модель определения речи не найдена (npm run fetch-models)');
  return new sherpa.Vad(
    {
      sileroVad: {
        model,
        threshold: 0.5,
        minSilenceDuration: 0.5, // в видео паузы короче, чем в живом разговоре
        minSpeechDuration: 0.4,
        maxSpeechDuration: 15, // непрерывную речь режем на куски по 15 с
        windowSize: 512,
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: false,
    },
    30
  );
}

function setState(running, reason = '') {
  if (state.running === running && state.reason === reason) return;
  state = { running, reason };
  hooks.onState(status());
}

// Кусок звука компьютера (моно, 16 кГц) из окна чата.
function feed(samples) {
  if (!on) return;
  const pause = hooks.paused();
  if (pause) {
    if (vad) vad.reset();
    waiting = [];
    return setState(false, pause);
  }
  try {
    vad = vad || makeVad();
  } catch (err) {
    return setState(false, err.message);
  }
  setState(true);
  vad.acceptWaveform(samples);
  if (vad.isDetected?.()) voiceAt = Date.now();
  while (!vad.isEmpty()) {
    voiceAt = Math.max(voiceAt, Date.now() - 500); // конец куска речи (если isDetected нет)
    const seg = vad.front(false);
    vad.pop();
    waiting.push({ at: Date.now() - Math.round((seg.samples.length / RATE) * 1000), samples: seg.samples });
  }
  if (waiting.length > MAX_WAITING) waiting = waiting.slice(-MAX_WAITING); // не успеваем — старое не важно
  drain();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const peak = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (on && waiting.length) {
      // Ваш голос в микрофон важнее: ждём, пока он распознается.
      while (on && stt.busy()) await sleep(300);
      const seg = waiting.shift();
      if (!seg || !on) break;
      if (peak(seg.samples) < 0.02) continue;
      const t0 = Date.now();
      let text = '';
      try {
        text = await stt.transcribe(seg.samples);
      } catch (err) {
        console.warn('hearing:', err?.message || err);
      }
      lastDecodeMs = Date.now() - t0;
      if (on && text) await remember(seg.at, text);
      await sleep(Math.min(5000, lastDecodeMs)); // отдых: процессор занят не больше половины времени
    }
  } finally {
    draining = false;
  }
}

// Whisper на шуме иногда выдаёт одно и то же или пару букв — такое не храним.
function junk(text, last) {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 3) return true;
  if (last && last.text === text && Date.now() - last.at < 60000) return true;
  return /^(музыка|аплодисменты|смех|♪+)$/i.test(letters);
}

async function remember(at, text) {
  const last = log[log.length - 1];
  if (junk(text, last)) return;
  // Что играет, спрашиваем у плеера Windows не чаще раза в минуту.
  if (Date.now() - media.at > 60000) {
    media.at = Date.now();
    try {
      const list = await hooks.nowPlaying();
      const m = list.find((x) => x.playing) || null;
      media.line = m ? `${m.artist ? m.artist + ' — ' : ''}${m.title} (${m.app})` : '';
    } catch {
      media.line = '';
    }
  }
  log.push({ at, text: text.slice(0, 400), src: media.line });
  log = log.filter((e) => Date.now() - e.at < KEEP_MS).slice(-MAX_LINES);
  hooks.onHeard();
}

const hhmm = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

// Распознанное за последние sec секунд одной строкой (для команды ЗВУК).
function recentText(sec) {
  const since = Date.now() - sec * 1000;
  return log
    .filter((e) => e.at >= since)
    .map((e) => e.text)
    .join(' ')
    .slice(-1500);
}

// Для системного промпта: что она слышала из колонок последние минуты.
function contextText() {
  if (!on) return '';
  const lines = [
    'Ты постоянно слышишь звук компьютера пользователя (он сам это включил): речь из видео, аниме, стримов и всего, что играет в колонках, ' +
      'распознаётся у него на компьютере и приходит тебе текстом. Твой собственный голос сюда не попадает.',
  ];
  const recent = log.filter((e) => Date.now() - e.at < KEEP_MS).slice(-25);
  if (recent.length) {
    lines.push('Что звучало (старое сверху; распознавание автоматическое, в иностранной речи и песнях бывает неточным или переведённым):');
    let src = null;
    let used = 0;
    const out = [];
    for (const e of recent.reverse()) {
      if (used > 2500) break;
      used += e.text.length;
      out.unshift(e);
    }
    for (const e of out) {
      if (e.src && e.src !== src) lines.push(`(играет: ${e.src})`);
      src = e.src;
      lines.push(`[${hhmm(e.at)}] ${e.text}`);
    }
    const ageS = Math.round((Date.now() - out[out.length - 1].at) / 1000);
    lines.push(ageS < 90 ? 'Речь звучит прямо сейчас.' : `Последняя речь была ${Math.round(ageS / 60)} мин назад, сейчас, похоже, тихо или музыка.`);
  } else if (state.reason) {
    lines.push(`Сейчас не слушаешь: ${state.reason}.`);
  } else {
    lines.push('Пока речи из колонок не было.');
  }
  lines.push(
    'Пользуйся этим естественно, как друг, который смотрит рядом: можешь вспомнить, что сказал персонаж, ответить, о чём видео, ' +
      'но не пересказывай без повода и не выдумывай того, чего в тексте нет.'
  );
  return lines.join('\n');
}

// Одна строка для того, чтобы заговорить первой: что звучало последние две минуты.
function latestLine() {
  const t = recentText(120);
  return t ? `из колонок последние минуты звучало: «${t.slice(-500)}»${media.line ? ` (играет: ${media.line})` : ''}` : '';
}

// Сколько миллисекунд в колонках нет речи (null — слух выключен или стоит на паузе, не знаем).
function quietMs() {
  return on && state.running ? Date.now() - voiceAt : null;
}

// Когда распознана последняя фраза из колонок (0 — ничего).
const lastHeardAt = () => log[log.length - 1]?.at || 0;

function status() {
  if (!on) return { on: false, text: 'выключено' };
  if (!state.running) return { on: true, running: false, text: `пауза: ${state.reason || 'нет звука'}` };
  return { on: true, running: true, text: `слушает${lastDecodeMs ? `, кусок речи за ${(lastDecodeMs / 1000).toFixed(1)} с` : ''}${log.length ? `, запомнено фраз: ${log.length}` : ''}` };
}

function init(h) {
  hooks = { ...hooks, ...h };
}

function forget() {
  waiting = [];
  log = [];
  media = { at: 0, line: '' };
  vad?.reset();
}

// Включить или выключить по настройкам.
function sync() {
  const s = hooks.settings();
  const want = Boolean(s.hearEnabled && s.hearAlways);
  if (want === on) return;
  on = want;
  if (on) {
    setState(false, 'ждёт звук');
  } else {
    forget();
    vad = null;
    state = { running: false, reason: '' };
    hooks.onState(status());
  }
}

// Окно чата перезапустило захват звука — недослушанный кусок забываем, услышанное остаётся.
function resetStream() {
  vad?.reset();
}

module.exports = { init, sync, feed, forget, resetStream, contextText, latestLine, recentText, quietMs, lastHeardAt, status, isOn: () => on };
