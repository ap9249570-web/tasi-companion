// «Хозяйничать на компьютере»: окна, вкладки, файлы и папки — по-игровому, но осторожно.
// Всё выключено, пока пользователь сам не включит главный выключатель (pcControl) и нужный переключатель.
// Правила, которые не отключаются ничем:
// - файлы удаляем только в корзину, с переключателем pcDelete и «Да» (src/pc/pc.js);
// - системные папки, Program Files, AppData, папки-точки в профиле, корни дисков и папка самого Tasi — только отказ;
// - окна закрываются мягко (WM_CLOSE, как крестиком), процессы никогда не убиваются;
// - окно с несохранённой работой в заголовке («*», «•», «не сохранено», unsaved) не закрывается;
// - всё, что сделано, записывается в журнал: «верни как было» отменяет последнее действие.
// Аргументы модели в текст скриптов PowerShell не попадают: только числа и заранее известные слова через переменные окружения.
const { app, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const pc = () => require('./pc');

// ---------- разрешения ----------

const LABELS = {
  pcFiles: 'доступ к файлам',
  pcOpen: 'открывать и показывать файлы и папки',
  pcMinimize: 'сворачивать окна',
  pcCloseTab: 'закрывать вкладки',
  pcCloseWindow: 'закрывать окна',
  pcMove: 'перемещать и переименовывать файлы',
  pcOrganize: 'раскладывать папки',
  pcMkdir: 'создавать папки',
  pcStrict: 'строгий режим',
  pcDelete: 'удалять файлы в корзину',
};

// need: имя переключателя или 'any' (отмена: достаточно главного выключателя).
function allowed(s, need) {
  if (s?.pcEnabled !== true || s.pcControl !== true) return false;
  if (['pcOpen', 'pcMove', 'pcOrganize', 'pcMkdir', 'pcDelete'].includes(need) && s.pcFiles !== true) return false;
  return need === 'any' || s[need] === true;
}

function refusal(need) {
  const s = require('../core/settings').load();
  if (s.pcEnabled === false) return 'управление компьютером выключено в настройках. Действие не выполнено, скажи об этом.';
  if (s.pcControl !== true) return 'в настройках выключено «Хозяйничать на компьютере». Действие не выполнено; скажи, что это включается в разделе «Компьютер».';
  if (!allowed(s, need)) return `в настройках не разрешено «${LABELS[need] || need}». Действие не выполнено; скажи, что это можно разрешить в разделе «Компьютер».`;
  return null;
}

// ---------- защищённые пути ----------

// Только для самопроверки: дополнительная разрешённая папка и окна только этих процессов.
const selftest = !app.isPackaged && process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__dirname, '../../scripts/pcctl-selftest.js');
const TEST_PIDS = new Set(selftest ? String(process.env.TASI_PCCTL_TEST_PIDS || '').split(',').map(Number).filter(Boolean) : []);

function under(p, base) {
  if (!base) return false;
  const r = path.relative(base, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

function knownDir(name) {
  try {
    return app.getPath(name);
  } catch {
    return '';
  }
}

// Системное и служебное: сюда нельзя ни класть, ни трогать.
function protectedDirs() {
  const e = process.env;
  const home = os.homedir();
  const list = [
    e.SystemRoot, e.windir, 'C:\\Windows',
    e.ProgramFiles, e['ProgramFiles(x86)'], e.ProgramW6432, 'C:\\Program Files', 'C:\\Program Files (x86)',
    e.ProgramData, e.ALLUSERSPROFILE, 'C:\\ProgramData',
    e.APPDATA, e.LOCALAPPDATA, path.join(home, 'AppData'),
    'C:\\$Recycle.Bin', 'C:\\System Volume Information', 'C:\\Recovery', 'C:\\Boot', 'C:\\PerfLogs',
    knownDir('userData'),
  ];
  try {
    list.push(app.getAppPath());
  } catch {}
  if (process.resourcesPath) list.push(process.resourcesPath);
  if (process.execPath) list.push(path.dirname(process.execPath));
  return list.filter(Boolean).map((p) => path.resolve(p));
}

// Папки пользователя, внутри которых можно хозяйничать.
function allowedRoots() {
  const roots = [os.homedir(), ...['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'].map(knownDir).filter(Boolean)];
  if (process.env.OneDrive) roots.push(process.env.OneDrive);
  return roots.map((p) => path.resolve(p));
}

// Сами папки «Рабочий стол», «Загрузки»... и корни: их можно разбирать и класть в них, но не двигать.
function fixedDirs() {
  const list = ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos', 'home'].map(knownDir).filter(Boolean);
  return [...list, ...allowedRoots()].map((p) => path.resolve(p));
}

// Настоящий путь (ярлыки-соединения ведут в другое место). Если пути ещё нет — настоящий путь его папки.
function real(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p));
    } catch {
      return null;
    }
  }
}

const same = (a, b) => path.relative(a, b) === '';

// Причина отказа или null. kind: 'item' — то, что двигаем или переименовываем; 'place' — папка, в которую кладём
// или которую разбираем; 'new' — то, что создаём.
function guard(p, kind) {
  if (!p) return 'не понятно, о каком файле речь';
  const abs = path.resolve(p);
  if (WIN && (!/^[a-z]:[\\/]/i.test(abs) || abs.slice(3).split(path.sep).filter(Boolean).some(badNameForPath))) {
    return 'нужен обычный путь на локальном диске';
  }
  const physical = real(abs);
  if (!physical || !same(physical, abs)) return 'ссылки и перенаправленные пути защищены';
  for (const x of new Set([abs, physical])) {
    if (same(path.parse(x).root, x)) return `${x} — это корень диска, его трогать нельзя`;
    if (protectedDirs().some((d) => under(x, d) || (kind === 'item' && under(d, x)))) return `${x} — системная или служебная папка, её трогать нельзя`;
    const root = allowedRoots().find((r) => under(x, r));
    if (!root) return `${x} — не внутри папок пользователя, там я ничего не трогаю`;
    const home = os.homedir();
    if (under(x, home)) {
      const first = path.relative(home, x).split(path.sep)[0];
      if (first && (first.startsWith('.') || /^(appdata|ntuser|application data|local settings)/i.test(first))) {
        return `${x} — служебная папка в профиле, её трогать нельзя`;
      }
    }
    if (kind === 'item' && fixedDirs().some((d) => same(d, x))) return `${x} — главная папка пользователя, её нельзя перемещать или переименовывать`;
    if (kind === 'place' && [os.homedir(), process.env.OneDrive].some((d) => d && same(d, x))) {
      return `${x} — это вся домашняя папка, в ней я ничего не раскладываю`;
    }
  }
  return null;
}

function badNameForPath(part) {
  return /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part);
}

// Имя файла или папки, которое просят дать: без путей и запрещённых знаков.
function badName(name) {
  if (!name || name.length > 120) return 'имя пустое или слишком длинное';
  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) return 'в имени есть запрещённые знаки (< > : " / \\ | ? *)';
  if (/^\.+$/.test(name) || /[. ]$/.test(name)) return 'имя не может быть из точек или кончаться точкой или пробелом';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return 'это имя занято Windows';
  return null;
}

// Свободное имя: «отчёт.pdf» → «отчёт (2).pdf», если такое уже есть.
function freeName(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate) && i < 1000; i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

// Переместить без перезаписи и только в пределах одного диска (иначе это копия и удаление, а удалять мы не умеем).
async function moveOne(from, to) {
  if (path.parse(from).root.toLowerCase() !== path.parse(to).root.toLowerCase()) throw new Error('перемещаю только в пределах одного диска');
  const why = guard(from, 'item') || guard(to, 'new');
  if (why) throw new Error(why);
  // File.Move и Directory.Move атомарно отказывают, если назначение уже занято.
  if (!WIN) throw new Error('перемещение поддерживается в Windows');
  const method = fs.lstatSync(from).isDirectory() ? 'Directory' : 'File';
  const id = identity(from);
  await pc().powershell(`[IO.${method}]::Move($env:TASI_FROM, $env:TASI_TO)`, 15000, { TASI_FROM: from, TASI_TO: to });
  return { from, to, id };
}

// ---------- журнал для «верни как было» ----------

const undoFile = () => path.join(app.getPath('userData'), 'pc-undo.json');

function readUndo() {
  try {
    const list = JSON.parse(fs.readFileSync(undoFile(), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function identity(p) {
  const stat = fs.lstatSync(p, { bigint: true });
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function pushUndo(entry) {
  const list = readUndo();
  list.push({ ...entry, at: Date.now() });
  while (list.length > 20) list.shift();
  try {
    fs.mkdirSync(path.dirname(undoFile()), { recursive: true });
    fs.writeFileSync(undoFile(), JSON.stringify(list, null, 1), 'utf8');
  } catch (err) {
    console.warn('pc-undo:', err?.message || err);
  }
}

function popUndo() {
  const list = readUndo();
  const last = list.pop();
  try {
    fs.writeFileSync(undoFile(), JSON.stringify(list, null, 1), 'utf8');
  } catch {}
  return last || null;
}

// ---------- окна ----------

const WIN_CS = `
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class TasiPlay {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  public struct RECT { public int l, t, r, b; }
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmRect(IntPtr h, int a, out RECT r, int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  // Нажатие с настоящим скан-кодом (браузеры смотрят и на него) и короткой паузой, как у человека.
  static void Key(byte vk, uint flags) { keybd_event(vk, (byte)MapVirtualKey(vk, 0), flags, UIntPtr.Zero); Thread.Sleep(20); }
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

  static string Esc(string s) {
    var b = new StringBuilder();
    foreach (char c in s) {
      if (c == (char)34 || c == (char)92) { b.Append((char)92); b.Append(c); }
      else if (c < (char)32) { b.Append((char)92); b.Append('u'); b.Append(((int)c).ToString("x4")); }
      else b.Append(c);
    }
    return b.ToString();
  }
  static Dictionary<uint, string> names = new Dictionary<uint, string>();
  static string Proc(uint pid) {
    string n;
    if (names.TryGetValue(pid, out n)) return n;
    try { n = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { n = ""; }
    names[pid] = n;
    return n;
  }
  static string Title(IntPtr h) { var t = new StringBuilder(512); GetWindowText(h, t, 512); return t.ToString(); }
  static string Json(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    var c = new StringBuilder(256); GetClassName(h, c, 256);
    return "{" + (char)34 + "h" + (char)34 + ":" + h.ToInt64() + "," + (char)34 + "pid" + (char)34 + ":" + pid +
      "," + (char)34 + "proc" + (char)34 + ":" + (char)34 + Esc(Proc(pid)) + (char)34 +
      "," + (char)34 + "cls" + (char)34 + ":" + (char)34 + Esc(c.ToString()) + (char)34 +
      "," + (char)34 + "title" + (char)34 + ":" + (char)34 + Esc(Title(h)) + (char)34 +
      "," + (char)34 + "min" + (char)34 + ":" + (IsIconic(h) ? "true" : "false") +
      "," + (char)34 + "fg" + (char)34 + ":" + (GetForegroundWindow() == h ? "true" : "false") +
      "," + (char)34 + "r" + (char)34 + ":[" + Rect(h) + "]}";
  }
  // Видимые края окна (без невидимой рамки Windows 10/11): сюда персонаж тянется рукой к крестику.
  static string Rect(IntPtr h) {
    RECT r;
    if (DwmRect(h, 9, out r, 16) != 0) GetWindowRect(h, out r);
    return r.l + "," + r.t + "," + r.r + "," + r.b;
  }

  // Обычные окна верхнего уровня в порядке «сверху вниз» (последнее активное — первым).
  public static string List() {
    var sb = new StringBuilder();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;
      int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      if (Title(h).Length == 0) return true;
      sb.Append(Json(h)); sb.Append((char)10);
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }

  static bool Held() {
    foreach (int vk in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C })
      if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true;
    return false;
  }

  static bool Front(IntPtr h) {
    if (GetForegroundWindow() == h) return true;
    if (IsIconic(h)) ShowWindow(h, 9);
    SetForegroundWindow(h);
    for (int i = 0; i < 25 && GetForegroundWindow() != h; i++) Thread.Sleep(20);
    if (GetForegroundWindow() == h) return true;
    // Нулевое движение мыши — «последний ввод был наш», после него Windows разрешает сменить активное окно.
    mouse_event(1, 0, 0, 0, UIntPtr.Zero);
    SetForegroundWindow(h);
    for (int i = 0; i < 25 && GetForegroundWindow() != h; i++) Thread.Sleep(20);
    return GetForegroundWindow() == h;
  }

  // Окно только что стало активным: даём браузеру мгновение передать фокус странице, иначе нажатие теряется.
  static bool FrontAndSettle(IntPtr h) {
    bool was = GetForegroundWindow() == h;
    if (!Front(h)) return false;
    if (!was) Thread.Sleep(250);
    return GetForegroundWindow() == h;
  }

  // Действие над окном, только если окно живо и принадлежит тому же процессу, что при выборе.
  // fg = 1: окно должно быть активным прямо сейчас (строгий режим: человек смотрит именно на него).
  public static string Act(long hv, uint pid, string what, int fg) {
    IntPtr h = new IntPtr(hv);
    if (!IsWindow(h)) return "gone";
    uint p; GetWindowThreadProcessId(h, out p);
    if (p != pid) return "gone";
    if (fg == 1 && GetForegroundWindow() != h) return "away";
    string expected = Environment.GetEnvironmentVariable("TASI_TITLE");
    if (!String.IsNullOrEmpty(expected) && Title(h) != expected) return "away";
    if (what == "min") { ShowWindow(h, 6); return "ok"; }
    if (what == "restore") { ShowWindow(h, 9); return "ok"; }
    if (what == "close") { return PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero) ? "ok" : "gone"; }
    if (what == "tab" || what == "reopen") {
      if (!FrontAndSettle(h)) return "nofocus";
      // Человек держит Shift, Ctrl, Alt или Win: Ctrl+W превратится в другое сочетание — не вмешиваемся.
      if (Held()) return "keys";
      Key(0x11, 0);
      if (what == "reopen") Key(0x10, 0);
      // Последняя проверка перед клавишей: окно всё ещё то самое.
      if (GetForegroundWindow() != h || (!String.IsNullOrEmpty(expected) && Title(h) != expected)) {
        if (what == "reopen") Key(0x10, 2);
        Key(0x11, 2);
        return "nofocus";
      }
      byte key = (byte)(what == "tab" ? 0x57 : 0x54);
      Key(key, 0); Key(key, 2);
      if (what == "reopen") Key(0x10, 2);
      Key(0x11, 2);
      return "ok";
    }
    return "bad";
  }
}
'@
`;

const BROWSERS = /^(chrome|msedge|firefox|opera|opera_gx|brave|vivaldi|browser|yandex|arc|librewolf|waterfox|chromium|thorium|zen|floorp|palemoon|iexplore)$/i;
// Окна, которые не закрываем никогда: оболочка Windows, диспетчер задач, консоли (закрытие убивает то, что в них работает).
const NEVER_CLOSE = /^(explorer|taskmgr|logonui|consent|dwm|csrss|winlogon|shellexperiencehost|startmenuexperiencehost|searchhost|searchapp|textinputhost|lockapp|windowsterminal|openconsole|conhost|cmd|powershell|pwsh|wt|mmc|regedit|systemsettings)$/i;
const SHELL_CLS = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|Windows\.UI\.Core\.CoreWindow)$/;
// Заголовок намекает на несохранённую работу.
const UNSAVED = /^\s*[*•●◆]|[*•●◆]\s*$|•|●|не сохран|несохран|unsaved|not saved|modified/i;

const isBrowser = (w) => (TEST_PIDS.size ? TEST_PIDS.has(w.pid) : BROWSERS.test(w.proc));
const unsaved = (title) => UNSAVED.test(String(title || ''));
const isFolder = (w) => /^explorer$/i.test(w.proc) && w.cls === 'CabinetWClass';

async function listWindows() {
  if (!WIN) return [];
  const out = await pc().powershell(`${WIN_CS}\n[TasiPlay]::List()`, 20000);
  const list = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      list.push(JSON.parse(line));
    } catch {}
  }
  return list.filter(
    (w) => w.pid !== process.pid && !SHELL_CLS.test(w.cls) && (!TEST_PIDS.size || TEST_PIDS.has(w.pid))
  );
}

// what: min | restore | close | tab | reopen. Возвращает ok | gone | away | nofocus | keys.
async function actOn(w, what, { foreground = false } = {}) {
  if (!WIN) return 'gone';
  if (TEST_PIDS.size && !TEST_PIDS.has(Number(w.pid))) return 'gone'; // самопроверка: только свои окна
  if (Number(w.pid) === process.pid) return 'gone';
  const run = () => pc().powershell(
    `${WIN_CS}\n[TasiPlay]::Act([long]$env:TASI_H, [uint32]$env:TASI_P, $env:TASI_WHAT, [int]$env:TASI_FG)`,
    20000,
    { TASI_H: String(Number(w.h)), TASI_P: String(Number(w.pid)), TASI_WHAT: what, TASI_TITLE: w.title || '', TASI_FG: foreground ? '1' : '0' }
  );
  // Закрыть, свернуть, закрыть вкладку — персонаж подлетает и нажимает рукой (src/pc/desk.js); w.r — края окна.
  const out = ['close', 'tab', 'min'].includes(what) ? await require('./desk').press(w.r, what, run) : await run();
  return String(out || '').trim().split(/\s+/).pop() || 'bad';
}

const GENERIC = /^(|текущ\S*|эт[ауо]\S*|активн\S*|открыт\S*|браузер\S*|вкладк\S*|browser|tab|current|сейчас|ее|её|окно)( (текущ\S*|эт[ауо]\S*|активн\S*|открыт\S*|браузер\S*|вкладк\S*|в|на|сейчас|окно))*$/;

function matches(w, arg) {
  const hay = pc().norm(`${w.title} ${w.proc}`);
  return pc().queryVariants(arg).some((v) => v && hay.includes(v));
}

const FAIL = {
  gone: 'окно уже закрыто или сменилось',
  away: 'человек уже переключился на другое окно',
  nofocus: 'не получилось сделать окно активным (Windows не разрешила); попроси пользователя щёлкнуть по окну браузера и повторить',
  keys: 'пользователь как раз держал Ctrl, Shift, Alt или Win — нажимать сочетание в этот момент опасно',
  bad: 'неизвестное действие',
};

async function closeTab(arg) {
  if (!WIN) return { ok: false, text: 'это умею только в Windows.' };
  const wins = (await listWindows()).filter(isBrowser);
  if (!wins.length) return { ok: false, text: 'открытого браузера не нашла. Скажи об этом.' };
  const a = pc().norm(arg);
  const w = GENERIC.test(a) ? wins[0] : wins.find((x) => matches(x, arg));
  if (!w) {
    return {
      ok: false,
      text: `вкладку «${arg}» не нашла: закрыть можно только вкладку, которая сейчас на виду в окне браузера (сейчас: ${wins.map((x) => `«${x.title}»`).slice(0, 3).join(', ')}). Скажи об этом.`,
    };
  }
  if (unsaved(w.title)) return { ok: false, text: `в заголовке «${w.title}» похоже на несохранённую работу, вкладку не закрываю. Скажи об этом.` };
  const denied = refusal('pcCloseTab');
  if (denied) return { ok: false, text: denied };
  const r = await actOn(w, 'tab');
  if (r !== 'ok') return { ok: false, text: `вкладку не закрыла: ${FAIL[r] || r}.` };
  pushUndo({ kind: 'window', what: 'tab', h: w.h, pid: w.pid, title: w.title });
  return {
    ok: true,
    show: `закрыта вкладка «${w.title}»`,
    text: `закрыта вкладка «${w.title}» (нажато Ctrl+W в окне браузера). Вернуть: Ctrl+Shift+T в браузере или «верни как было». Скажи это пользователю.`,
  };
}

async function closeWindow(arg, confirm) {
  if (!WIN) return { ok: false, text: 'это умею только в Windows.' };
  const wins = await listWindows();
  const a = pc().norm(arg);
  // «Это окно», «текущее» — то, что сейчас сверху (окно самой Tasi в список не попадает).
  const w = /^(браузер\S*|browser)$/.test(a) ? wins.find(isBrowser) : GENERIC.test(a) ? wins.find((x) => !x.min) : wins.find((x) => matches(x, arg));
  if (!w) return { ok: false, text: `открытого окна «${arg}» не нашла. Скажи об этом.` };
  // Окно папки (Проводник) закрывать можно: закрывается только оно, сам Проводник и рабочий стол живут дальше.
  const folder = isFolder(w);
  if (NEVER_CLOSE.test(w.proc) && !folder && !(TEST_PIDS.size && TEST_PIDS.has(w.pid))) {
    return { ok: false, text: `окно «${w.title}» (${w.proc}) — системное или консоль, такие я не закрываю. Скажи об этом.` };
  }
  if (unsaved(w.title)) {
    return { ok: false, text: `в заголовке «${w.title}» похоже на несохранённую работу, окно не закрываю. Предложи пользователю сначала сохранить.` };
  }
  if (!isBrowser(w) && !folder) {
    // Не браузер и не папка — только после «да»: программа может потерять то, что в ней открыто.
    const answer = await confirm(`Закрыть окно «${w.title}»?`, `${w.proc}. Закрываю как крестиком: если там есть несохранённое, программа сама спросит.`);
    if (!answer.yes) return pc().declined(answer);
  }
  const denied = refusal('pcCloseWindow');
  if (denied) return { ok: false, text: denied };
  const r = await actOn(w, 'close');
  if (r !== 'ok') return { ok: false, text: `окно не закрыла: ${FAIL[r] || r}.` };
  return {
    ok: true,
    show: `закрыто окно «${w.title}»`,
    text: `окну «${w.title}» отправлена команда закрыться (как крестиком; если там было несохранённое, программа сама спросит). ` +
      (isBrowser(w) ? 'Вернуть вкладки: открыть браузер и нажать Ctrl+Shift+T. ' : 'Вернуть: открыть программу снова. ') +
      'Скажи это пользователю.',
  };
}

// ---------- файлы и папки ----------

function resolve(arg) {
  return pc().resolvePath(arg);
}

async function show(arg) {
  const p = resolve(arg);
  if (!p || !fs.existsSync(p)) return { ok: false, text: `не нашла «${arg}». Сначала найди файл командой НАЙТИ ФАЙЛ.` };
  const why = guard(p, 'read');
  if (why) return { ok: false, text: why };
  shell.showItemInFolder(p);
  return { ok: true, show: path.basename(p) || p, text: `в Проводнике открыта папка, где лежит ${p}, и он выделен.` };
}

// «что | куда»: куда — папка (путь, номер из поиска или «загрузки», «документы»...).
async function move(arg) {
  const [what, where] = String(arg).split('|').map((s) => s.trim());
  if (!what || !where) return { ok: false, text: 'нужно так: [[ПЕРЕМЕСТИТЬ: что | в какую папку]].' };
  const from = resolve(what);
  const dir = resolve(where);
  if (!from || !fs.existsSync(from)) return { ok: false, text: `не нашла «${what}». Сначала найди его командой НАЙТИ ФАЙЛ.` };
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return { ok: false, text: `папки «${where}» нет. Её можно создать командой СОЗДАТЬ ПАПКУ (если разрешено).` };
  }
  const why = guard(from, 'item') || guard(dir, 'place');
  if (why) return { ok: false, text: `отказ: ${why}. Скажи об этом пользователю.` };
  if (under(dir, from)) return { ok: false, text: 'папку нельзя положить внутрь неё самой.' };
  if (same(path.dirname(from), dir)) return { ok: false, text: `«${path.basename(from)}» уже лежит в этой папке.` };
  const to = freeName(dir, path.basename(from));
  let item;
  // С рабочего стола — персонаж берёт значок в руки и уносит к папке (src/pc/desk.js); файл переносится, когда взяла.
  await require('./desk').carry(from, dir, { grab: async () => (item = await moveOne(from, to)) });
  pushUndo({ kind: 'move', items: [item], dirs: [] });
  return {
    ok: true,
    show: `«${path.basename(from)}» → ${path.basename(dir)}`,
    text: `перемещено: ${from} → ${to}. Вернуть: «верни как было». Скажи пользователю, куда положила и как вернуть.`,
  };
}

// «что | новое имя».
async function rename(arg) {
  const [what, name] = String(arg).split('|').map((s) => s.trim());
  if (!what || !name) return { ok: false, text: 'нужно так: [[ПЕРЕИМЕНОВАТЬ: что | новое имя]].' };
  const from = resolve(what);
  if (!from || !fs.existsSync(from)) return { ok: false, text: `не нашла «${what}». Сначала найди его командой НАЙТИ ФАЙЛ.` };
  const isDir = fs.statSync(from).isDirectory();
  let next = name;
  // Расширение сохраняем, если в новом имени его не написали.
  if (!isDir && !path.extname(next) && path.extname(from)) next += path.extname(from);
  const bad = badName(next);
  if (bad) return { ok: false, text: `так назвать нельзя: ${bad}.` };
  if (!isDir && pc().RUNNABLE.test(next) && path.extname(next).toLowerCase() !== path.extname(from).toLowerCase()) {
    return { ok: false, text: 'превращать файл в программу или скрипт (менять расширение на .exe, .bat и т. п.) нельзя.' };
  }
  const to = path.join(path.dirname(from), next);
  const why = guard(from, 'item') || guard(to, 'new');
  if (why) return { ok: false, text: `отказ: ${why}. Скажи об этом пользователю.` };
  if (fs.existsSync(to) && !same(to, from)) return { ok: false, text: `«${next}» в этой папке уже есть, перезаписывать не буду.` };
  if (from === to) return { ok: false, text: 'имя и так такое.' };
  const item = await moveOne(from, to);
  pushUndo({ kind: 'move', items: [item], dirs: [] });
  return { ok: true, show: `«${path.basename(from)}» → «${next}»`, text: `переименовано: ${from} → ${to}. Вернуть: «верни как было». Скажи это пользователю.` };
}

// «где | имя» или полный путь новой папки.
async function mkdir(arg) {
  const parts = String(arg).split('|').map((s) => s.trim());
  let target;
  if (parts.length >= 2) {
    const dir = resolve(parts[0]);
    if (!dir || !fs.existsSync(dir)) return { ok: false, text: `папки «${parts[0]}» нет.` };
    const bad = badName(parts[1]);
    if (bad) return { ok: false, text: `так назвать папку нельзя: ${bad}.` };
    target = path.join(dir, parts[1]);
  } else {
    target = resolve(parts[0]);
    if (!target) return { ok: false, text: 'нужно так: [[СОЗДАТЬ ПАПКУ: где | имя]], например [[СОЗДАТЬ ПАПКУ: документы | Учёба]].' };
    const bad = badName(path.basename(target));
    if (bad) return { ok: false, text: `так назвать папку нельзя: ${bad}.` };
  }
  const why = guard(path.dirname(target), 'place') || guard(target, 'new');
  if (why) return { ok: false, text: `отказ: ${why}. Скажи об этом пользователю.` };
  if (fs.existsSync(target)) return { ok: false, text: `«${path.basename(target)}» там уже есть.` };
  if (!fs.existsSync(path.dirname(target))) return { ok: false, text: `папки ${path.dirname(target)} нет.` };
  await fs.promises.mkdir(target);
  pushUndo({ kind: 'move', items: [], dirs: [{ path: target, id: identity(target) }] });
  return { ok: true, show: `папка «${path.basename(target)}»`, text: `создана папка ${target}. Убрать (пока она пустая): «верни как было».` };
}

const SORT = [
  ['Картинки', ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'svg', 'tif', 'tiff', 'ico', 'avif']],
  ['Видео', ['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv', 'flv', 'm4v']],
  ['Музыка', ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'wma']],
  ['Документы', ['pdf', 'doc', 'docx', 'rtf', 'odt', 'txt', 'md', 'epub', 'djvu', 'fb2']],
  ['Таблицы', ['xls', 'xlsx', 'csv', 'ods']],
  ['Презентации', ['ppt', 'pptx', 'odp']],
  ['Архивы', ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']],
  ['Установщики', ['exe', 'msi', 'msix', 'appx']],
  ['Торренты', ['torrent']],
];
// Не трогаем: ярлыки, служебные и скрытые файлы, недокачанное.
const KEEP = /^(desktop\.ini|thumbs\.db|ntuser.*|~\$.*|\..*)$|\.(lnk|url|crdownload|part|partial|tmp|download|opdownload|!ut)$/i;
const FRESH_MS = 2 * 60 * 1000;

function plan(dir) {
  const groups = new Map();
  let skipped = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    if (KEEP.test(e.name)) {
      skipped++;
      continue;
    }
    const full = path.join(dir, e.name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (Date.now() - st.mtimeMs < FRESH_MS) {
      skipped++; // только что скачан или ещё пишется
      continue;
    }
    const ext = path.extname(e.name).slice(1).toLowerCase();
    const group = SORT.find(([, exts]) => exts.includes(ext));
    if (!group) {
      skipped++;
      continue;
    }
    // Папка категории занята файлом с тем же именем — эту категорию не раскладываем.
    const target = path.join(dir, group[0]);
    if (guard(target, 'new') || (fs.existsSync(target) && !fs.lstatSync(target).isDirectory())) {
      skipped++;
      continue;
    }
    if (!groups.has(group[0])) groups.set(group[0], []);
    groups.get(group[0]).push(e.name);
  }
  return { groups, skipped };
}

async function organize(arg, confirm) {
  const dir = resolve(arg);
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, text: `папки «${arg}» не нашла.` };
  const why = guard(dir, 'place');
  if (why) return { ok: false, text: `отказ: ${why}. Скажи об этом пользователю.` };
  const { groups, skipped } = plan(dir);
  const total = [...groups.values()].reduce((n, l) => n + l.length, 0);
  if (!total) return { ok: false, text: `в папке ${dir} нечего раскладывать (картинок, видео, документов и т. п. прямо в ней нет${skipped ? `, ${skipped} файлов не трогаю` : ''}).` };
  if (total > 1000) return { ok: false, text: `в папке ${total} файлов — это слишком много за раз, такое лучше разобрать вручную.` };
  const lines = [...groups].map(([g, names]) => {
    const exists = fs.existsSync(path.join(dir, g));
    return `${g}${exists ? '' : ' (новая папка)'} — ${names.length}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''}`;
  });
  const detail = `${lines.join('\n')}${skipped ? `\nНе трогаю: ${skipped} (ярлыки, служебные, свежие и непонятные файлы, папки).` : ''}\nОтменить потом: «верни как было».`;
  const answer = await confirm(`Разложить ${total} файлов в «${path.basename(dir)}» по папкам?`, detail);
  if (!answer.yes) return pc().declined(answer);
  const items = [];
  const dirs = [];
  const failed = [];
  for (const [g, names] of groups) {
    const sub = path.join(dir, g);
    const denied = refusal('pcOrganize') || guard(sub, 'new');
    if (denied) { failed.push(denied); break; }
    if (!fs.existsSync(sub)) {
      try {
        await fs.promises.mkdir(sub);
        dirs.push({ path: sub, id: identity(sub) });
      } catch (err) {
        failed.push(`${g}: ${err.message}`);
        continue;
      }
    }
    for (const name of names) {
      const from = path.join(dir, name);
      const to = freeName(sub, name);
      try {
        const why = refusal('pcOrganize');
        if (why) throw new Error(why);
        const st = fs.lstatSync(from);
        if (!st.isFile() || Date.now() - st.mtimeMs < FRESH_MS) throw new Error('файл изменился');
        items.push(await moveOne(from, to));
      } catch (err) {
        failed.push(`${name}: ${err.code === 'EBUSY' || err.code === 'EPERM' ? 'файл занят программой' : err.message}`);
      }
    }
  }
  if (items.length || dirs.length) pushUndo({ kind: 'move', items, dirs, title: `разбор папки ${path.basename(dir)}` });
  return {
    ok: items.length > 0,
    show: `разложено ${items.length} из ${total}`,
    text: `пользователь согласился, в папке ${dir} разложено ${items.length} файлов:\n${lines.join('\n')}` +
      (failed.length ? `\nНе получилось (${failed.length}): ${failed.slice(0, 5).join('; ')}` : '') +
      '\nВернуть всё как было: «верни как было». Коротко скажи пользователю, что разложила и как вернуть.',
  };
}

// ---------- «верни как было» ----------

async function undo() {
  const last = readUndo().at(-1);
  if (!last) return { ok: false, text: 'отменять нечего: в журнале нет моих действий с файлами и окнами.' };
  const need = last.kind === 'icon' ? 'pcMove' : last.kind === 'window' ? (last.what === 'tab' ? 'pcCloseTab' : 'pcMinimize')
    : last.title ? 'pcOrganize' : last.items?.length ? 'pcMove' : 'pcMkdir';
  const denied = refusal(need);
  if (denied) return { ok: false, text: denied };
  popUndo();
  if (last.kind === 'icon') {
    const r = await require('./desk').place(last.path, last.x, last.y);
    if (r !== 'ok') return { ok: false, text: `значок «${last.name}» вернуть не вышло.` };
    return { ok: true, show: 'значок на прежнем месте', text: `значок «${last.name}» снова на прежнем месте.` };
  }
  if (last.kind === 'window') {
    const w = { h: last.h, pid: last.pid };
    const r = await actOn(w, last.what === 'tab' ? 'reopen' : 'restore');
    if (r !== 'ok' && r !== 'gone') pushUndo(last);
    if (r !== 'ok') return { ok: false, text: `не получилось вернуть (${FAIL[r] || r}). ${last.what === 'tab' ? 'Вкладку можно вернуть в браузере сочетанием Ctrl+Shift+T.' : 'Окно можно открыть щелчком на панели задач.'}` };
    return { ok: true, show: last.what === 'tab' ? 'вкладка возвращена' : 'окно возвращено', text: `${last.what === 'tab' ? `вкладка «${last.title}» снова открыта (Ctrl+Shift+T)` : `окно «${last.title}» снова развёрнуто`}.` };
  }
  let back = 0;
  const failed = [];
  const remaining = [];
  const keptDirs = [];
  for (const item of [...last.items].reverse()) {
    const { from, to } = item;
    try {
      if (!fs.existsSync(to)) throw new Error('его уже нет на новом месте');
      const why = refusal(need) || guard(to, 'item') || guard(from, 'new');
      if (why) throw new Error(why);
      if (item.id !== identity(to)) throw new Error('на новом месте другой файл или его нельзя опознать');
      await moveOne(to, from);
      back++;
    } catch (err) {
      remaining.unshift(item);
      failed.push(`${path.basename(from)}: ${err.message}`);
    }
  }
  let removed = 0;
  for (const entry of [...last.dirs].reverse()) {
    const d = entry.path || entry;
    // Только пустые папки, которые создала я сама. С файлами внутри — оставляю.
    try {
      const why = refusal(need) || guard(d, 'item');
      if (why) throw new Error(why);
      if (entry.id !== identity(d)) throw new Error('папку нельзя опознать');
      fs.rmdirSync(d);
      removed++;
    } catch (err) {
      if (err.code !== 'ENOENT') {
        keptDirs.unshift(entry);
        failed.push(`${path.basename(d)}: ${err.message}`);
      }
    }
  }
  if (remaining.length || keptDirs.length) pushUndo({ ...last, items: remaining, dirs: keptDirs });
  return {
    ok: back > 0 || removed > 0,
    show: `возвращено ${back}${removed ? `, убрано папок: ${removed}` : ''}`,
    text: `отменено последнее действие${last.title ? ` (${last.title})` : ''}: на место вернулось ${back} из ${last.items.length}, убрано созданных пустых папок: ${removed}.` +
      (failed.length ? ` Не получилось: ${failed.slice(0, 5).join('; ')}.` : ''),
  };
}

// ---------- фокус (строгий режим) ----------

async function focusCmd(arg) {
  const focus = require('./focus');
  const a = pc().norm(arg);
  if (/^(снять|сними|стоп|хватит|выключ|отмен|всё|все|закончил|конец|off)/.test(a)) {
    const had = focus.clearTask();
    return { ok: true, show: 'слежка снята', text: had ? 'строгий режим для задачи снят, больше не слежу за отвлечениями.' : 'за отвлечениями я и так не следила.' };
  }
  const [task, dur] = String(arg).split('|').map((s) => s.trim());
  const ms = dur ? pc().parseDuration(dur) : 0;
  const minutes = ms ? Math.min(240, Math.max(5, Math.round(ms / 60000))) : 60;
  const t = focus.setTask(task, minutes);
  return {
    ok: true,
    show: `слежу: ${t.text} (до ${new Date(t.until).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })})`,
    text: `строгий режим включён: ${minutes} мин слежу, чтобы пользователь занимался «${t.text}». Если он отвлечётся (YouTube, соцсети, игры), ` +
      'приложение само предупредит его от твоего имени и через 10 секунд свернёт окно или закроет вкладку (что разрешено в настройках). ' +
      'Отменить можно словом «стоп» или кликом по тебе. Коротко и в своём характере скажи об этом.',
  };
}

// ---------- белый список ----------

const SPOT = /угол|угл|вправо|влево|вверх|вниз|наверх|сюда|правы|левы|верхн|нижн|центр|середин/i;
const COMMANDS = {
  'ЗАКРЫТЬ ВКЛАДКУ': { run: (a) => closeTab(a), label: 'Закрываю вкладку', play: 'pcCloseTab' },
  'ЗАКРЫТЬ ОКНО': { run: (a, confirm) => closeWindow(a, confirm), label: 'Закрываю окно', play: 'pcCloseWindow' },
  'ПОКАЗАТЬ В ПАПКЕ': { run: (a) => show(a), label: 'Показываю', play: 'pcOpen' },
  // «Перемести папку в правый верхний угол» — это про значок на столе, а не про перенос файла в другую папку.
  ПЕРЕМЕСТИТЬ: { run: (a, _c, _s, said) => (SPOT.test(String(a).split('|')[1] || '') ? require('./desk').moveIcon(a, said) : move(a)), label: 'Перемещаю', play: 'pcMove' },
  ПЕРЕИМЕНОВАТЬ: { run: (a) => rename(a), label: 'Переименовываю', play: 'pcMove' },
  ЗНАЧОК: { run: (a, _c, _s, said) => require('./desk').moveIcon(a, said), label: 'Двигаю значок', play: 'pcMove' },
  'СОЗДАТЬ ПАПКУ': { run: (a) => mkdir(a), label: 'Создаю папку', play: 'pcMkdir' },
  'РАЗОБРАТЬ ПАПКУ': { run: (a, confirm) => organize(a, confirm), label: 'Разбираю папку', play: 'pcOrganize' },
  ВЕРНУТЬ: { run: () => undo(), label: 'Возвращаю как было', play: 'any' },
  ФОКУС: { run: (a) => focusCmd(a), label: 'Строгий режим', play: 'pcStrict' },
};

function hint(s) {
  if (!allowed(s, 'any')) return '';
  const on = (k) => allowed(s, k);
  const lines = ['Пользователь разрешил тебе немного хозяйничать на компьютере. Делай это по-доброму и с юмором, в своём характере, но только так, как написано ниже:'];
  if (on('pcCloseTab')) lines.push('[[ЗАКРЫТЬ ВКЛАДКУ: текущую или часть названия]] — закрыть вкладку, которая сейчас на виду в браузере (Ctrl+W);');
  if (on('pcCloseWindow')) lines.push('[[ЗАКРЫТЬ ОКНО: название программы или браузер]] — закрыть окно мягко, как крестиком (не браузер — приложение спросит «да»);');
  if (on('pcOpen')) lines.push('[[ПОКАЗАТЬ В ПАПКЕ: номер из поиска или путь]] — открыть Проводник и выделить файл;');
  if (on('pcMove')) lines.push('[[ПЕРЕМЕСТИТЬ: что | в какую папку]] и [[ПЕРЕИМЕНОВАТЬ: что | новое имя]] — что: номер из поиска или полный путь; папка: путь или «документы», «загрузки», «рабочий стол»;');
  if (on('pcMove')) {
    lines.push('[[ЗНАЧОК: какой | куда]] — передвинуть значок на рабочем столе: ты подлетаешь, берёшь его в руки и переносишь. ' +
      'Какой: название значка или «под курсором» (когда пользователь показывает мышкой: «вот этот», «этот»). ' +
      'Куда: «влево», «вправо», «вверх», «вниз», «вниз на 2», «сюда» (туда, где курсор), «в правый нижний угол», «рядом с Корзина». ' +
      'Место пиши так же полно, как сказал пользователь («в правый верхний угол», а не «вверх»); если он место назвал — не переспрашивай «куда?». ' +
      'Места значков ты знаешь сама — не проси пользователя «показать» или «тыкнуть»: просто дай команду в [[ ]], не в (( )); ' +
      'что значок передвинут, говори только после ответа приложения;');
  }
  if (on('pcDelete')) lines.push('[[УДАЛИТЬ ФАЙЛ: номер из поиска или полный путь]] — в корзину и только когда пользователь сам просит удалить; приложение спросит «Да / Нет»;');
  if (on('pcMkdir')) lines.push('[[СОЗДАТЬ ПАПКУ: где | имя]];');
  if (on('pcOrganize')) lines.push('[[РАЗОБРАТЬ ПАПКУ: загрузки, рабочий стол или путь]] — разложить файлы по папкам «Картинки», «Документы», «Видео»...; приложение само покажет план и спросит «да»;');
  lines.push('[[ВЕРНУТЬ: как было]] — отменить твоё последнее действие с файлами или окнами («верни как было», «отмени»);');
  if (on('pcStrict')) {
    lines.push('[[ФОКУС: чем заняться | сколько минут]] — строгий режим: когда пользователь просит не давать ему отвлекаться или ты предложила заняться делом и он согласился, ' +
      'дай эту команду (например, [[ФОКУС: домашка по физике | 45 мин]]); тогда приложение само будет предупреждать от твоего имени, если он полезет в YouTube или соцсети, ' +
      'и через 10 секунд свернёт окно или закроет вкладку. [[ФОКУС: снять]] — перестать следить. Включай только с согласия пользователя.');
  }
  lines.push('Удалять файлы этими командами нельзя, системные папки и папки программ трогать нельзя — приложение откажет. ' +
    'После каждого действия скажи, что сделала и как вернуть.');
  const f = require('./focus').note();
  if (f) lines.push(f);
  return lines.join('\n');
}

module.exports = { COMMANDS, allowed, refusal, hint, guard, listWindows, actOn, isBrowser, unsaved, pushUndo, undo, BROWSERS, NEVER_CLOSE };
