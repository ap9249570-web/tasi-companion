// Клики мышью где угодно на экране — чтобы персонаж оглядывался туда, куда человек нажал.
// Без нативных модулей и без перехвата мыши: фоновый PowerShell раз в 30 мс спрашивает у Windows,
// нажата ли левая кнопка (GetAsyncKeyState), и пишет строку, только когда кнопку нажали.
// Сам цикл написан на C#, так что процесс почти не тратит процессор. На других системах ничего не делает.
const { spawn } = require('child_process');

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class TasiClicks {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  public static void Run(int parent) {
    bool was = false;
    int tick = 0;
    while (true) {
      // Левая кнопка (1); если кнопки мыши поменяны местами, Windows сама отдаёт главную.
      bool down = (GetAsyncKeyState(1) & 0x8000) != 0;
      if (down && !was) { Console.Out.WriteLine("c"); Console.Out.Flush(); }
      was = down;
      Thread.Sleep(30);
      // Приложение закрылось (даже аварийно) — выходим, чтобы не висеть в фоне.
      if (++tick % 150 == 0) {
        try { Process.GetProcessById(parent); } catch { return; }
      }
    }
  }
}
'@
[TasiClicks]::Run([int]$args[0])
`;

let child = null;

// onClick() — кнопку нажали; где курсор, главный процесс знает и сам.
function start(onClick) {
  if (process.platform !== 'win32' || child) return;
  const script = SCRIPT.replace('[int]$args[0]', String(process.pid));
  child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(require('../core/pstypes').cacheTypes(script), 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (chunk.includes('c')) onClick();
  });
  child.on('exit', () => {
    child = null;
  });
  child.on('error', () => {
    child = null; // PowerShell нет или запрещён — просто без этой реакции
  });
}

function stop() {
  if (child) child.kill();
  child = null;
}

module.exports = { start, stop };
