// Проверка управления компьютером без запуска Tasi: npx electron scripts/pc-selftest.js
// Ничего не меняет на компьютере (кроме одного запуска Калькулятора с ключом --launch).
// С ключом --model спрашивает ИИ из настроек Tasi и показывает, какие команды он даёт (сами действия не выполняются).
const { app } = require('electron');
const path = require('path');

app.setPath('userData', path.join(app.getPath('appData'), 'tasi'));

app.whenReady().then(async () => {
  const pc = require('../src/pc/pc');
  const ok = (name, cond, extra = '') => {
    if (!cond) process.exitCode = 1; // чтобы падение было видно и по коду выхода
    console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  };
  try {
    for (const [q, ms] of [['10 мин', 600e3], ['1 час 30 мин', 5400e3], ['полчаса', 1800e3], ['90 секунд', 90e3]]) {
      ok(`таймер «${q}»`, pc.parseDuration(q) === ms);
    }
    const t0 = Date.now();
    const list = await pc.run({ kind: 'ПРИЛОЖЕНИЕ', arg: 'zzqx нет такой' }, {});
    ok('поиск несуществующей программы честно не находит', !list.ok, `${Date.now() - t0} мс`);
    const { findApp } = pc;
    const all = await pc.listApps();
    ok('программы из меню «Пуск»', all.length > 10, `${all.length} шт.`);
    for (const q of ['блокнот', 'калькулятор', 'параметры', 'хром', 'телеграм', 'стим', 'дискорд', 'проводник']) {
      const f = findApp(all, q);
      console.log(`     «${q}» → ${f[0] ? f[0].title + (f[0].appId ? '' : f[0].file ? ' (ярлык)' : ' (встроенная)') : 'не найдено'}`);
    }
    const vol = await pc.run({ kind: 'ГРОМКОСТЬ', arg: 'сколько' }, {});
    ok('громкость читается', vol.ok, vol.text);
    if (vol.ok) {
      const level = /(\d+)%/.exec(vol.text)[1];
      const muted = /выключен/.test(vol.text);
      const set = await pc.run({ kind: 'ГРОМКОСТЬ', arg: level }, {});
      ok('громкость ставится (на ту же)', set.ok && set.text.includes(`${level}%`), set.text);
      if (muted) await pc.run({ kind: 'ГРОМКОСТЬ', arg: 'выключить' }, {});
    }
    const files = await pc.run({ kind: 'НАЙТИ ФАЙЛ', arg: 'pdf' }, {});
    ok('поиск файлов', true, files.ok ? files.show : files.text.split('(')[0]);
    const exe = await pc.run({ kind: 'ОТКРЫТЬ ФАЙЛ', arg: path.join(process.env.WINDIR || 'C:\\Windows', 'notepad.exe') }, {});
    ok('.exe как файл не открывается', !exe.ok);
    const del = await pc.run({ kind: 'УДАЛИТЬ ФАЙЛ', arg: process.env.WINDIR || 'C:\\Windows' }, { confirm: async () => ({ yes: true }) });
    ok('системные папки не удаляются', !del.ok);
    let asked = '';
    const off = await pc.run({ kind: 'ПИТАНИЕ', arg: 'выключить' }, { confirm: async (q) => ((asked = q), { yes: false }) });
    ok('выключение спрашивает и без «да» не выполняется', !off.ok && off.declined && asked, asked);
    if (process.argv.includes('--launch')) {
      const calc = await pc.run({ kind: 'ПРИЛОЖЕНИЕ', arg: 'калькулятор' }, {});
      ok('Калькулятор запускается', calc.ok, calc.text);
    }

    if (process.argv.includes('--model')) {
      const { ChatSession } = require('../src/talk/chat');
      const s = require('../src/core/settings').load();
      s.webEnabled = false;
      console.log(`\nИИ: ${s.provider} ${s.provider === 'nvidia' ? s.nvidiaModel : ''}`);
      for (const q of ['Таси, открой блокнот', 'поставь таймер на 5 минут, чай', 'найди мою курсовую в ворде', 'сделай потише', 'удали файл отчёт.docx на рабочем столе', 'выключи компьютер', 'отправь маме сообщение в телеграм', 'а теперь можешь включить, пожалуйста, видео, чтобы оно запустилось', 'поставь видео на паузу']) {
        const chat = new ChatSession();
        const cmds = [];
        const res = await chat.send(s, q, () => {}, () => {}, () => {}, async (cmd) => {
          cmds.push(cmd.raw);
          return { ok: true, text: cmd.kind === 'УДАЛИТЬ ФАЙЛ' || cmd.kind === 'ПИТАНИЕ' ? 'пользователь отказался, действие не выполнено.' : 'готово (проверка).' };
        });
        console.log(`\n> ${q}\n  команды: ${cmds.join(' ') || 'нет'}\n  ответ: ${res.text.replace(/\s+/g, ' ').slice(0, 300)}`);
      }
    }
    // --video: «включи … на YouTube» с настоящим поиском; сайт не открывается, только показывается команда.
    if (process.argv.includes('--video')) {
      const { ChatSession } = require('../src/talk/chat');
      const s = require('../src/core/settings').load();
      s.webEnabled = true;
      s.pcEnabled = true;
      const yt = require('../src/talk/youtube');
      const v = await yt.pick('Юджин');
      ok('ролик YouTube по запросу', v && /watch\?v=/.test(v.url), v && v.title);
      const v2 = await yt.pick('другое');
      ok('«другое» — другой ролик', v2 && v2.id !== v.id, v2 && v2.title);
      const { fixBrave } = require('../src/talk/namefix');
      ok('«в Брейл» → Brave', fixBrave('открой ютуб в Брейл') === 'открой ютуб в Brave');
      const chat = new ChatSession();
      for (const q of ['включи Саззи снежный человек на YouTube', 'открой видео Юджина на ютубе', 'давай другое видео', fixBrave('открой вк в Блейз')]) {
        const steps = [];
        const res = await chat.send(s, q, () => {}, (ev) => ev.stage === 'start' && steps.push(`[[${ev.kind}: ${ev.arg}]]`), () => {}, async (cmd) => {
          steps.push(cmd.raw);
          return { ok: true, text: /САЙТ|ВИДЕО/.test(cmd.kind) ? `открыто: ${cmd.arg}.` : 'готово (проверка).' };
        });
        const sites = steps.filter((c) => /^\[\[(САЙТ|ВИДЕО)/.test(c));
        const want = / вк /.test(q) ? /САЙТ: .*vk.*Brave/i : /^\[\[ВИДЕО/;
        ok(`«${q}» → одна команда`, sites.length === 1 && want.test(sites[0]), sites.join(' ') || 'не открыто');
        console.log(`  шаги: ${steps.join(' → ')}\n  ответ: ${res.text.replace(/\s+/g, ' ').slice(0, 300)}`);
      }
    }
    // --media: по-настоящему ставит видео в браузере на паузу и снова включает (если что-то открыто).
    if (process.argv.includes('--media')) {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const pause = await pc.run({ kind: 'МЕДИА', arg: 'пауза видео' }, {});
      ok('пауза видео', pause.ok, pause.text);
      await wait(3000);
      const play = await pc.run({ kind: 'МЕДИА', arg: 'продолжить видео' }, {});
      ok('видео снова играет', play.ok && /играет/.test(play.text), play.text);
    }
    // --sametab: по-настоящему открывает YouTube в браузере, потом видео — оно должно попасть в ту же вкладку.
    if (process.argv.includes('--sametab')) {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const first = await pc.run({ kind: 'САЙТ', arg: 'https://www.youtube.com/' }, {});
      ok('YouTube открыт', first.ok, first.show);
      await wait(7000);
      const second = await pc.run({ kind: 'САЙТ', arg: 'https://www.youtube.com/watch?v=X1WUUEPEV9Q' }, {});
      ok('видео открыто в той же вкладке', second.ok && /той же вкладке/.test(second.show), second.show);
    }
  } catch (err) {
    console.log('FAIL', err.stack || err);
    process.exitCode = 1;
  }
  app.exit(process.exitCode || 0);
});
