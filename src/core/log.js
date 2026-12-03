// Журнал ошибок: %APPDATA%\tasi\logs\tasi.log (предыдущий — tasi.old.log).
// Пишет предупреждения и ошибки главного процесса, падения, ошибки окон (чат, персонаж, глаза).
// Если что-то сломалось, этот файл покажет причину. Личные данные сюда не пишем: только сообщения об ошибках.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX_SIZE = 1024 * 1024; // 1 МБ, потом начинаем новый файл, старый остаётся как tasi.old.log
let file = null;

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function text(args) {
  return args
    .map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : safeJson(a)))
    .join(' ')
    .slice(0, 4000);
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function write(level, ...args) {
  if (!file) return;
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_SIZE) {
      fs.renameSync(file, file.replace(/\.log$/, '.old.log'));
    }
    fs.appendFileSync(file, `${stamp()} ${level} ${text(args)}\n`, 'utf8');
  } catch {
    // Журнал не должен ронять приложение: диск полон или файл занят — просто пропускаем запись.
  }
}

// Вызывается один раз из main.js до остального кода.
function start(app) {
  const dir = path.join(app.getPath('userData'), 'logs');
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'tasi.log');
  } catch {
    return;
  }
  write('INFO', `запуск, версия ${app.getVersion()}, Electron ${process.versions.electron}`);

  // console.warn / console.error главного процесса — и в консоль, и в журнал.
  for (const [method, level] of [['warn', 'WARN'], ['error', 'ERROR']]) {
    const orig = console[method].bind(console);
    console[method] = (...args) => {
      write(level, ...args);
      orig(...args);
    };
  }
  // Monitor только записывает: поведение при падении (окно Electron с ошибкой) остаётся прежним.
  process.on('uncaughtExceptionMonitor', (err) => write('CRASH', err));
  process.on('unhandledRejection', (err) => console.error('необработанная ошибка в обещании:', err));

  // Окна: ошибки в их коде, падения и сбои загрузки.
  app.on('web-contents-created', (_e, wc) => {
    const where = () => {
      try {
        return path.basename(new URL(wc.getURL()).pathname) || 'окно';
      } catch {
        return 'окно';
      }
    };
    wc.on('console-message', (d) => {
      if (d.level !== 'error') return;
      write('ERROR', `[${where()}] ${d.message} (${path.basename(String(d.sourceId || ''))}:${d.lineNumber})`);
    });
    wc.on('render-process-gone', (_ev, details) => write('CRASH', `[${where()}] окно упало: ${details.reason} (код ${details.exitCode})`));
    wc.on('preload-error', (_ev, p, err) => write('ERROR', `[${where()}] ошибка в ${path.basename(p)}:`, err));
    wc.on('did-fail-load', (_ev, code, desc, url, isMain) => {
      if (isMain && code !== -3) write('ERROR', `[${where()}] не загрузилось ${url}: ${desc}`);
    });
  });
  app.on('child-process-gone', (_ev, details) => write('CRASH', `служебный процесс ${details.type} упал: ${details.reason}`));
}

module.exports = { start, write, get file() { return file; } };
