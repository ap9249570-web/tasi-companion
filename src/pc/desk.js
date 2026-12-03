// Персонаж «хозяйничает» на рабочем столе у всех на виду: подлетает к значку, берёт его в руки и переносит,
// подлетает к окну и нажимает крестик. Само действие (перенос файла, закрытие окна) делает тот же код, что и раньше,
// а здесь только спектакль вокруг него: персонаж сообщает «взяла», «положила», «нажала» — и в этот миг
// выполняется настоящее действие. Нет персонажа, выключен или не успел за 9 секунд — действие выполняется сразу.
// Значки рабочего стола читаем и двигаем через оболочку Windows (IFolderView), без чужой памяти и без кликов мышью.
const { app, ipcMain, screen } = require('electron');
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';
const pc = () => require('./pc');
const mascot = () => require('../character/mascot');

// String.raw: в C# есть обратные косые черты.
const DESK_CS = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TasiDesk {
  [ComImport, Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")] class ShellWindowsCo {}
  [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
  interface IShellWindows {
    int Count { get; }
    [return: MarshalAs(UnmanagedType.IDispatch)] object Item(object index);
    [return: MarshalAs(UnmanagedType.IUnknown)] object _NewEnum();
    void Register([MarshalAs(UnmanagedType.IDispatch)] object pid, int hwnd, int swClass, out int plCookie);
    void RegisterPending(int lThreadId, ref object pvarloc, ref object pvarlocRoot, int swClass, out int plCookie);
    void Revoke(int lCookie);
    void OnNavigate(int lCookie, ref object pvarLoc);
    void OnActivated(int lCookie, bool fActive);
    [return: MarshalAs(UnmanagedType.IDispatch)] object FindWindowSW(ref object pvarLoc, ref object pvarLocRoot, int swClass, out int phwnd, int swfwOptions);
  }
  [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IServiceProvider { [return: MarshalAs(UnmanagedType.IUnknown)] object QueryService(ref Guid sid, ref Guid iid); }
  [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellBrowser {
    void GetWindow(out IntPtr h); void ContextSensitiveHelp(bool f);
    void InsertMenusSB(IntPtr a, IntPtr b); void SetMenuSB(IntPtr a, IntPtr b, IntPtr c); void RemoveMenusSB(IntPtr a);
    void SetStatusTextSB(IntPtr a); void EnableModelessSB(bool f); void TranslateAcceleratorSB(IntPtr a, short w);
    void BrowseObject(IntPtr p, uint f); void GetViewStateStream(uint m, out IntPtr s); void GetControlWindow(uint id, out IntPtr h);
    void SendControlMsg(uint id, uint m, IntPtr w, IntPtr l, out IntPtr r);
    [return: MarshalAs(UnmanagedType.IUnknown)] object QueryActiveShellView();
  }
  [ComImport, Guid("cde725b0-ccc9-4519-917e-325d72fab4ce"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFolderView {
    void GetCurrentViewMode(out uint m); void SetCurrentViewMode(uint m);
    [return: MarshalAs(UnmanagedType.IUnknown)] object GetFolder(ref Guid iid);
    void Item(int i, out IntPtr pidl); void ItemCount(uint flags, out int n);
    [return: MarshalAs(UnmanagedType.IUnknown)] object Items(uint flags, ref Guid iid);
    void GetSelectionMarkedItem(out int i); void GetFocusedItem(out int i);
    void GetItemPosition(IntPtr pidl, out POINT pt); void GetSpacing(ref POINT pt); void GetDefaultSpacing(out POINT pt);
    void GetAutoArrange(); void SelectItem(int i, uint f);
    void SelectAndPositionItems(uint n, IntPtr[] pidls, POINT[] pts, uint f);
  }
  [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellFolder {
    void ParseDisplayName(IntPtr h, IntPtr b, [MarshalAs(UnmanagedType.LPWStr)] string n, IntPtr e, out IntPtr p, IntPtr a);
    void EnumObjects(IntPtr h, uint f, out IntPtr e); void BindToObject(IntPtr p, IntPtr b, ref Guid i, out IntPtr o);
    void BindToStorage(IntPtr p, IntPtr b, ref Guid i, out IntPtr o); [PreserveSig] int CompareIDs(IntPtr l, IntPtr a, IntPtr b);
    void CreateViewObject(IntPtr h, ref Guid i, out IntPtr o); void GetAttributesOf(uint n, IntPtr[] a, ref uint f);
    void GetUIObjectOf(IntPtr h, uint n, IntPtr[] a, ref Guid i, IntPtr r, out IntPtr o);
    void GetDisplayNameOf(IntPtr pidl, uint f, IntPtr strret);
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int StrRetToBuf(IntPtr s, IntPtr pidl, StringBuilder b, int n);
  [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);

  static IFolderView View() {
    var sw = (IShellWindows)new ShellWindowsCo();
    object loc = 0, root = Type.Missing; int hwnd;
    var disp = sw.FindWindowSW(ref loc, ref root, 8 /*SWC_DESKTOP*/, out hwnd, 1 /*SWFO_NEEDDISPATCH*/);
    Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"), iid = typeof(IShellBrowser).GUID;
    var br = (IShellBrowser)((IServiceProvider)disp).QueryService(ref sid, ref iid);
    return (IFolderView)br.QueryActiveShellView();
  }
  static string Name(IShellFolder f, IntPtr pidl, uint how) {
    IntPtr s = Marshal.AllocCoTaskMem(1024);
    try { f.GetDisplayNameOf(pidl, how, s); var b = new StringBuilder(1024); StrRetToBuf(s, pidl, b, 1024); return b.ToString(); }
    catch { return ""; } finally { Marshal.FreeCoTaskMem(s); }
  }
  static string Esc(string s) { var b = new StringBuilder(); foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c); } return b.ToString(); }

  // Значки рабочего стола: имя, путь, левый верхний угол. Первая строка — шаг сетки.
  public static string List() {
    var v = View();
    Guid fid = typeof(IShellFolder).GUID;
    var f = (IShellFolder)v.GetFolder(ref fid);
    var sb = new StringBuilder();
    POINT sp = new POINT(); v.GetSpacing(ref sp);
    sb.Append("{\"sx\":" + sp.x + ",\"sy\":" + sp.y + "}\n");
    int n; v.ItemCount(2 /*SVGIO_ALLVIEW*/, out n);
    for (int i = 0; i < n; i++) {
      IntPtr p; v.Item(i, out p);
      POINT pt; v.GetItemPosition(p, out pt);
      sb.Append("{\"i\":" + i + ",\"x\":" + pt.x + ",\"y\":" + pt.y + ",\"name\":\"" + Esc(Name(f, p, 0)) + "\",\"path\":\"" + Esc(Name(f, p, 0x8000)) + "\"}\n");
      CoTaskMemFree(p);
    }
    return sb.ToString();
  }
  // Переставить значок с этим путём разбора (SHGDN_FORPARSING) в точку x, y.
  public static string Place(string path, int x, int y) {
    var v = View();
    Guid fid = typeof(IShellFolder).GUID;
    var f = (IShellFolder)v.GetFolder(ref fid);
    int n; v.ItemCount(2, out n);
    for (int i = 0; i < n; i++) {
      IntPtr p; v.Item(i, out p);
      if (string.Equals(Name(f, p, 0x8000), path, StringComparison.OrdinalIgnoreCase)) {
        var pt = new POINT { x = x, y = y };
        v.SelectAndPositionItems(1, new[] { p }, new[] { pt }, 0x80 /*SVSI_POSITIONITEM*/);
        CoTaskMemFree(p);
        return "ok";
      }
      CoTaskMemFree(p);
    }
    return "gone";
  }
}
'@
`;

// ---------- значки рабочего стола ----------

// { list: [{ name, path, x, y }], sx, sy }: x, y — левый верхний угол клетки значка в точках экрана, sx, sy — шаг сетки.
async function icons() {
  const res = { list: [], sx: 76, sy: 100 };
  if (!WIN) return res;
  const out = await module.exports.ask('L');
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line);
      if ('sx' in o) Object.assign(res, { sx: o.sx || 76, sy: o.sy || 100 });
      else res.list.push(o);
    } catch {}
  }
  return res;
}

function place(p, x, y) {
  if (!WIN) return Promise.resolve('bad');
  return module.exports
    .ask(`P ${Buffer.from(String(p), 'utf8').toString('base64')} ${Math.round(x)} ${Math.round(y)}`)
    .then((o) => o.trim().split(/\s+/).pop())
    .catch(() => 'bad');
}

// Один PowerShell на все вопросы о значках: запуск нового занимает 2–3 с и нагружает процессор (персонаж подтормаживал).
// Строка запроса — «L» (список) или «P путь-в-base64 x y»; ответ кончается строкой END. Простаивает две минуты — закрываем.
let worker = null;
let queue = Promise.resolve();
const WORKER_PS = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
${DESK_CS}
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null) { break }
  $a = $l.Split(' ')
  try {
    if ($a[0] -eq 'L') { [Console]::Out.WriteLine([TasiDesk]::List()) }
    else { [Console]::Out.WriteLine([TasiDesk]::Place([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a[1])), [int]$a[2], [int]$a[3])) }
  } catch { [Console]::Out.WriteLine('bad') }
  [Console]::Out.WriteLine('END')
  [Console]::Out.Flush()
}`;
function startWorker() {
  const script = require('../core/pstypes').cacheTypes(WORKER_PS);
  const child = require('child_process').spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
  );
  const w = { child, buf: '', wait: null, idle: null };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    w.buf += d;
    const m = /(^|\r?\n)END\r?\n/.exec(w.buf);
    if (!m || !w.wait) return;
    const out = w.buf.slice(0, m.index);
    w.buf = w.buf.slice(m.index + m[0].length);
    const cb = w.wait;
    w.wait = null;
    cb(null, out);
  });
  const dead = () => {
    if (worker === w) worker = null;
    w.wait?.(new Error('PowerShell закрылся'));
    w.wait = null;
  };
  child.on('exit', dead);
  child.on('error', dead);
  child.stdin.on('error', () => {});
  return w;
}
function ask(line) {
  const job = queue.then(
    () =>
      new Promise((resolve, reject) => {
        worker ||= startWorker();
        const w = worker;
        clearTimeout(w.idle);
        const timer = setTimeout(() => {
          w.wait = null;
          w.child.kill();
          reject(new Error('нет ответа'));
        }, 25000);
        w.wait = (err, out) => {
          clearTimeout(timer);
          w.idle = setTimeout(() => w.child.kill(), 120000);
          err ? reject(err) : resolve(out);
        };
        w.child.stdin.write(line + '\n');
      })
  );
  queue = job.catch(() => {});
  return job;
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const BIN = '::{645FF040-5081-101B-9F08-00AA002F954E}';

// Значок файла или папки на рабочем столе (или корзины: BIN). Нет на столе — null.
async function iconOf(p) {
  if (!WIN || !p) return null;
  const { list, sx } = await icons().catch(() => ({ list: [], sx: 76 }));
  const it = list.find((i) => (p === BIN ? i.path.toUpperCase() === BIN : !i.path.startsWith('::') && samePath(i.path, p)));
  return it ? { ...it, sx } : null;
}

// Середина картинки значка в точках окна (для персонажа).
function center(icon) {
  const d = screen.screenToDipPoint({ x: icon.x + icon.sx / 2, y: icon.y + 26 });
  return { x: Math.round(d.x), y: Math.round(d.y) };
}

// Картинка значка для рук персонажа: настоящая иконка файла или значок-эмодзи, если Windows её не отдала.
async function look(icon) {
  let img = null;
  if (!icon.path.startsWith('::')) {
    try {
      img = (await app.getFileIcon(icon.path, { size: 'large' })).toDataURL();
    } catch {}
  }
  let emoji = '📄';
  if (icon.path.toUpperCase() === BIN) emoji = '🗑️';
  else if (icon.path.startsWith('::')) emoji = '💻';
  else {
    try {
      if (fs.statSync(icon.path).isDirectory()) emoji = '📁';
    } catch {}
  }
  return { img, emoji };
}

// Значок, спрятанный на время игры, записан в файл: упадёт Tasi посреди игры — при следующем запуске вернём на место.
const pendingFile = () => path.join(app.getPath('userData'), 'desk-pending.json');
function remember(p) {
  try {
    if (p) fs.writeFileSync(pendingFile(), JSON.stringify(p));
    else fs.rmSync(pendingFile(), { force: true });
  } catch {}
}
async function restore() {
  let p = null;
  try {
    p = JSON.parse(fs.readFileSync(pendingFile(), 'utf8'));
  } catch {}
  if (p?.path) await place(p.path, p.x, p.y);
  remember(null);
}

// ---------- спектакль ----------

let seq = 0;
const waiting = new Map();

// spec уходит персонажу (src/character/character.js, chore). on: { grab, drop, hit } — что сделать в этот миг.
// Возвращается, когда спектакль закончен и все шаги сделаны (на тайм-ауте недоделанные шаги делаются сразу);
// ошибка шага — ошибка всего вызова.
// optional: персонаж занят и отказался — шаги не делаем вовсе (игра от скуки).
function perform(spec, on = {}, { limit = 12000, optional = false } = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    let chain = Promise.resolve();
    let error = null;
    let ended = false;
    const fire = (step) => {
      const f = on[step];
      if (!f) return;
      delete on[step];
      chain = chain.then(f).catch((e) => (error ||= e));
    };
    const finish = (skip) => {
      if (ended) return;
      ended = true;
      waiting.delete(id);
      clearTimeout(timer);
      if (!(skip && optional)) for (const s of Object.keys(on)) fire(s);
      chain.then(() => (error ? reject(error) : resolve()));
    };
    const timer = setTimeout(() => finish(false), limit);
    waiting.set(id, (step) => (step === 'done' || step === 'skip' ? finish(step === 'skip') : fire(step)));
    if (!mascot().isVisible()) return finish(true);
    mascot().send('char:chore', { id, ...spec });
  });
}

// Нажать рукой кнопку окна и в этот миг сделать action(). r — [left, top, right, bottom] окна в точках экрана.
// what: close — крестик, min — «свернуть», tab — вкладка у левого края. Возвращает результат action().
async function press(r, what, action) {
  if (!Array.isArray(r) || r.length !== 4 || !screen || !mascot().isVisible()) return action();
  const d = screen.screenToDipRect(null, { x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1] });
  const at = what === 'tab'
    ? { x: d.x + Math.min(170, d.width / 3), y: d.y + 18 }
    : { x: d.x + d.width - (what === 'min' ? 115 : 24), y: d.y + 16 };
  let out;
  await perform({ kind: 'press', at: { x: Math.round(at.x), y: Math.round(at.y) }, hard: what === 'close' }, { hit: async () => (out = await action()) });
  return out;
}

// Унести файл с рабочего стола: подлетает к значку, берёт (grab — тут файл и переносится), летит к значку
// папки назначения или корзины (dest) и опускает туда (drop); нет такого значка — забрасывает за спину.
// Файл не на столе — просто делаем действие.
async function carry(file, dest, on) {
  const icon = await iconOf(file);
  if (!icon) {
    for (const k of ['grab', 'drop']) if (on[k]) await on[k]();
    return;
  }
  const to = dest ? await iconOf(dest) : null;
  await perform({ kind: 'carry', from: center(icon), to: to ? center(to) : null, ...(await look(icon)) }, on, { limit: 15000 });
}

// ---------- команда [[ЗНАЧОК: какой | куда]] ----------

const norm = (s) => pc().norm(s);
const HERE = /^(|эт\S*|вот\S*|тот|та|то|под (курсором|мышк\S*|стрелк\S*)|курсор\S*|мышк\S*|которы\S* (показываю|указываю)|сюда|здесь)( .*)?$/;

// Значок под курсором мыши (или ближайший к нему, если курсор рядом).
function underCursor(list, sx, sy) {
  const m = screen.dipToScreenPoint(screen.getCursorScreenPoint());
  let best = null;
  let bestD = Infinity;
  for (const i of list) {
    const d = Math.hypot(m.x - (i.x + sx / 2), m.y - (i.y + sy / 2));
    if (d < bestD) [best, bestD] = [i, d];
  }
  return bestD < Math.max(sx, sy) * 1.2 ? best : null;
}

// Ближайшая к точке свободная клетка сетки значков.
function freeCell(list, sx, sy, x, y) {
  const x0 = Math.min(...list.map((i) => i.x));
  const y0 = Math.min(...list.map((i) => i.y));
  const area = screen.getPrimaryDisplay().workArea;
  // Своя клетка тоже занята: иначе «вправо» в тесном ряду возвращало значок на то же место.
  const busy = new Set(list.map((i) => `${Math.round((i.x - x0) / sx)},${Math.round((i.y - y0) / sy)}`));
  const maxC = Math.floor((area.x + area.width - x0 - sx) / sx);
  const maxR = Math.floor((area.y + area.height - y0 - sy) / sy);
  const c0 = Math.max(0, Math.min(maxC, Math.round((x - x0) / sx)));
  const r0 = Math.max(0, Math.min(maxR, Math.round((y - y0) / sy)));
  for (let ring = 0; ring <= Math.max(maxC, maxR); ring++) {
    for (let dc = -ring; dc <= ring; dc++) {
      for (let dr = -ring; dr <= ring; dr++) {
        if (Math.max(Math.abs(dc), Math.abs(dr)) !== ring) continue;
        const c = c0 + dc;
        const r = r0 + dr;
        if (c < 0 || r < 0 || c > maxC || r > maxR || busy.has(`${c},${r}`)) continue;
        return { x: x0 + c * sx, y: y0 + r * sy };
      }
    }
  }
  return null;
}

// Точка экрана по словам «куда» или null, если места в словах нет. onlyEdge — только углы, края и центр
// (так читаем фразу самого человека, где есть и другие слова).
const UP = /(^| )(верх\S*|вверх\S*|наверх\S*|сверху)( |$)/;
const DOWN = /(^| )(низ\S*|вниз\S*|снизу|нижн\S*)( |$)/;
const RIGHT = /(^| )(правы\S*|прав(ого|ом|ому|ая|ую|ое|ой)|вправо|справа|направо)( |$)/;
const LEFT = /(^| )(левы\S*|лев(ого|ом|ому|ая|ую|ое|ой)|влево|слева|налево)( |$)/;
function spot(q, icon, sx, sy, area, onlyEdge = false) {
  if (!q) return onlyEdge ? null : { x: icon.x + sx, y: icon.y };
  const right = area.x + area.width - sx;
  const bottom = area.y + area.height - sy;
  const h = RIGHT.test(q) ? 1 : LEFT.test(q) ? -1 : 0;
  const v = DOWN.test(q) ? 1 : UP.test(q) ? -1 : 0;
  // «правый верхний», «в угол», «в самый верх», «к правому краю» — к краям экрана.
  const edge = /угол|угл|кра[йюяе]|сам\S* (верх|низ|прав|лев)|правы|правом|левы|левом|верхн|нижн/.test(q);
  if (/центр|середин/.test(q)) return { x: area.x + area.width / 2 - sx / 2, y: area.y + area.height / 2 - sy / 2 };
  if (edge && (h || v || /угол|угл/.test(q))) {
    return {
      x: h > 0 ? right : h < 0 ? area.x : /угол|угл/.test(q) ? area.x : icon.x,
      y: v > 0 ? bottom : v < 0 ? area.y : /угол|угл/.test(q) ? area.y : icon.y,
    };
  }
  if (onlyEdge) return null;
  if (/(^| )(сюда|курсор|мышк)/.test(q)) {
    const m = screen.dipToScreenPoint(screen.getCursorScreenPoint());
    return { x: m.x - sx / 2, y: m.y - sy / 2 };
  }
  if (h || v) {
    const n = Math.min(20, Number(q.match(/\d+/)?.[0]) || 1);
    return { x: icon.x + h * sx * n, y: icon.y + v * sy * n };
  }
  return null;
}

async function moveIcon(arg, said = '') {
  if (!WIN) return { ok: false, text: 'это умею только в Windows.' };
  const [what = '', where = ''] = String(arg).split('|').map((s) => s.trim());
  const { list, sx, sy } = await icons();
  if (!list.length) return { ok: false, text: 'значков на рабочем столе не нашла. Скажи об этом.' };
  const w = norm(what);
  const named = (q) => list.find((i) => norm(i.name) === q) || list.find((i) => norm(i.name).includes(q));
  const icon = HERE.test(w) ? underCursor(list, sx, sy) : named(w);
  if (!icon) {
    return {
      ok: false,
      text: HERE.test(w)
        ? 'под курсором мыши нет значка. Попроси навести мышку прямо на значок и повторить, или назвать его.'
        : `значка «${what}» на рабочем столе нет. Есть: ${list.slice(0, 15).map((i) => `«${i.name}»`).join(', ')}.`,
    };
  }
  // Куда: «влево», «вниз на 2», «сюда» (к курсору), «рядом с Корзиной», «в правый верхний угол»; ничего — на клетку вправо.
  // Модель иногда пересказывает место короче, чем сказал человек («вверх» вместо «в правый верхний угол»):
  // угол или край из слов самого человека важнее.
  const area = screen.getPrimaryDisplay().workArea;
  let to = spot(norm(where), icon, sx, sy, area);
  const own = said && spot(norm(said), icon, sx, sy, area, true);
  if (own) to = own;
  if (!to) {
    const other = named(norm(where).replace(/^(рядом|к|ко|возле|около)( с| со)? /, ''));
    if (!other) return { ok: false, text: `не поняла, куда («${where}»): скажи «влево», «вниз на 2», «сюда» (к курсору), «в правый верхний угол» или «рядом с <значок>».` };
    to = { x: other.x + sx, y: other.y };
  }
  const cell = freeCell(list, sx, sy, to.x, to.y);
  if (!cell) return { ok: false, text: 'свободного места на рабочем столе не нашла.' };
  const home = { path: icon.path, x: icon.x, y: icon.y };
  await perform(
    { kind: 'carry', from: center({ ...icon, sx }), to: center({ ...cell, sx }), ...(await look({ ...icon, sx })) },
    {
      grab: async () => {
        remember(home);
        await module.exports.place(home.path, -400, -400);
      },
      drop: async () => {
        await module.exports.place(home.path, cell.x, cell.y);
        remember(null);
      },
    },
    { limit: 15000 }
  );
  // Проверяем по-настоящему: значок стоит там, куда клали? «ok» от Windows ещё ничего не значит
  // (при «Упорядочить значки автоматически» Windows молча возвращает его в ряд).
  const now = (await icons().catch(() => ({ list: [] }))).list.find((i) => i.path === icon.path);
  const there = now && Math.abs(now.x - cell.x) <= sx / 2 && Math.abs(now.y - cell.y) <= sy / 2;
  if (!there) {
    if (!now || now.x < area.x || now.y < area.y) await module.exports.place(home.path, home.x, home.y);
    return {
      ok: false,
      text: `значок «${icon.name}» НЕ передвинут: Windows оставила его на месте (возможно, на рабочем столе включено ` +
        '«Упорядочить значки автоматически» — правый клик по столу → «Вид»). Честно скажи пользователю, что не получилось.',
    };
  }
  require('./pcplay').pushUndo({ kind: 'icon', ...home, name: icon.name });
  return { ok: true, show: `значок «${icon.name}» передвинут`, text: `значок «${icon.name}» передвинут. Вернуть: «верни как было».` };
}

// ---------- игра со значками от скуки ----------
// Изредка, когда человек рядом, но ничего не делает: берёт случайный значок, играет с ним и кладёт на то же место.

let playTimer = null;
let getSettings = () => ({});
const rand = (a, b) => a + Math.random() * (b - a);

function schedulePlay() {
  clearTimeout(playTimer);
  playTimer = setTimeout(playOnce, rand(3, 7) * 60 * 1000);
}

// want — она сама захотела поиграть (внутренняя жизнь, src/core/life.js). С включённой внутренней жизнью
// случайный таймер не играет: значки берёт только от скуки. Возвращает true, если поиграла.
async function playOnce(want = false) {
  let played = false;
  try {
    const idle = require('electron').powerMonitor.getSystemIdleTime();
    const s = getSettings();
    const when = want ? idle >= 10 && idle < 300 : s.innerLife === false && idle >= 15 && idle < 80;
    if (WIN && s.deskPlay !== false && s.characterWalk !== false && s.mode !== 'quiet' && when && mascot().isVisible() && !mascot().handled()) {
      const { list, sx } = await icons();
      const area = screen.getPrimaryDisplay().workArea;
      const ok = list.filter((i) => i.x >= area.x && i.y >= area.y && i.x < area.x + area.width - sx && i.y < area.y + area.height - 80);
      const icon = ok[Math.floor(Math.random() * ok.length)];
      if (icon) {
        const home = { path: icon.path, x: icon.x, y: icon.y };
        const c = center({ ...icon, sx });
        await perform(
          { kind: 'carry', from: c, to: c, play: true, ...(await look(icon)) },
          {
            grab: async () => {
              remember(home);
              await place(home.path, -400, -400); // в руках — значит, на столе его нет
            },
            drop: async () => {
              await place(home.path, home.x, home.y);
              remember(null);
            },
          },
          { limit: 25000, optional: true }
        );
        played = true;
      }
    }
  } catch {}
  if (!want) schedulePlay();
  return played;
}

function init(settings) {
  getSettings = settings;
  ipcMain.on('char:chore', (_e, m) => waiting.get(m?.id)?.(String(m?.step || '')));
  if (!WIN) return;
  restore();
  schedulePlay();
}

module.exports = { init, ask, icons, place, iconOf, press, carry, perform, playOnce, moveIcon, BIN };
