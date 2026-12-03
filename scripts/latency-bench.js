// Замер задержек голосовой цепочки: конец речи → распознавание → первый текст ИИ → первый звук.
// Запуск (на копии настроек, чтобы не трогать работающее приложение):
//   npx electron scripts/latency-bench.js --user-data-dir=<папка с settings.json и Local State> [--only=vad,stt,llm,tts] [--out=файл.json]
// Речь для замера синтезирует локальный голос Ирины, поэтому микрофон не нужен.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const only = (arg('only') || 'vad,stt,llm,tts').split(',');
const out = arg('out');
const RATE = 16000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.floor((s.length - 1) / 2)]) : null;
};

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

// Где лежит модуль после раскладки src по папкам.
const DIRS = { settings: 'core', chat: 'talk', memory: 'talk', tts: 'voice', stt: 'voice', listen: 'voice' };
const src = (m) => require(path.join(__dirname, '..', 'src', DIRS[m.replace(/[.]js$/, '')], m));

// Голос Ирины → 16 кГц моно.
async function speech(tts, text) {
  const { samples, sampleRate } = await tts.synthesize(text, 'irina', 1);
  const n = Math.floor((samples.length * RATE) / sampleRate);
  const outBuf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * sampleRate) / RATE;
    const j = Math.floor(x);
    const f = x - j;
    outBuf[i] = (samples[j] || 0) * (1 - f) + (samples[j + 1] || 0) * f;
  }
  // Обрезаем тишину по краям: важен момент, когда речь действительно кончилась.
  let a = 0;
  let b = outBuf.length;
  while (a < b && Math.abs(outBuf[a]) < 0.01) a++;
  while (b > a && Math.abs(outBuf[b - 1]) < 0.01) b--;
  return outBuf.slice(a, b);
}

const noise = (sec) => {
  const n = Math.round(sec * RATE);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (Math.random() - 0.5) * 0.002; // тихий фон комнаты
  return x;
};

const concat = (...parts) => {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const x = new Float32Array(total);
  let o = 0;
  for (const p of parts) (x.set(p, o), (o += p.length));
  return x;
};

// Подаём звук в реальном времени кусками, как это делает окно чата, и ждём готовую фразу (с текстом).
async function endpointRun(stt, listen, audio, speechEnd, chunk) {
  listen.reset();
  const t0 = now();
  let doneAt = null;
  let text = '';
  let phrases = 0;
  const pending = [];
  const onPhrase = (p) => {
    phrases++;
    pending.push(
      (async () => {
        const t = p.text != null ? p.text : await stt.transcribe(p.samples);
        if (doneAt == null) {
          doneAt = now();
          text = t;
        }
      })()
    );
  };
  for (let i = 0; i < audio.length && doneAt == null; i += chunk) {
    const due = t0 + ((i + chunk) / RATE) * 1000;
    await sleep(Math.max(0, due - now()));
    const res = listen.feed(audio.subarray(i, i + chunk));
    // Пробное распознавание во время паузы — как в главном процессе (src/main.js).
    if (res.check && listen.judge) {
      const { id, samples } = res.check;
      stt.transcribe(samples).then((t) => listen.judge(id, t, 'Таси'));
    }
    for (const p of res.phrases) onPhrase(p);
  }
  await Promise.all(pending);
  const endAt = t0 + (speechEnd / RATE) * 1000;
  return { ms: doneAt == null ? null : Math.round(doneAt - endAt), text, phrases };
}

async function run() {
  const settingsStore = src('settings.js');
  const tts = src('tts.js');
  const stt = src('stt.js');
  const listen = src('listen.js');
  const report = { at: new Date().toISOString() };
  const s = settingsStore.load();
  console.log(`провайдер ${s.provider}, модель ${s.nvidiaModel}, голос ${s.voice}, режим ${s.mode}`);

  const phrases = [
    'Таси, какая завтра будет погода в Москве?',
    'Расскажи, пожалуйста, что такое фотосинтез.',
    'Открой мне браузер и найди расписание поездов.',
  ];
  stt.warmUp(); // как в приложении: модель и подкладка «Слушай,» готовятся заранее
  await sleep(3000);
  const voice = [];
  for (const p of phrases) voice.push(await speech(tts, p));

  if (only.includes('stt')) {
    const t = now();
    await stt.transcribe(voice[0]);
    report.sttColdMs = Math.round(now() - t);
    const runs = [];
    for (const v of voice) {
      for (let k = 0; k < 2; k++) {
        const t1 = now();
        const text = await stt.transcribe(v);
        runs.push({ audioSec: +(v.length / RATE).toFixed(2), ms: Math.round(now() - t1), text });
      }
    }
    report.stt = { median: med(runs.map((r) => r.ms)), runs };
    console.log('STT', report.sttColdMs, 'холодный;', report.stt);
  }

  if (only.includes('vad')) {
    const chunk = Number(arg('chunk')) || 2048;
    const cases = [];
    for (const v of voice) {
      const audio = concat(noise(0.6), v, noise(4));
      cases.push({ kind: 'фраза', ...(await endpointRun(stt, listen, audio, 0.6 * RATE + v.length, chunk)) });
    }
    // Пауза посреди фразы (думает): должна склеиться в одну фразу, а не уйти половинкой.
    const a = await speech(tts, 'Слушай, а что');
    const b = await speech(tts, 'ты умеешь делать на компьютере?');
    const paused = concat(noise(0.6), a, noise(0.9), b, noise(4));
    cases.push({ kind: 'пауза 0,9 с внутри', ...(await endpointRun(stt, listen, paused, paused.length - 4 * RATE, chunk)) });
    report.endpoint = { chunk, median: med(cases.slice(0, 3).map((c) => c.ms)), cases };
    console.log('Конец речи → текст готов', report.endpoint);
  }

  if (only.includes('llm')) {
    const chatMod = src('chat.js');
    const memory = src('memory.js');
    if (s.memoryEnabled) s.memory = memory.promptBlock();
    const questions = [
      'Привет, как дела?',
      'Что такое фотосинтез?',
      'Посоветуй, что посмотреть вечером из аниме.',
      'Помоги спланировать завтрашний день: у меня учёба и тренировка.',
      'Расскажи что-нибудь интересное.',
    ];
    const runs = [];
    for (let round = 0; round < 2; round++) {
      for (const q of questions) {
        const session = new chatMod.ChatSession();
        const t = now();
        let first = null;
        let firstSentence = null;
        let text = '';
        const res = await session.send(s, q, (d) => {
          if (first == null) first = now() - t;
          text += d;
          if (firstSentence == null && /[.!?…\n]+["»)]?\s+\S/.test(text)) firstSentence = now() - t;
        });
        const total = now() - t;
        runs.push({
          q,
          firstTokenMs: Math.round(first),
          firstSentenceMs: Math.round(firstSentence ?? total),
          totalMs: Math.round(total),
          chars: (res.text || '').length,
          text: res.text,
        });
        console.log(runs.at(-1));
      }
    }
    report.llm = {
      model: s.provider === 'nvidia' ? s.nvidiaModel : chatMod.CLAUDE_MODEL,
      firstToken: med(runs.map((r) => r.firstTokenMs)),
      firstSentence: med(runs.map((r) => r.firstSentenceMs)),
      total: med(runs.map((r) => r.totalMs)),
      chars: med(runs.map((r) => r.chars)),
      runs,
    };
  }

  if (only.includes('tts')) {
    const voiceId = (s.voice || '').replace(/^neural:/, '');
    const lines = ['Привет! Рада тебя слышать.', 'Фотосинтез — это когда растения делают сахар из света, воды и углекислого газа.', 'Ага, поняла.'];
    const res = {};
    for (const id of [...new Set([voiceId, 'irina'])]) {
      const runs = [];
      for (let k = 0; k < 2; k++) {
        for (const line of lines) {
          const t = now();
          const opts = { fishKey: s.fishKey, fishVoice: s.fishVoice };
          let firstChunk = null;
          const r = tts.stream
            ? await tts.stream(`${line}${k ? ' ' : ''}`, id, Number(s.speechRate) || 1, opts, () => firstChunk == null && (firstChunk = now() - t))
            : await tts.synthesize(line, id, Number(s.speechRate) || 1, opts);
          // ms — когда можно начинать играть: первый кусок потока или готовая фраза целиком.
          runs.push({ line, ms: Math.round(firstChunk ?? now() - t), whole: Math.round(now() - t), warning: r.warning || '' });
        }
      }
      res[id] = { median: med(runs.map((r) => r.ms)), first: runs[0].ms, runs };
      console.log('TTS', id, res[id]);
    }
    report.tts = res;
  }

  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
  await stt.idle();
  app.exit(0);
}

app.whenReady().then(() =>
  run().catch((err) => {
    console.error(err);
    app.exit(1);
  })
);
