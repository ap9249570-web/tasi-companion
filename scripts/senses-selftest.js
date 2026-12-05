// Проверка глаз и ушей без запуска Tasi: npx electron scripts/senses-selftest.js
// Делает один снимок экрана и отправляет его ИИ со зрением из настроек Tasi, слушает звук компьютера 6 секунд
// (включите музыку или видео, чтобы проверить распознавание). Ничего не сохраняет.
const { app, BrowserWindow, session, screen } = require('electron');
const path = require('path');

app.setPath('userData', path.join(app.getPath('appData'), 'tasi'));
// Невидимое окно «очей» закрывается посреди проверки: без этого Electron решает, что окон нет, и выходит до проверки звука.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const senses = require('../src/senses/senses');
  const settings = { ...require('../src/core/settings').load(), seeEnabled: true, hearEnabled: true };
  const ok = (name, cond, extra = '') => {
    if (!cond) process.exitCode = 1;
    console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  };
  try {
    const t0 = Date.now();
    const wins = await senses.listWindows();
    ok('окна на экране', wins.length > 0, `${wins.length} шт., ${Date.now() - t0} мс; активное: ${wins.find((w) => w.fg)?.proc || '—'}`);
    console.log(`     процессы: ${[...new Set(wins.map((w) => w.proc))].join(', ')}`);
    ok('фильтр: «Сбербанк Онлайн — Google Chrome»', senses.isPrivate({ proc: 'chrome', cls: 'Chrome_WidgetWin_1', title: 'СберБанк Онлайн — Google Chrome' }));
    ok('фильтр: KeePass', senses.isPrivate({ proc: 'KeePassXC', cls: 'x', title: 'база' }));
    ok('фильтр: YouTube пропускает', !senses.isPrivate({ proc: 'chrome', cls: 'Chrome_WidgetWin_1', title: 'Lo-fi beats - YouTube — Google Chrome' }));
    const priv = wins.filter(senses.isPrivate);
    if (priv.length) console.log(`     сейчас открыты личные окна (снимок не будет сделан): ${priv.map((w) => w.proc).join(', ')}`);

    const t1 = Date.now();
    const media = await senses.nowPlaying();
    ok('плеер Windows читается', true, `${media.length} шт., ${Date.now() - t1} мс${media[0] ? `: ${media[0].app}, ${media[0].playing ? 'играет' : 'пауза'}` : ''}`);

    const t2 = Date.now();
    const look = await senses.run({ kind: 'ЭКРАН', arg: '' }, settings);
    ok(`снимок экрана → ИИ со зрением (${settings.provider})`, look.ok || /личное окно/.test(look.show || ''), `${Date.now() - t2} мс`);
    console.log('     ' + look.text.split('\n').slice(0, 3).join('\n     ').slice(0, 400));

    // Постоянные глаза: своя модель на видеокарте (Ollama) или облако.
    const eyes = require('../src/senses/eyes');
    const eng = await eyes.checkEngine(settings);
    ok('постоянные глаза: есть модель зрения', eng.kind !== 'none', eng.kind === 'local' ? `своя: ${eng.model}` : eng.kind === 'cloud' ? 'только облако (Ollama не найдена)' : '');
    // Быстрые кадры: невидимое окно держит поток экрана, главный процесс не стопорится.
    await eyes.screenSources(); // как в Tasi: список экранов берётся при запуске, а не на первом кадре
    session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
      eyes.screenSources().then((s) => cb(req.audioRequested ? { video: s[0], audio: 'loopback' } : { video: s[0] }));
    });
    {
      const display = screen.getPrimaryDisplay();
      let maxLag = 0;
      let lastBeat = Date.now();
      const beat = setInterval(() => {
        maxLag = Math.max(maxLag, Date.now() - lastBeat - 10);
        lastBeat = Date.now();
      }, 10);
      const times = [];
      let f = null;
      for (let i = 0; i < 6; i++) {
        const t = Date.now();
        f = await eyes.look(display, i % 2 ? 1024 : 0);
        times.push(Date.now() - t);
      }
      clearInterval(beat);
      ok('быстрые кадры через невидимое окно', f.fast && f.sig.length === 64 * 36 && f.jpeg.length > 1000, `${times.join('/')} мс, JPEG ${Math.round(f.jpeg.length / 1024)} КБ`);
      ok('главный поток не стопорится на кадрах', maxLag < 150, `макс. задержка ${maxLag} мс`);
      eyes.stop();
    }
    if (eng.kind === 'local') {
      const display = screen.getPrimaryDisplay();
      let prev = null;
      for (let i = 0; i < 4; i++) {
        const t = Date.now();
        const img = await eyes.grab(display, 1280);
        const tGrab = Date.now() - t;
        const sig = eyes.signature(img);
        const desc = await eyes.askLocal(eng.model, img.toJPEG(70).toString('base64'), '');
        console.log(`     кадр ${i + 1}: снимок ${tGrab} мс, модель ${Date.now() - t - tGrab} мс, изменение кадра ${prev ? eyes.frameDiff(sig, prev).toFixed(1) : '—'}`);
        ok(`кадр ${i + 1}: модель ответила текстом`, desc.length > 20);
        if (i === 3) console.log('     ' + desc.slice(0, 300));
        prev = sig;
      }
    }

    // Звук компьютера: так же, как в окне чата.
    session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
      eyes.screenSources().then((s) => cb({ video: s[0], audio: 'loopback' }));
    });
    const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, nodeIntegration: true, backgroundThrottling: false } });
    // Страница из файла, как окно чата: на about:blank захвата нет (navigator.mediaDevices пуст).
    await w.loadFile(path.join(__dirname, 'senses-selftest.html'));
    const r = await w.webContents.executeJavaScript(`(async () => {
      const s = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      s.getVideoTracks().forEach((t) => t.stop());
      const tracks = s.getAudioTracks().length;
      const ctx = new AudioContext({ sampleRate: 16000 });
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain(); mute.gain.value = 0;
      ctx.createMediaStreamSource(s).connect(node); node.connect(mute); mute.connect(ctx.destination);
      const parts = [];
      node.onaudioprocess = (e) => parts.push(...e.inputBuffer.getChannelData(0));
      await new Promise((r) => setTimeout(r, 6000));
      s.getTracks().forEach((t) => t.stop()); ctx.close();
      return { tracks, samples: parts };
    })()`);
    ok('звук компьютера захватывается', r.tracks > 0 && r.samples.length > 16000 * 4, `${(r.samples.length / 16000).toFixed(1)} с`);
    senses.feedAudio(new Float32Array(r.samples));
    const peak = r.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    console.log(`     громкость: ${peak.toFixed(3)}${peak < 0.01 ? ' (тишина — включите музыку или видео, чтобы проверить слова)' : ''}`);
    const t3 = Date.now();
    const hear = await senses.run({ kind: 'ЗВУК', arg: '' }, settings);
    ok('послушать (плеер + Whisper)', hear.ok, `${Date.now() - t3} мс`);
    console.log('     ' + hear.text.split('\n').slice(0, 2).join('\n     ').slice(0, 400));
  } catch (err) {
    ok('без ошибок', false, err?.stack || String(err));
  }
  app.exit(process.exitCode || 0);
});
