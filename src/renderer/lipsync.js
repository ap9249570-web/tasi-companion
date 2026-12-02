// Губы персонажа по настоящему звуку фразы.
// Звук режем на кусочки по LIP_STEP секунд. Для каждого кусочка считаем громкость (насколько открыт рот)
// и форманты — резонансы голоса, по которым слышно, какая это гласная. Из формант получаем форму рта:
// а, и, у, э, о (в VRM это aa, ih, ou, ee, oh). Персонаж проигрывает эту дорожку вместе со звуком.
'use strict';

const LIP_STEP = 0.03;
const LIP_SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'];
// Форманты гласных женского голоса (Гц, замерены на голосе Ирины): F1 — насколько открыт рот, F2 — вперёд или назад язык и губы.
const VOWELS = [
  [780, 1620], // а
  [345, 2650], // и
  [380, 900], // у
  [440, 2320], // э
  [620, 1150], // о
];

// Коэффициенты линейного предсказания (метод Левинсона — Дурбина). Их огибающая повторяет
// спектр без отдельных гармоник голоса, и на ней хорошо видны форманты.
function lpc(x, order) {
  const r = new Float64Array(order + 1);
  for (let k = 0; k <= order; k++) {
    let s = 0;
    for (let i = k; i < x.length; i++) s += x[i] * x[i - k];
    r[k] = s;
  }
  if (r[0] <= 0) return null;
  r[0] *= 1.0001; // чуть-чуть «шума», чтобы расчёт не разваливался на чистых тонах
  const a = new Float64Array(order + 1);
  a[0] = 1;
  let err = r[0];
  for (let i = 1; i <= order; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    const prev = a.slice();
    for (let j = 1; j < i; j++) a[j] = prev[j] + k * prev[i - j];
    a[i] = k;
    err *= 1 - k * k;
    if (err <= 0) return null;
  }
  return a;
}

// Две самые заметные вершины огибающей LPC: первая и вторая форманты.
function formants(a, sr) {
  const freqs = [];
  const pw = [];
  for (let f = 150; f <= 3400; f += 25) {
    const w = (2 * Math.PI * f) / sr;
    let re = 0;
    let im = 0;
    for (let k = 0; k < a.length; k++) {
      re += a[k] * Math.cos(w * k);
      im -= a[k] * Math.sin(w * k);
    }
    freqs.push(f);
    pw.push(-Math.log(re * re + im * im + 1e-12));
  }
  const peaks = [];
  for (let i = 1; i < pw.length - 1; i++) {
    if (pw[i] > pw[i - 1] && pw[i] >= pw[i + 1]) peaks.push(freqs[i]);
  }
  const f1 = peaks.find((f) => f >= 250 && f <= 1150);
  if (!f1) return null;
  const f2 = peaks.find((f) => f > f1 + 200 && f >= 700 && f <= 3200);
  // Нет второй вершины — у «у» и «о» она сливается с первой: считаем её рядом.
  return [f1, f2 || f1 * 1.7];
}

// Насколько кусочек похож на каждую гласную (сумма весов = 1).
function vowelWeights(f1, f2, scale) {
  const w = VOWELS.map(([p1, p2]) => {
    const d1 = Math.log((f1 * scale) / p1) / 0.28;
    const d2 = Math.log((f2 * scale) / p2) / 0.22;
    return Math.exp(-(d1 * d1 + d2 * d2) / 2);
  });
  const sum = w.reduce((s, v) => s + v, 0);
  if (sum < 1e-6) return null;
  return w.map((v) => v / sum);
}

// Дорожка для губ: env — открытие рта 0..1, vis — веса форм рта [а, и, у, э, о] на каждый кусочек.
function lipTrack(buf) {
  const data = buf.getChannelData(0);
  const srcRate = buf.sampleRate;
  // Форманты ищем в звуке около 11 кГц: выше них ничего нужного нет, а считать в разы быстрее.
  const dec = Math.max(1, Math.round(srcRate / 11025));
  const sr = srcRate / dec;
  const hop = Math.max(1, Math.round(srcRate * LIP_STEP));
  const win = Math.round(sr * 0.032);
  const hamming = Float64Array.from({ length: win }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (win - 1)));
  const frame = new Float64Array(win);
  const rms = [];
  const fm = [];
  let max = 0;
  for (let start = 0; start < data.length; start += hop) {
    const end = Math.min(data.length, start + hop);
    let sum = 0;
    for (let j = start; j < end; j++) sum += data[j] * data[j];
    const v = Math.sqrt(sum / (end - start));
    rms.push(v);
    max = Math.max(max, v);
    // Окно с центром в середине кусочка, с прореживанием и подъёмом верхов (как делают для речи).
    const mid = start + hop / 2;
    let prev = 0;
    for (let i = 0; i < win; i++) {
      const at = Math.round(mid + (i - win / 2) * dec);
      let s = 0;
      if (at >= 0 && at + dec <= data.length) {
        for (let d = 0; d < dec; d++) s += data[at + d];
        s /= dec;
      }
      frame[i] = (s - 0.95 * prev) * hamming[i];
      prev = s;
    }
    const a = v > 1e-4 ? lpc(frame, 12) : null;
    fm.push(a ? formants(a, sr) : null);
  }
  const env = rms.map((v) => {
    if (!max) return 0;
    // Тихое считаем закрытым ртом, громкое — открытым, середина плавно.
    const x = (v / max - 0.12) / 0.6;
    return Math.round(Math.max(0, Math.min(1, x)) * 100) / 100;
  });
  // Голоса бывают выше и ниже (у «Аниме» всё выше на треть): подгоняем под среднюю женскую речь.
  const mids = fm.filter((f, i) => f && env[i] > 0.25).map(([f1, f2]) => Math.sqrt(f1 * f2)).sort((x, y) => x - y);
  const scale = mids.length ? Math.max(0.7, Math.min(1.35, 1000 / mids[mids.length >> 1])) : 1;
  const vis = fm.map((f, i) => {
    const w = f && env[i] > 0.05 ? vowelWeights(f[0], f[1], scale) : null;
    return w ? w.map((x) => Math.round(x * 100) / 100) : null;
  });
  return { env, vis, step: LIP_STEP };
}

// Системный голос Windows звук не отдаёт. Зато он говорит, какое слово сейчас произносит:
// по буквам слова строим такую же дорожку (гласная — рот открыт нужной формой, согласная — прикрыт).
const LETTER_SHAPE = { а: 0, я: 0, и: 1, ы: 1, й: 1, у: 2, ю: 2, э: 3, е: 3, о: 4, ё: 4 };
const CLOSED = new Set('мбпв'.split('')); // губы смыкаются
function wordTrack(word, rate = 1) {
  const letters = word.toLowerCase().replace(/[^а-яё]/g, '').split('');
  const env = [];
  const vis = [];
  const per = Math.max(1, Math.round(0.075 / (rate || 1) / LIP_STEP));
  for (const ch of letters) {
    const shape = LETTER_SHAPE[ch];
    for (let k = 0; k < per; k++) {
      if (shape !== undefined) {
        env.push(ch === 'й' ? 0.3 : 0.85);
        vis.push(LIP_SHAPES.map((_, s) => (s === shape ? 1 : 0)));
      } else {
        env.push(CLOSED.has(ch) ? 0 : 0.25);
        vis.push(null);
      }
    }
  }
  return { env, vis, step: LIP_STEP };
}

window.lipsync = { lipTrack, wordTrack };
