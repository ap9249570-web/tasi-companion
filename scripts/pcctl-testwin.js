// Тестовое окно для самопроверки «Хозяйничать на компьютере» (scripts/pcctl-selftest.js).
// Притворяется браузером: пишет в stdout, какие сочетания ему нажали (Ctrl+W, Ctrl+Shift+T),
// свернули ли его и просили ли закрыться. Команды читает из файла --cmd (по строке JSON):
// { title }, { focus: true }, { quit: true }. (stdin у Electron в Windows не работает.)
const { app, BrowserWindow, Menu } = require('electron');
const fs = require('fs');

const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
const arg = (name, def) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || def;

// Без меню: иначе Ctrl+W закроет всё окно (стандартное меню Electron), а не «вкладку».
Menu.setApplicationMenu(null);

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 360,
    height: 160,
    x: Number(arg('x', 40)),
    y: Number(arg('y', 40)),
    show: false,
    title: arg('title', 'Tasi test'),
    webPreferences: { sandbox: true },
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="font:14px sans-serif;background:#223;color:#fff">Tasi: тестовое окно самопроверки</body>'));
  win.on('page-title-updated', (e) => e.preventDefault()); // заголовок задаём сами
  win.once('ready-to-show', () => {
    win.showInactive(); // не отнимаем фокус без нужды
    out({ ready: true, pid: process.pid, hwnd: Number(win.getNativeWindowHandle().readBigInt64LE()) });
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown') out({ keyDown: input.key, code: input.code, control: input.control });
    if (input.type !== 'keyDown' || !input.control) return;
    const k = (input.code || '').replace('Key', '').toLowerCase(); // по клавише, а не букве: раскладка бывает русской
    if (k === 'w' && !input.shift) out({ key: 'ctrl+w' });
    if (k === 't' && input.shift) out({ key: 'ctrl+shift+t' });
  });
  win.on('focus', () => {
    win.webContents.focus(); // как у браузера: клавиши идут странице
    out({ focused: true });
  });
  win.on('minimize', () => out({ minimized: true }));
  win.on('restore', () => out({ restored: true }));
  win.on('close', () => out({ closing: true }));
  win.on('closed', () => app.quit());

  const file = arg('cmd', '');
  let done = 0;
  setInterval(() => {
    let lines;
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {
      return;
    }
    for (const line of lines.slice(done)) {
      done++;
      let cmd;
      try {
        cmd = JSON.parse(line);
      } catch {
        continue;
      }
      if (win.isDestroyed()) return;
      if (cmd.title) win.setTitle(cmd.title);
      if (cmd.focus) {
        if (win.isMinimized()) win.restore();
        app.focus({ steal: true });
        win.focus();
      }
      if (cmd.quit) win.destroy();
      out({ ack: cmd });
    }
  }, 100);
});
