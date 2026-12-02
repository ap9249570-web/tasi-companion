// Активное окно Windows: где оно, свёрнуто ли, развёрнуто ли во весь экран.
// Без нативных модулей: один фоновый PowerShell спрашивает user32/dwmapi пять раз в секунду
// и пишет строку JSON, только когда что-то изменилось. На других системах ничего не делает.
const { spawn } = require('child_process');
const { screen } = require('electron');

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TasiWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmRect(IntPtr h, int a, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmInt(IntPtr h, int a, out int v, int size);

  public static string Info() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "null";
    uint pid; GetWindowThreadProcessId(h, out pid);
    StringBuilder cls = new StringBuilder(256); GetClassName(h, cls, 256);
    int cloaked = 0; DwmInt(h, 14, out cloaked, 4);
    RECT r;
    // Видимая рамка без невидимой тени по краям (DWMWA_EXTENDED_FRAME_BOUNDS).
    if (DwmRect(h, 9, out r, 16) != 0) GetWindowRect(h, out r);
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
    RECT m = mi.rcMonitor;
    bool full = !IsIconic(h) && r.L <= m.L && r.T <= m.T && r.R >= m.R && r.B >= m.B;
    return "{\\"id\\":" + h.ToInt64() + ",\\"pid\\":" + pid + ",\\"cls\\":\\"" + cls.ToString().Replace("\\\\", "").Replace("\\"", "") + "\\"" +
      ",\\"x\\":" + r.L + ",\\"y\\":" + r.T + ",\\"w\\":" + (r.R - r.L) + ",\\"h\\":" + (r.B - r.T) +
      ",\\"min\\":" + (IsIconic(h) ? "true" : "false") + ",\\"max\\":" + (IsZoomed(h) ? "true" : "false") +
      ",\\"full\\":" + (full ? "true" : "false") + ",\\"cloaked\\":" + (cloaked != 0 ? "true" : "false") + "}";
  }
}
'@
# Координаты в настоящих пикселях экрана; в точки Electron их переводит главный процесс.
[TasiWin]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) | Out-Null
$parent = [int]$args[0]
$last = ''
$tick = 0
while ($true) {
  $j = [TasiWin]::Info()
  if ($j -ne $last) { [Console]::Out.WriteLine($j); [Console]::Out.Flush(); $last = $j }
  Start-Sleep -Milliseconds 200
  # Приложение закрылось (даже аварийно) — выходим, чтобы не висеть в фоне.
  if ((++$tick % 25) -eq 0 -and -not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit }
}
`;

// Окна, на которые залезать незачем: рабочий стол, панель задач, меню «Пуск», переключатель окон.
const SHELL = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|Windows\.UI\.Core\.CoreWindow|ForegroundStaging|MultitaskingViewFrame|TaskListThumbnailWnd|XamlExplorerHostIslandWindow|TopLevelWindowForOverflowXamlIsland)$/;

let child = null;
let buffer = '';

// onChange(info): info = { id, x, y, w, h, min, max, full } в точках Electron, или null — активно что-то
// системное (рабочий стол, панель задач). Окна самого Tasi пропускаются: клик по чату не считается.
function start(onChange) {
  if (process.platform !== 'win32' || child) return;
  // -EncodedCommand не даёт передать аргументы, поэтому номер процесса подставляем в сам текст.
  const script = SCRIPT.replace('[int]$args[0]', String(process.pid));
  child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) handle(line.trim(), onChange);
  });
  child.on('exit', () => {
    child = null;
  });
  child.on('error', () => {
    child = null; // PowerShell нет или запрещён — персонаж просто живёт на панели задач
  });
}

function handle(line, onChange) {
  if (!line.startsWith('{') && line !== 'null') return;
  let info;
  try {
    info = JSON.parse(line);
  } catch {
    return;
  }
  if (!info || info.cloaked || SHELL.test(info.cls)) return onChange(null);
  if (info.pid === process.pid) return; // своё окно (чат) — ничего не меняем
  const r = screen.screenToDipRect(null, { x: info.x, y: info.y, width: info.w, height: info.h });
  onChange({ id: info.id, x: r.x, y: r.y, w: r.width, h: r.height, min: info.min, max: info.max, full: info.full });
}

function stop() {
  if (child) child.kill();
  child = null;
}

module.exports = { start, stop, handle };
