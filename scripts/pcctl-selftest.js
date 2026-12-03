// npm run test:pcctl — временные файлы и синтетические события, без запуска рабочего стола.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const checkout = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(checkout, '.pcctl-test-'));
const ROOT = path.join(fixture, 'documents');
const DATA = path.join(fixture, 'profile');
fs.mkdirSync(ROOT);
fs.mkdirSync(DATA);
delete process.env.OneDrive;

const shellEvents = [];
if (!process.versions.electron) {
  const app = {
    getPath: (key) => key === 'userData' ? DATA : path.join(fixture, key),
    getAppPath: () => path.join(fixture, 'application'),
    setPath() {},
    whenReady: () => Promise.resolve(),
    // Выходим сразу: фоновые процессы (PowerShell) иначе держат проверку бесконечно.
    exit: (code) => process.exit(code),
  };
  const shell = {
    openPath: async (p) => { shellEvents.push(['open', p]); return ''; },
    showItemInFolder: (p) => shellEvents.push(['show', p]),
  };
  require.cache[require.resolve('electron')] = { exports: { app, shell } };
}
const { app } = require('electron');
app.setPath('userData', DATA);
app.setPath('documents', ROOT);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra = '') => {
  if (!cond) failed++;
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + String(extra).replace(/\s+/g, ' ').slice(0, 220) : ''}`);
};

function writeSettings(patch) {
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ pcEnabled: true, pcFiles: true, ...patch }, null, 2), 'utf8');
}
const ALL_ON = { pcControl: true, pcOpen: true, pcMinimize: true, pcCloseTab: true, pcCloseWindow: true, pcMove: true, pcOrganize: true, pcMkdir: true, pcStrict: true };

// Тестовое окно: отдельный процесс Electron, отвечает в stdout.
function testWindow(title, x, y) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.TASI_PCCTL_TEST_PIDS;
  const cmdFile = path.join(DATA, `cmd-${x}-${y}.jsonl`);
  fs.writeFileSync(cmdFile, '');
  const child = spawn(process.execPath, [path.join(__dirname, 'pcctl-testwin.js'), `--title=${title}`, `--x=${x}`, `--y=${y}`, `--cmd=${cmdFile}`], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
  const events = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) {
      try {
        events.push(JSON.parse(l));
      } catch {}
    }
  });
  const w = {
    child,
    events,
    exited: false,
    send: (cmd) => !w.exited && fs.appendFileSync(cmdFile, JSON.stringify(cmd) + '\n'),
    has: (pred) => events.some(pred),
    async until(pred, ms = 5000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (events.some(pred)) return true;
        await wait(50);
      }
      return false;
    },
  };
  child.on('exit', () => (w.exited = true));
  return w;
}

app.whenReady().then(async () => {
  const wins = [];
  try {
    // ---------- окна-подопытные (только с --windows) ----------
    const withWindows = process.versions.electron && process.argv.includes('--windows');
    if (withWindows) {
      wins.push(testWindow('Смешные котики - YouTube — Tasi test', 40, 40), testWindow('Курсовая — Tasi test', 40, 240));
      for (const w of wins) await w.until((e) => e.ready, 15000);
      for (const w of wins) w.info = w.events.find((e) => e.ready);
      process.env.TASI_PCCTL_TEST_PIDS = wins.map((w) => w.info.pid).join(',');
    } else {
      process.env.TASI_PCCTL_TEST_PIDS = '999999999'; // ни одного настоящего окна
    }

    const pc = require('../src/pc/pc');
    const play = require('../src/pc/pcplay');
    const yes = { confirm: async () => ({ yes: true }) };
    let asked = '';
    const yesLog = { confirm: async (q, d) => ((asked = `${q}\n${d}`), { yes: true }) };

    // ---------- 1. выключатели ----------
    writeSettings({});
    const s0 = require('../src/core/settings').load();
    ok('по умолчанию «Хозяйничать» выключено', s0.pcControl === false);
    ok('по умолчанию выключены все отдельные действия', s0.pcOpen === false && ['pcMinimize', 'pcCloseTab', 'pcCloseWindow', 'pcMove', 'pcOrganize', 'pcMkdir', 'pcStrict'].every((k) => s0[k] === false));
    const playKinds = Object.keys(play.COMMANDS);
    ok('без разрешения модель этих команд не видит', !pc.kinds(s0).some((k) => playKinds.includes(k)));
    ok('без разрешения подсказка о них молчит', !/ЗАКРЫТЬ ВКЛАДКУ|РАЗОБРАТЬ ПАПКУ/.test(pc.hint(s0)));
    for (const kind of playKinds) {
      const r = await pc.run({ kind, arg: `${ROOT} | x` }, yes);
      ok(`выключено → ${kind} отказ`, !r.ok && /выключено|не разрешено/.test(r.text), r.text);
    }
    writeSettings({ pcControl: true });
    const r1 = await pc.run({ kind: 'ПЕРЕМЕСТИТЬ', arg: 'a | b' }, yes);
    ok('главный включён, перемещение не разрешено → отказ', !r1.ok && /не разрешено/.test(r1.text), r1.text);
    writeSettings({ ...ALL_ON, pcEnabled: false });
    ok('управление компьютером выключено → команд нет', pc.kinds(require('../src/core/settings').load()).length === 0);
    writeSettings(ALL_ON);
    const settings = require('../src/core/settings');
    const sOn = settings.save(ALL_ON);
    ok('разрешения сохраняются после загрузки', Object.keys(ALL_ON).every(k => settings.load()[k] === true));
    ok('всё разрешено → все команды видны', playKinds.every((k) => pc.kinds(sOn).includes(k)));

    // ---------- 2. защищённые пути ----------
    const home = os.homedir();
    const bad = [
      process.env.SystemRoot || 'C:\\Windows',
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers'),
      'C:\\Program Files',
      'C:\\Program Files (x86)\\Common Files',
      'C:\\ProgramData',
      process.env.APPDATA,
      path.join(home, 'AppData', 'Local', 'Temp'),
      path.join(home, '.ssh'),
      'C:\\',
      'D:\\',
      home,
      app.getAppPath(),
      path.join(app.getAppPath(), 'src'),
      DATA,
    ];
    for (const p of bad) ok(`защищено: ${p}`, Boolean(play.guard(p, 'item')), play.guard(p, 'item'));
    ok('рабочий стол целиком не двигается', Boolean(play.guard(app.getPath('desktop'), 'item')));
    ok('в рабочий стол класть можно', !play.guard(app.getPath('desktop'), 'place'));
    ok('во всей домашней папке не раскладываем', Boolean(play.guard(home, 'place')));

    // Готовим подопытную папку.
    const mess = path.join(ROOT, 'Загрузки-тест');
    fs.mkdirSync(mess);
    const files = ['фото.jpg', 'скрин.png', 'курсовая.docx', 'отчёт.pdf', 'песня.mp3', 'архив.zip', 'таблица.xlsx', 'непонятное.xyz', 'ярлык.lnk', 'desktop.ini', 'качается.crdownload'];
    const old = Date.now() / 1000 - 3600;
    for (const f of files) {
      fs.writeFileSync(path.join(mess, f), `тест ${f}`);
      fs.utimesSync(path.join(mess, f), old, old);
    }
    fs.writeFileSync(path.join(mess, 'свежий.png'), 'только что скачан'); // моложе 2 минут — не трогаем
    fs.mkdirSync(path.join(mess, 'Документы')); // папка категории уже есть
    fs.writeFileSync(path.join(mess, 'Документы', 'отчёт.pdf'), 'уже был'); // конфликт имени

    // Для попыток записи используем только защищённый тестовый профиль.
    const toProfile = await pc.run({ kind: 'ПЕРЕМЕСТИТЬ', arg: `${path.join(mess, 'фото.jpg')} | ${DATA}` }, yes);
    ok('файл нельзя перенести в профиль приложения', !toProfile.ok && fs.existsSync(path.join(mess, 'фото.jpg')));
    const renExe = await pc.run({ kind: 'ПЕРЕИМЕНОВАТЬ', arg: `${path.join(mess, 'непонятное.xyz')} | вирус.bat` }, yes);
    ok('переименовать в .bat → отказ', !renExe.ok, renExe.text);
    const renSlash = await pc.run({ kind: 'ПЕРЕИМЕНОВАТЬ', arg: `${path.join(mess, 'непонятное.xyz')} | ..\\..\\x` }, yes);
    ok('имя с путём → отказ', !renSlash.ok, renSlash.text);
    const delGone = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
    ok('удалять файлы через эту часть нечем (нет такой команды)', !Object.keys(play.COMMANDS).some((k) => /УДАЛ/.test(k)) && delGone !== null);

    // ---------- 3. разобрать папку и вернуть как было ----------
    const before = fs.readdirSync(mess).sort();
    asked = '';
    const org = await pc.run({ kind: 'РАЗОБРАТЬ ПАПКУ', arg: mess }, yesLog);
    ok('разбор показывает план и спрашивает «да»', /Разложить \d+ файлов/.test(asked) && /Картинки/.test(asked), asked.split('\n')[0]);
    ok('разбор выполнен', org.ok, org.show);
    ok('картинки в «Картинки»', fs.existsSync(path.join(mess, 'Картинки', 'фото.jpg')) && fs.existsSync(path.join(mess, 'Картинки', 'скрин.png')));
    ok('документы в «Документы», конфликт имени → «отчёт (2).pdf»', fs.existsSync(path.join(mess, 'Документы', 'отчёт (2).pdf')) && fs.readFileSync(path.join(mess, 'Документы', 'отчёт.pdf'), 'utf8') === 'уже был');
    ok('ярлык, desktop.ini, недокачанное, свежий и непонятный файл не тронуты', ['ярлык.lnk', 'desktop.ini', 'качается.crdownload', 'свежий.png', 'непонятное.xyz'].every((f) => fs.existsSync(path.join(mess, f))));
    const declinedOrg = await pc.run({ kind: 'РАЗОБРАТЬ ПАПКУ', arg: mess }, { confirm: async () => ({ yes: false }) });
    ok('повторный разбор: нечего или «нет» → ничего не делает', !declinedOrg.ok);
    const und = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
    ok('«верни как было» отменяет разбор', und.ok, und.text);
    ok('…все файлы на прежних местах', JSON.stringify(fs.readdirSync(mess).sort()) === JSON.stringify(before), fs.readdirSync(mess).sort().join(','));
    ok('…созданные пустые папки убраны, старая «Документы» с её файлом осталась', !fs.existsSync(path.join(mess, 'Картинки')) && fs.readFileSync(path.join(mess, 'Документы', 'отчёт.pdf'), 'utf8') === 'уже был');
    ok('содержимое файлов не изменилось', fs.readFileSync(path.join(mess, 'фото.jpg'), 'utf8') === 'тест фото.jpg');

    // ---------- 4. переместить, переименовать, создать папку + вернуть ----------
    const mk = await pc.run({ kind: 'СОЗДАТЬ ПАПКУ', arg: `${ROOT} | Учёба` }, yes);
    ok('создать папку', mk.ok && fs.existsSync(path.join(ROOT, 'Учёба')), mk.text);
    const mv = await pc.run({ kind: 'ПЕРЕМЕСТИТЬ', arg: `${path.join(mess, 'курсовая.docx')} | ${path.join(ROOT, 'Учёба')}` }, yes);
    ok('переместить файл', mv.ok && fs.existsSync(path.join(ROOT, 'Учёба', 'курсовая.docx')), mv.text);
    ok('…и отчёт говорит, как вернуть', /верни как было/.test(mv.text));
    const rn = await pc.run({ kind: 'ПЕРЕИМЕНОВАТЬ', arg: `${path.join(ROOT, 'Учёба', 'курсовая.docx')} | Курсовая финал` }, yes);
    ok('переименовать (расширение сохраняется)', rn.ok && fs.existsSync(path.join(ROOT, 'Учёба', 'Курсовая финал.docx')), rn.text);
    const u1 = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
    const u2 = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
    ok('вернуть переименование и перемещение', u1.ok && u2.ok && fs.existsSync(path.join(mess, 'курсовая.docx')), `${u1.text} / ${u2.text}`);
    const u3 = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
    ok('вернуть создание папки (пустая — убрана)', u3.ok && !fs.existsSync(path.join(ROOT, 'Учёба')), u3.text);

    // ---------- 5. окна ----------
    if (withWindows) {
      const [fun, work] = wins;
      const list = await play.listWindows();
      ok('видны только свои тестовые окна', list.length >= 2 && list.every((w) => wins.some((x) => x.info.pid === w.pid)), list.map((w) => w.title).join(' | '));

      // Защита от несохранённого.
      work.send({ title: '*Курсовая — не сохранено — Tasi test' });
      await work.until((e) => e.ack?.title);
      const cw = await pc.run({ kind: 'ЗАКРЫТЬ ОКНО', arg: 'Курсовая' }, yes);
      ok('окно «*… не сохранено» не закрывается', !cw.ok && /несохран/.test(cw.text) && !work.exited, cw.text);
      for (const t of ['Документ1 •', '● main.js - Visual Studio Code', 'Untitled (unsaved)', '*Безымянный — Блокнот']) ok(`несохранённое распознаётся: ${t}`, play.unsaved(t));
      ok('обычный заголовок — не несохранённое', !play.unsaved('Смешные котики - YouTube'));
      const focus = require('../src/pc/focus');
      ok('строгий режим не закрывает несохранённое (только сворачивает)', focus.chooseAction({ title: '*Курсовая - YouTube' }, { browser: true }, sOn) === 'min');
      ok('строгий режим: обычная вкладка → закрыть вкладку', focus.chooseAction({ title: 'Котики - YouTube' }, { browser: true }, sOn) === 'tab');
      ok('строгий режим: не браузер → только свернуть', focus.chooseAction({ title: 'Discord' }, { browser: false }, sOn) === 'min');
      ok('строгий режим: не браузер и сворачивать нельзя → ничего', focus.chooseAction({ title: 'Discord' }, { browser: false }, { ...sOn, pcMinimize: false }) === 'none');
      ok('строгий режим: всё запрещено, кроме закрытия → закрыть браузер', focus.chooseAction({ title: 'YouTube' }, { browser: true }, { ...sOn, pcMinimize: false, pcCloseTab: false }) === 'close');

      // Закрыть вкладку: Ctrl+W уходит именно в тестовое окно.
      const ct = await pc.run({ kind: 'ЗАКРЫТЬ ВКЛАДКУ', arg: 'котики' }, yes);
      ok('закрыть вкладку → тестовое окно получило Ctrl+W', ct.ok && (await fun.until((e) => e.key === 'ctrl+w')), ct.text);
      if (!fun.has((e) => e.key === 'ctrl+w')) console.log('     события окна:', JSON.stringify(fun.events.slice(-6)));
      ok('…отчёт говорит, как вернуть (Ctrl+Shift+T)', /Ctrl\+Shift\+T/.test(ct.text));
      const ut = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
      ok('«верни как было» → Ctrl+Shift+T в то же окно', ut.ok && (await fun.until((e) => e.key === 'ctrl+shift+t')), ut.text);

      // Строгий режим целиком: задача → отвлечение → предупреждение → отсчёт → свернуть.
      const log = [];
      focus.init({
        settings: () => require('../src/core/settings').load(),
        warn: (ev) => log.push(['warn', ev]),
        done: (ev) => log.push(['done', ev]),
        info: (t) => log.push(['info', t]),
        body: (p) => log.push(['body', p]),
      });
      writeSettings({ ...ALL_ON, pcCloseTab: false }); // пусть сворачивает: так видно по событию окна
      const waitLog = async (pred, ms) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          if (log.some(pred)) return log.find(pred);
          await wait(100);
        }
        return null;
      };
      fun.send({ title: 'Смешные котики - YouTube — Tasi test' });
      fun.send({ focus: true });
      await wait(800);
      focus.setTask('курсовая по физике', 30);
      let t0 = Date.now();
      const w1 = await waitLog((e) => e[0] === 'warn', 8000);
      ok('отвлёкся → предупреждение в характере (через ~3 с)', Boolean(w1) && /курсовая по физике/.test(w1[1].text), w1 ? `${Date.now() - t0} мс: ${w1[1].text}` : 'нет предупреждения');
      ok('…с отсчётом 10 с и действием «свернуть»', w1 && w1[1].seconds === 10 && w1[1].action === 'min');
      ok('…и анимацией (подойти к окну)', log.some((e) => e[0] === 'body' && e[1].phase === 'warn'));
      t0 = Date.now();
      const d1 = await waitLog((e) => e[0] === 'done', 15000);
      ok('через ~10 с окно свёрнуто', d1 && d1[1].outcome === 'done' && (await fun.until((e) => e.minimized, 3000)), d1 ? `${Date.now() - t0} мс: ${d1[1].text}` : 'нет итога');
      ok('…отчёт говорит, как вернуть', d1 && /Вернуть|верни как было/.test(d1[1].text));
      // Анимация «нажать рукой» идёт через src/pc/desk.js (персонаж подлетает к кнопке окна); здесь персонажа нет.
      const ur = await pc.run({ kind: 'ВЕРНУТЬ', arg: 'как было' }, yes);
      ok('«верни как было» разворачивает окно', ur.ok && (await fun.until((e) => e.restored, 3000)), ur.text);

      // Отмена «стоп».
      focus.clearTask();
      focus.setTask('курсовая', 30);
      // Отмены проверяем на событиях «активное окно сменилось», поданных напрямую:
      // настоящая слежка видела бы окна пользователя, который в это время работает за компьютером.
      require('../src/senses/winwatch').unwatch('focus');
      log.length = 0;
      const funInfo = { id: fun.info.hwnd, pid: fun.info.pid, title: 'Смешные котики - YouTube — Tasi test', proc: 'electron', x: 40, y: 40, w: 360, h: 160 };
      const workInfo = { id: work.info.hwnd, pid: work.info.pid, title: 'Курсовая — Tasi test', proc: 'electron', x: 40, y: 240, w: 360, h: 160 };
      focus.warn(funInfo);
      const w2 = await waitLog((e) => e[0] === 'warn', 5000);
      ok('предупреждение для проверки «стоп»', Boolean(w2));
      await wait(2000);
      focus.cancel('stop');
      const d2 = await waitLog((e) => e[0] === 'done', 1000);
      ok('«стоп» отменяет', d2 && d2[1].outcome === 'cancelled' && d2[1].reason === 'stop', d2?.[1].text);
      const n = fun.events.filter((e) => e.minimized).length;
      await wait(10000);
      ok('…и через 10 с ничего не происходит', fun.events.filter((e) => e.minimized).length === n && !log.some((e) => e[0] === 'done' && e[1].outcome === 'done'));

      // Отмена кликом по ней.
      log.length = 0;
      focus.warn(funInfo);
      await waitLog((e) => e[0] === 'warn', 1000);
      await wait(1500);
      focus.cancel('click');
      const d3 = await waitLog((e) => e[0] === 'done', 1000);
      ok('клик по персонажу отменяет', d3 && d3[1].reason === 'click', d3?.[1].text);

      // Отмена возвратом к делу: активным стало другое окно.
      log.length = 0;
      focus.warn(funInfo);
      await waitLog((e) => e[0] === 'warn', 1000);
      await wait(1500);
      focus.onForeground(workInfo);
      const d4 = await waitLog((e) => e[0] === 'done', 1000);
      ok('переключился на работу → отмена с похвалой', d4 && d4[1].reason === 'switched', d4?.[1].text);
      ok('…анимация радуется', log.some((e) => e[0] === 'body' && e[1].phase === 'cancel' && e[1].happy));

      // Вкладку сменили на нормальную в том же окне — тоже отмена.
      log.length = 0;
      focus.warn(funInfo);
      await waitLog((e) => e[0] === 'warn', 1000);
      focus.onForeground({ ...funInfo, title: 'Учебник физики — Tasi test' });
      const d5 = await waitLog((e) => e[0] === 'done', 1000);
      ok('сменил вкладку на учебник → отмена', d5 && d5[1].reason === 'switched', d5?.[1].text);
      await wait(11000);
      ok('…и через 10 с после отмен тестовое окно не тронуто', fun.events.filter((e) => e.minimized).length === n && !log.some((e) => e[0] === 'done' && e[1].outcome === 'done'));

      // Мельком переключился (меньше 3 с) — не считается.
      focus.clearTask();
      focus.setTask('курсовая', 30);
      require('../src/senses/winwatch').unwatch('focus');
      log.length = 0;
      focus.onForeground(funInfo);
      await wait(1500);
      focus.onForeground(workInfo);
      await wait(3000);
      ok('мельком на YouTube (1,5 с) — не предупреждает', !log.some((e) => e[0] === 'warn'));
      focus.onForeground(funInfo);
      const w6 = await waitLog((e) => e[0] === 'warn', 5000);
      ok('задержался на YouTube дольше 3 с — предупреждает', Boolean(w6));
      focus.cancel('stop');

      // Задача про YouTube — YouTube не отвлечение.
      focus.clearTask();
      focus.setTask('посмотреть лекцию на YouTube', 30);
      ok('задача сама про YouTube → YouTube не отвлечение', !focus.distraction({ id: 1, pid: fun.info.pid, title: 'Лекция - YouTube', proc: 'electron' }));
      focus.clearTask();

      // Строгий режим выключен → не следит.
      writeSettings({ ...ALL_ON, pcStrict: false });
      log.length = 0;
      fun.send({ focus: true });
      await wait(500);
      focus.setTask('курсовая', 30);
      await wait(4500);
      ok('строгий режим выключен → предупреждений нет', !log.some((e) => e[0] === 'warn') && !focus.state().pending);
      focus.clearTask();

      // Закрыть окно (браузер — без вопроса, мягко).
      writeSettings(ALL_ON);
      work.send({ title: 'Курсовая — Tasi test' });
      await wait(300);
      const cl = await pc.run({ kind: 'ЗАКРЫТЬ ОКНО', arg: 'Курсовая' }, yes);
      ok('закрыть окно → WM_CLOSE (окно само закрылось)', cl.ok && (await work.until((e) => e.closing, 3000)), cl.text);
    } else {
      console.log('(окна не проверялись: запустите с --windows)');
    }
  } catch (err) {
    failed++;
    console.log('FAIL исключение:', err?.stack || err);
  } finally {
    for (const w of wins) w.send({ quit: true });
    await wait(500);
    for (const w of wins) if (!w.exited) w.child.kill();
    require('../src/senses/winwatch').stop();
    if (!process.versions.electron && path.dirname(fixture) === checkout && path.basename(fixture).startsWith('.pcctl-test-')) {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
    console.log(failed ? `\nНе прошло: ${failed}` : '\nВсё прошло.');
    app.exit(failed ? 1 : 0);
  }
});
