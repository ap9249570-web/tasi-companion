// «Человек в звонке»: микрофоном сейчас пользуется другая программа (Discord, Telegram, Zoom, игра с войсом).
// Windows отмечает это в реестре (CapabilityAccessManager): LastUsedTimeStop = 0, пока микрофон занят.
// Запись остаётся нулевой и после падения программы, поэтому ещё сверяемся, запущена ли она.
// Без PowerShell: reg.exe и tasklist.exe отвечают за доли секунды, окно не мелькает.
const { execFile } = require('child_process');
const path = require('path');

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
const run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? '' : String(out)))
  );

// Из вывода reg query: имена exe (или пакетов), у которых микрофон открыт прямо сейчас.
function openers(out, self = []) {
  const list = [];
  let key = '';
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) key = line.trim();
    else if (/LastUsedTimeStop\s+REG_QWORD\s+0x0\s*$/.test(line) && key) {
      const name = key.split('\\').pop();
      const exe = name.includes('#') ? name.split('#').pop() : name; // NonPackaged: путь через #
      if (!self.some((s) => exe.toLowerCase() === s.toLowerCase())) list.push(exe);
    }
  }
  return list;
}

let cache = { at: 0, value: false };
async function inCall() {
  if (process.platform !== 'win32') return false;
  if (Date.now() - cache.at < 30000) return cache.value;
  const self = [path.basename(process.execPath), 'electron.exe', 'Tasi.exe'];
  const open = openers(await run('reg.exe', ['query', KEY, '/s', '/v', 'LastUsedTimeStop']), self);
  let value = false;
  if (open.length) {
    const exes = open.filter((n) => /\.exe$/i.test(n));
    if (exes.length < open.length) value = true; // приложение из Магазина — проверить процесс не можем, верим
    else {
      const tasks = (await run('tasklist.exe', ['/fo', 'csv', '/nh'])).toLowerCase();
      value = exes.some((e) => tasks.includes(`"${e.toLowerCase()}"`));
    }
  }
  cache = { at: Date.now(), value };
  return value;
}

module.exports = { inCall, openers };
