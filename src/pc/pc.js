// Управление компьютером: только белый список действий, никаких произвольных команд от модели.
// Модель просит действие командой [[ВИД: аргумент]] (как поиск в интернете), приложение выполняет
// его само. Аргументы модели никогда не попадают в текст скриптов PowerShell: туда подставляются
// только числа и заранее известные строки. Удаление, выключение и смена настроек — после «Да».
const { app, shell } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';

// ---------- запуск PowerShell и программ ----------

// Сам запуск PowerShell на этом ПК занимает ~1.5 с: из-за этого каждое действие подлагивало.
// Поэтому один процесс держим запущенным заранее (-Command - ждёт скрипт на входе), а скрипт отдаём ему
// одной строкой в base64. После каждого вызова сразу заводим следующий запасной.
// Значения (адреса, имена) по-прежнему не попадают в текст скрипта: они идут в $env:… в base64.
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'];
let spare = null;

function spawnPs() {
  const child = spawn('powershell.exe', PS_ARGS, { windowsHide: true });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.dead = false;
  child.on('exit', () => {
    child.dead = true;
    if (spare === child) spare = null;
  });
  return child;
}

function warm() {
  if (WIN && (!spare || spare.dead)) spare = spawnPs();
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

function powershell(script, timeout = 15000, env = null) {
  return new Promise((resolve, reject) => {
    const child = spare && !spare.dead ? spare : spawnPs();
    spare = null;
    warm();
    const vars = Object.entries(env || {})
      .filter(([k]) => /^\w+$/.test(k))
      .map(([k, v]) => `$env:${k} = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(v)}'))\n`)
      .join('');
    const full = '[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$ErrorActionPreference = "Stop"\n' + vars + require('../core/pstypes').cacheTypes(script);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`PowerShell не ответил за ${Math.round(timeout / 1000)} с`));
    }, timeout);
    child.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new Error(String(err || `код ${code}`).trim().split('\n')[0]));
    });
    child.stdin.end(
      `$ErrorActionPreference = 'Stop'; try { iex ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(full)}'))) } ` +
        'catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }\n'
    );
  });
}

// Запустить программу отдельно от Tasi (без оболочки: аргументы не разбираются как команда).
function launch(file, args = []) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
}

async function openPath(p) {
  const err = await shell.openPath(p);
  if (err) throw new Error(err);
}

// ---------- текст: сравнение названий ----------

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const translit = (s) => s.replace(/[а-я]/g, (c) => TRANSLIT[c] ?? c);

// Как программы обычно называют вслух по-русски.
const APP_ALIASES = {
  хром: 'chrome', гугл: 'chrome', 'гугл хром': 'chrome', дискорд: 'discord', стим: 'steam', телеграм: 'telegram',
  телеграмм: 'telegram', ворд: 'word', эксель: 'excel', ексель: 'excel', 'повер поинт': 'powerpoint', пауэрпоинт: 'powerpoint',
  спотифай: 'spotify', вскод: 'visual studio code', 'вс код': 'visual studio code', 'вижуал студио код': 'visual studio code',
  'визуал студио код': 'visual studio code', 'вижуал студио': 'visual studio', фаерфокс: 'firefox', файрфокс: 'firefox',
  мозилла: 'firefox', брейв: 'brave', брэйв: 'brave', эдж: 'edge', едж: 'edge', 'яндекс браузер': 'yandex', яндекс: 'yandex', обс: 'obs', вацап: 'whatsapp',
  ватсап: 'whatsapp', вотсап: 'whatsapp', зум: 'zoom', скайп: 'skype', фотошоп: 'photoshop', блендер: 'blender',
  'эпик геймс': 'epic games', эпик: 'epic games', майнкрафт: 'minecraft', дота: 'dota', 'дота 2': 'dota 2', 'вин рар': 'winrar',
  винрар: 'winrar', торрент: 'torrent', 'ноушен': 'notion', обсидиан: 'obsidian', 'вк': 'vk', 'кс': 'counter strike',
};

// Встроенные программы Windows — на случай, если в меню «Пуск» их не нашлось.
const BUILTIN = [
  { names: ['блокнот', 'notepad'], title: 'Блокнот', exe: 'notepad.exe' },
  { names: ['калькулятор', 'calculator', 'calc'], title: 'Калькулятор', exe: 'calc.exe' },
  { names: ['paint', 'пейнт', 'паинт'], title: 'Paint', exe: 'mspaint.exe' },
  { names: ['проводник', 'explorer', 'мой компьютер', 'этот компьютер'], title: 'Проводник', exe: 'explorer.exe' },
  { names: ['диспетчер задач', 'task manager'], title: 'Диспетчер задач', exe: 'taskmgr.exe' },
  { names: ['панель управления', 'control panel'], title: 'Панель управления', exe: 'control.exe' },
  { names: ['параметры', 'настройки windows', 'параметры windows', 'settings'], title: 'Параметры', url: 'ms-settings:' },
];

function score(name, query) {
  const n = norm(name);
  if (!n || !query) return 0;
  if (n === query) return 100;
  if (n.startsWith(query + ' ') || n.startsWith(query)) return 85 - Math.min(10, (n.length - query.length) / 4);
  if (new RegExp(`(^| )${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(n)) return 75 - Math.min(10, (n.length - query.length) / 4);
  if (n.includes(query) && query.length >= 4) return 60;
  const words = query.split(' ');
  if (words.length > 1 && words.every((w) => n.includes(w))) return 55;
  return 0;
}

function queryVariants(raw) {
  const q = norm(raw).replace(/^(приложение|программу|программа|игру|игра)\s+/, '');
  const out = new Set([q]);
  if (APP_ALIASES[q]) out.add(APP_ALIASES[q]);
  for (const [ru, en] of Object.entries(APP_ALIASES)) if (q.includes(ru)) out.add(q.replace(ru, en));
  out.add(translit(q));
  return [...out].filter(Boolean);
}

// ---------- приложения ----------

let appsCache = null;
let appsAt = 0;

// Всё, что есть в меню «Пуск» (обычные программы и приложения из Магазина), плюс ярлыки на рабочем столе.
async function listApps() {
  if (appsCache && Date.now() - appsAt < 10 * 60 * 1000) return appsCache;
  const apps = [];
  if (WIN) {
    try {
      const out = await powershell('Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress');
      const list = JSON.parse(out || '[]');
      for (const a of Array.isArray(list) ? list : [list]) if (a?.Name && a?.AppID) apps.push({ title: a.Name, appId: a.AppID });
    } catch (err) {
      console.warn('pc: Get-StartApps:', err.message);
    }
  }
  for (const dir of desktopDirs()) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of names) {
      if (/\.(lnk|url)$/i.test(f)) apps.push({ title: f.replace(/\.(lnk|url)$/i, ''), file: path.join(dir, f) });
    }
  }
  appsCache = apps;
  appsAt = Date.now();
  return apps;
}

function desktopDirs() {
  const dirs = new Set([knownDir('desktop'), path.join(os.homedir(), 'Desktop')]);
  if (process.env.PUBLIC) dirs.add(path.join(process.env.PUBLIC, 'Desktop'));
  if (process.env.OneDrive) dirs.add(path.join(process.env.OneDrive, 'Desktop'));
  return [...dirs].filter(Boolean);
}

function findApp(apps, raw) {
  const variants = queryVariants(raw);
  const ranked = [];
  for (const a of apps) {
    const s = Math.max(...variants.map((v) => score(a.title, v)));
    if (s > 0) ranked.push({ ...a, score: s });
  }
  for (const b of BUILTIN) {
    const s = Math.max(...variants.flatMap((v) => b.names.map((n) => score(n, v))));
    // Встроенный вариант — только если в «Пуске» нет ничего не хуже.
    if (s > 0) ranked.push({ ...b, score: s - 1 });
  }
  ranked.sort((a, b) => b.score - a.score || a.title.length - b.title.length);
  // Одно и то же название бывает и в «Пуске», и на рабочем столе.
  const seen = new Set();
  return ranked.filter((a) => !seen.has(norm(a.title)) && seen.add(norm(a.title)));
}

async function openApp(arg) {
  const found = findApp(await listApps(), arg);
  if (!found.length) {
    return { ok: false, text: `программа «${arg}» не найдена ни в меню «Пуск», ни на рабочем столе. Скажи пользователю, что не нашла, и предложи уточнить название.` };
  }
  const best = found[0];
  // Программа уже открыта (может, свёрнута): показываем её окно, а не запускаем вторую копию.
  const shown = await showRunning(best, arg);
  if (shown) {
    return {
      ok: true,
      show: `${best.title} (уже была открыта)`,
      text: `«${best.title}» уже была открыта: её окно развёрнуто и выведено вперёд. Готово, запускать заново не нужно.`,
    };
  }
  if (best.appId) launch('explorer.exe', [`shell:AppsFolder\\${best.appId}`]);
  else if (best.file) await openPath(best.file);
  else if (best.url) await shell.openExternal(best.url);
  else launch(best.exe);
  const others = found.slice(1, 4).filter((a) => a.score >= best.score - 15).map((a) => `«${a.title}»`);
  const unsure = best.score < 70;
  return {
    ok: true,
    show: best.title,
    text:
      `запущена программа «${best.title}».` +
      (unsure ? ' Название совпало не точно: скажи пользователю, что именно открыла, и спроси, то ли это.' : '') +
      (others.length ? ` Были ещё похожие: ${others.join(', ')}.` : ''),
  };
}

// Имена процесса, по которым узнаём уже запущенную программу: exe из ярлыка или AppID и слова названия
// («Google Chrome» → chrome, «Visual Studio Code» → code). Сравниваем с именем процесса целиком.
function processNames(app, arg) {
  const out = new Set();
  const exe = (p) => p && /\.exe$/i.test(p) && out.add(path.basename(p, path.extname(p)).toLowerCase());
  exe(app.exe);
  exe(app.appId);
  if (app.file && /\.lnk$/i.test(app.file)) {
    try {
      exe(shell.readShortcutLink(app.file).target);
    } catch {}
  }
  for (const s of [app.title, ...queryVariants(arg)]) for (const w of norm(s).split(' ')) if (w.length >= 3) out.add(w);
  // Проводник запущен всегда (это сам рабочий стол), его открываем как обычно.
  out.delete('explorer');
  return [...out];
}

async function showRunning(app, arg) {
  if (!WIN || app.url) return false;
  try {
    const out = await powershell(
      `${WIN_CS}
$names = $env:TASI_NAMES -split "\`n" | Where-Object { $_ }
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne [int]$env:TASI_PID -and ($names -contains $_.ProcessName.ToLower()) } | Select-Object -First 1
if ($p) { [TasiWin]::Show($p.MainWindowHandle, 9); $p.ProcessName }`,
      8000,
      { TASI_NAMES: processNames(app, arg).join('\n'), TASI_PID: String(process.pid) }
    );
    return out.trim() !== '';
  } catch (err) {
    console.warn('pc: running app:', err.message);
    return false;
  }
}

// ---------- сайты ----------

// Браузер, если пользователь его назвал («открой в Brave»): запускаем его самого, иначе — браузер по умолчанию.
const BROWSER_EXE = {
  brave: ['BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
  chrome: ['Google\\Chrome\\Application\\chrome.exe'],
  edge: ['Microsoft\\Edge\\Application\\msedge.exe'],
  firefox: ['Mozilla Firefox\\firefox.exe'],
  opera: ['Programs\\Opera\\opera.exe', 'Programs\\Opera GX\\opera.exe'],
  yandex: ['Yandex\\YandexBrowser\\Application\\browser.exe'],
};
function browserExe(name) {
  const key = /brave|бр[еэ]йв/i.test(name) ? 'brave' : /chrome|хром/i.test(name) ? 'chrome' : /edge|эдж|едж/i.test(name) ? 'edge'
    : /firefox|фаерфокс|файрфокс/i.test(name) ? 'firefox' : /opera|опер/i.test(name) ? 'opera' : /yandex|яндекс/i.test(name) ? 'yandex' : null;
  if (!key || !WIN) return null;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  for (const rel of BROWSER_EXE[key]) for (const r of roots) if (fs.existsSync(path.join(r, rel))) return path.join(r, rel);
  return null;
}

async function openUrl(href, browser) {
  const exe = browser && browserExe(browser);
  if (exe) launch(exe, [href]);
  else await shell.openExternal(href);
}

// Конкретный ролик на YouTube: [[ВИДЕО: что найти | браузер]], «другое» — другой ролик по прошлому запросу.
async function openVideo(arg) {
  const [what, browser] = String(arg || '').split('|').map((s) => s.trim());
  let v;
  try {
    v = await require('../talk/youtube').pick(what);
  } catch (err) {
    console.warn('pc: youtube:', err.message);
  }
  if (!v) return openSite(`https://www.youtube.com/results?search_query=${encodeURIComponent(what || 'видео')}|${browser || ''}`, true);
  const same = !browser && (await inYoutubeTab(v.url));
  if (!same) await openUrl(v.url, browser);
  return {
    ok: true,
    show: `«${v.title}»`,
    text: `в браузере ${same ? 'в уже открытой вкладке YouTube ' : ''}открыто и запущено видео «${v.title}» (${v.url}). Готово: коротко скажи пользователю, какое видео включила. ` +
      'Если попросит другое — [[ВИДЕО: другое]].',
  };
}

async function openSite(arg, plain = false) {
  const [addr, browser] = String(arg).split('|').map((s) => s.trim());
  let url = addr;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
  let u;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, text: `«${arg}» не похоже на адрес сайта.` };
  }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, text: 'открывать можно только адреса http и https.' };
  // Страницу поиска YouTube не открываем: сразу включаем подходящий ролик.
  const q = !plain && require('../talk/youtube').resultsQuery(u);
  if (q) return openVideo(q + (browser ? ' | ' + browser : ''));
  require('../talk/youtube').remember(u.href);
  const same = !browser && YOUTUBE.test(u.hostname) && (await inYoutubeTab(u.href));
  if (!same) await openUrl(u.href, browser);
  return {
    ok: true,
    show: (u.hostname.replace(/^www\./, '') + (same ? ' (в той же вкладке)' : '')),
    text: `в браузере ${same ? 'в уже открытой вкладке YouTube' : ''} открыт сайт ${u.href}. Готово, больше ничего открывать не нужно: коротко скажи пользователю, что открыла.`.replace('  ', ' '),
  };
}

// Ссылку на YouTube открываем в уже открытой вкладке YouTube, а не в новой. Работает, только если
// в каком-то окне браузера активна вкладка YouTube (её видно по заголовку окна): окно выводим вперёд,
// проверяем, что впереди именно оно, и вводим адрес в адресную строку (Ctrl+L). Если хоть что-то
// не так — новая вкладка, как обычно: лучше лишняя вкладка, чем адрес, напечатанный не туда.
// Адрес передаётся через переменную окружения, а не текстом скрипта.
const YOUTUBE = /(^|\.)(youtube\.com|youtu\.be)$/i;
const SAME_TAB_PS = `
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TasiTab {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }
  static void Send(params INPUT[] list) { SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(INPUT))); System.Threading.Thread.Sleep(30); }
  // Нажатия через SendInput: SendKeys из PowerShell браузеры часто не получают.
  public static void Press(ushort vk) { Send(Key(vk, 0, 0), Key(vk, 0, 2)); }
  public static void Ctrl(ushort vk) { Send(Key(0x11, 0, 0), Key(vk, 0, 0), Key(vk, 0, 2), Key(0x11, 0, 2)); }
  public static void Type(string text) { foreach (char c in text) Send(Key(0, c, 4), Key(0, c, 6)); }
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static System.Collections.Generic.List<IntPtr> All() {
    var list = new System.Collections.Generic.List<IntPtr>();
    EnumWindows((h, p) => { if (IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
'@
$browsers = 'brave','chrome','msedge','firefox','opera','browser','vivaldi'
function IsYoutubeBrowser($h) {
  $t = [TasiTab]::Title($h)
  if ($t -notmatch 'YouTube') { return $false }
  $p = Get-Process -Id ([TasiTab]::Pid($h)) -ErrorAction SilentlyContinue
  return ($p -and ($browsers -contains $p.ProcessName.ToLower()))
}
$target = [IntPtr]::Zero
$fg = [TasiTab]::GetForegroundWindow()
if (IsYoutubeBrowser $fg) { $target = $fg } else {
  foreach ($h in [TasiTab]::All()) { if (IsYoutubeBrowser $h) { $target = $h; break } }
}
if ($target -eq [IntPtr]::Zero) { 'none'; exit }
if ([TasiTab]::IsIconic($target)) { [TasiTab]::ShowWindow($target, 9) | Out-Null }
# Нажатие Alt разрешает фоновому процессу вывести чужое окно вперёд.
[TasiTab]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [TasiTab]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[TasiTab]::SetForegroundWindow($target) | Out-Null
Start-Sleep -Milliseconds 250
if ([TasiTab]::GetForegroundWindow() -ne $target -or -not (IsYoutubeBrowser $target)) { 'none'; exit }
[TasiTab]::Ctrl(0x4C) # Ctrl+L — адресная строка
Start-Sleep -Milliseconds 200
if ([TasiTab]::GetForegroundWindow() -ne $target) { 'none'; exit }
[TasiTab]::Type($env:TASI_URL)
$before = [TasiTab]::Title($target)
# Delete убирает автодополнение из истории, если оно приписалось к адресу.
[TasiTab]::Press(0x2E); [TasiTab]::Press(0x0D)
# Проверяем, что переход случился: заголовок вкладки меняется. Нет — значит, ввод ушёл мимо.
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 200
  if ([TasiTab]::Title($target) -ne $before) { 'ok'; exit }
}
"same-title: $before"
`;

async function inYoutubeTab(url) {
  if (!WIN) return false;
  try {
    const out = (await powershell(SAME_TAB_PS, 15000, { TASI_URL: url })).trim();
    if (!out.endsWith('ok')) console.warn('pc: same tab:', out);
    return out.endsWith('ok');
  } catch (err) {
    console.warn('pc: same tab:', err.message);
    return false;
  }
}

// ---------- Spotify ----------
// Музыку из Spotify включаем в самом приложении Spotify, а не на сайте: ссылки spotify:… Windows
// отдаёт приложению. «Любимые треки» — это spotify:collection:tracks. Сама ссылка только открывает
// страницу, поэтому зелёную кнопку «Слушать» нажимаем через UI Automation (Spotify — это Chromium,
// кнопки видны как обычные). Нажимаем, только когда открылась страница «Любимые треки» (её заголовок
// или название в самой кнопке), иначе можно попасть в кнопку прошлой страницы. Кнопку плеера внизу окна не трогаем: она
// продолжила бы то, что играло раньше. В скрипт ничего от модели не попадает.
const SPOTIFY_LIKED = /любим|понрав|лайк|liked|избран|мои треки|мою музыку|моя музыка|коллекц|сохран/;
const SPOTIFY_PLAY_PS = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$any = [System.Windows.Automation.Condition]::TrueCondition
$btn = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$liked = 'Liked Songs|Любимые треки|Понравившиеся|Улюблені|Lieblingssongs|Titres likés|Canciones que te gustan'
$play = '^(Play|Слушать|Воспроизвести|Играть|Відтворити|Слухати|Wiedergeben|Lecture|Reproducir)'
$pause = '^(Pause|Пауза|Приостановить|Pausieren|Pausar)'
$end = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $end) {
  Start-Sleep -Milliseconds 800
  $p = Get-Process Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { continue }
  try {
    $root = $A::FromHandle($p.MainWindowHandle)
    $win = $root.Current.BoundingRectangle
    # Заголовок страницы, а не пункт «Любимые треки» в библиотеке слева: он есть всегда.
    $page = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $any) |
      Where-Object { $_.Current.Name -match "^($liked)$" -and ($_.Current.AriaRole -eq 'heading' -or $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Header) } |
      Select-Object -First 1
    $best = $null
    foreach ($b in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btn)) {
      $n = $b.Current.Name; $r = $b.Current.BoundingRectangle
      if ($n -notmatch $play -and $n -notmatch $pause) { continue }
      if ($r.Width -lt 40) { continue }
      if (-not $win.IsEmpty -and $r.Top -gt $win.Bottom - 140) { continue }
      if (-not $page -and $n -notmatch $liked) { continue }
      if (-not $best -or $r.Top -lt $best.Current.BoundingRectangle.Top) { $best = $b }
    }
    if (-not $best) { continue }
    if ($best.Current.Name -match $pause) { 'playing'; exit }
    $best.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    'ok'; exit
  } catch { continue }
}
'notfound'
`;

async function spotify(arg) {
  if (!WIN) return { ok: false, text: 'Spotify умею включать только в Windows.' };
  const q = String(arg || '').trim();
  const liked = !q || SPOTIFY_LIKED.test(norm(q));
  try {
    await shell.openExternal(liked ? 'spotify:collection:tracks' : `spotify:search:${encodeURIComponent(q)}`);
  } catch {
    return { ok: false, text: 'приложение Spotify не открылось: похоже, оно не установлено. Скажи пользователю об этом; можно предложить открыть open.spotify.com в браузере, но только если он согласится.' };
  }
  if (!liked) {
    return {
      ok: true,
      show: `поиск «${q}»`,
      text: `в приложении Spotify открыт поиск «${q}». Само включить найденное приложение не может: скажи пользователю, что открыла поиск в Spotify и пусть выберет, что включить.`,
    };
  }
  let out = '';
  try {
    out = (await powershell(SPOTIFY_PLAY_PS, 25000)).trim();
  } catch (err) {
    console.warn('pc: spotify:', err.message);
  }
  if (out.endsWith('ok')) return { ok: true, show: 'Любимые треки', text: 'в приложении Spotify открыты и включены «Любимые треки». Готово: коротко скажи, что включила.' };
  if (out.endsWith('playing')) return { ok: true, show: 'Любимые треки', text: 'в приложении Spotify открыты «Любимые треки», и они уже играют.' };
  return {
    ok: true,
    show: 'Любимые треки (открыты)',
    text: 'в приложении Spotify открыты «Любимые треки», но нажать «Слушать» не получилось. Скажи пользователю, что открыла их, и попроси нажать зелёную кнопку. Клавишу «пауза / продолжить» не нажимай: она включит не то.',
  };
}

// ---------- файлы и папки ----------

function knownDir(name) {
  try {
    return app.getPath(name);
  } catch {
    return '';
  }
}

const FOLDERS = {
  загрузки: 'downloads', скачанное: 'downloads', downloads: 'downloads',
  документы: 'documents', 'мои документы': 'documents', documents: 'documents',
  'рабочий стол': 'desktop', desktop: 'desktop',
  изображения: 'pictures', картинки: 'pictures', фото: 'pictures', фотографии: 'pictures', pictures: 'pictures',
  музыка: 'music', music: 'music',
  видео: 'videos', videos: 'videos',
  'домашняя папка': 'home', home: 'home',
};

// Папки пользователя, в которых ищем файлы.
function userRoots() {
  const roots = new Set(['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'].map(knownDir));
  if (process.env.OneDrive) roots.add(process.env.OneDrive);
  return [...roots].filter((r) => r && fs.existsSync(r));
}

const TYPES = {
  pdf: ['pdf'],
  ворд: ['doc', 'docx', 'rtf', 'odt'], word: ['doc', 'docx', 'rtf', 'odt'], документ: ['doc', 'docx', 'rtf', 'odt', 'pdf', 'txt'], документы: ['doc', 'docx', 'rtf', 'odt', 'pdf', 'txt'],
  таблица: ['xls', 'xlsx', 'csv', 'ods'], таблицы: ['xls', 'xlsx', 'csv', 'ods'], эксель: ['xls', 'xlsx'], excel: ['xls', 'xlsx'],
  презентация: ['ppt', 'pptx', 'odp'], презентации: ['ppt', 'pptx', 'odp'],
  картинка: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'], картинки: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'],
  фото: ['jpg', 'jpeg', 'png', 'heic', 'webp'], изображение: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'], скриншот: ['png', 'jpg'],
  видео: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv'],
  музыка: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'], песня: ['mp3', 'flac', 'wav', 'ogg', 'm4a'], аудио: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'],
  архив: ['zip', 'rar', '7z', 'tar', 'gz'], текст: ['txt', 'md'],
};

const SKIP_DIRS = /^(\.|node_modules$|AppData$|\$RECYCLE\.BIN$|__pycache__$|System Volume Information$)/i;

// Последние найденные файлы: «открой второй» — значит второй из этого списка.
let lastFound = [];

function parseFileQuery(raw) {
  const [main, typePart] = String(raw).split('|');
  const exts = new Set();
  const words = [];
  for (const w of norm(`${main} ${typePart || ''}`).split(' ').filter(Boolean)) {
    if (TYPES[w]) TYPES[w].forEach((e) => exts.add(e));
    else if (/^[a-z0-9]{2,5}$/.test(w) && /\.[a-z0-9]{2,5}\b/i.test(raw) && raw.toLowerCase().includes('.' + w)) exts.add(w);
    else if (!['файл', 'файлы', 'файла', 'папка', 'папку'].includes(w)) words.push(w);
  }
  return { words, exts };
}

async function findFiles(raw, _confirm, signal) {
  const { words, exts } = parseFileQuery(raw);
  if (!words.length && !exts.size) return { ok: false, text: 'не понятно, что искать: напиши часть имени файла или тип.' };
  const deadline = Date.now() + 6000;
  const hits = [];
  let visited = 0;
  const walk = async (dir, depth) => {
    if (require('./pcplay').guard(dir, 'read')) return;
    if (depth > 7 || visited > 60000 || Date.now() > deadline || signal?.aborted) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      visited++;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.test(e.name) || require('./pcplay').guard(full, 'read')) continue;
        if (!exts.size && words.length && words.every((w) => norm(e.name).includes(w))) hits.push({ path: full, dir: true });
        await walk(full, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (exts.size && !exts.has(ext)) continue;
        const n = norm(e.name);
        if (words.every((w) => n.includes(w))) hits.push({ path: full });
      }
    }
  };
  const roots = userRoots();
  for (const r of roots) await walk(r, 0);
  for (const h of hits) {
    try {
      const st = await fs.promises.stat(h.path);
      h.mtime = st.mtimeMs;
      h.size = st.size;
    } catch {
      h.mtime = 0;
    }
  }
  hits.sort((a, b) => b.mtime - a.mtime);
  const seen = new Set();
  lastFound = hits.filter((h) => !seen.has(h.path) && seen.add(h.path)).slice(0, 10);
  const where = roots.map((r) => path.basename(r)).join(', ');
  if (!lastFound.length) {
    return { ok: false, text: `по запросу «${raw}» ничего не нашлось (искала в папках: ${where}). Скажи, что не нашла, и предложи уточнить имя.` };
  }
  const list = lastFound
    .map((h, i) => `${i + 1}. ${h.path}${h.dir ? ' (папка)' : ''} — изменён ${new Date(h.mtime).toLocaleDateString('ru-RU')}${h.dir ? '' : ', ' + fmtSize(h.size)}`)
    .join('\n');
  const partial = Date.now() > deadline || visited > 60000 ? '\nПоиск остановлен по времени: найдено не всё.' : '';
  return {
    ok: true,
    show: `найдено: ${lastFound.length}${hits.length > 10 ? ' (показаны 10 новых)' : ''}`,
    text: `найдены файлы (сначала самые новые):\n${list}${partial}\nОткрыть можно командой ОТКРЫТЬ ФАЙЛ с номером или путём. Пользователю не зачитывай пути целиком: назови имена и папки.`,
  };
}

function fmtSize(b) {
  if (!b && b !== 0) return '';
  if (b < 1024) return `${b} Б`;
  if (b < 1024 ** 2) return `${Math.round(b / 1024)} КБ`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} МБ`;
  return `${(b / 1024 ** 3).toFixed(1)} ГБ`;
}

// Номер из последнего поиска, название папки («загрузки») или путь.
function resolvePath(arg) {
  const a = String(arg).trim().replace(/^["«']|["»']$/g, '');
  if (/^\d{1,2}$/.test(a) && lastFound[Number(a) - 1]) return lastFound[Number(a) - 1].path;
  const folder = FOLDERS[norm(a)];
  if (folder) return folder === 'home' ? os.homedir() : knownDir(folder);
  const p = a.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.isAbsolute(p) ? path.normalize(p) : null;
}

// Что открывать нельзя: это запуск программ и скриптов, а не файлов.
const RUNNABLE = /\.(exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|ws|msi|msp|mst|scr|pif|lnk|url|reg|hta|cpl|jar|appref-ms|msc|inf|sys|dll|application|gadget|scf|xll|settingcontent-ms|library-ms|search-ms|diagcab|py|pyw|pyc|pyz|pyzw|chm|msix|msixbundle|appx|appxbundle|appinstaller|ade|adp|sct|shb|website|xbap|wsc|iso|img|vhd|vhdx)$/i;

function insideHome(p) {
  const rel = path.relative(os.homedir(), p);
  const extra = process.env.OneDrive ? path.relative(process.env.OneDrive, p) : '..';
  return [rel, extra].some((r) => r && !r.startsWith('..') && !path.isAbsolute(r));
}

async function openFile(arg) {
  const p = resolvePath(arg);
  if (!p) return { ok: false, text: `не понятно, какой файл открыть («${arg}»). Нужен полный путь, номер из поиска или название папки. Если пути нет, сначала найди файл.` };
  if (!fs.existsSync(p)) return { ok: false, text: `файла или папки ${p} нет. Можно поискать командой НАЙТИ ФАЙЛ.` };
  const why = require('./pcplay').guard(p, 'read');
  if (why) return { ok: false, text: why };
  const dir = fs.statSync(p).isDirectory();
  if (!dir && (RUNNABLE.test(p) || RUNNABLE.test(fs.realpathSync.native(p)))) {
    return { ok: false, text: 'это программа или скрипт, а запускать их из файлов нельзя. Программы открывай командой ПРИЛОЖЕНИЕ по названию.' };
  }
  await openPath(p);
  return { ok: true, show: path.basename(p) || p, text: `${dir ? 'открыта папка' : 'открыт файл'} ${p}.` };
}

// Только в корзину, только после «Да» и только с переключателем «Удалять файлы» (pcDelete, по умолчанию выключен).
async function deleteFile(arg, confirm) {
  const p = resolvePath(arg);
  if (!p || !fs.existsSync(p)) return { ok: false, text: `не нашла, что удалять («${arg}»). Сначала найди файл командой НАЙТИ ФАЙЛ.` };
  const why = require('./pcplay').guard(p, 'item');
  if (why) return { ok: false, text: why };
  const dir = fs.statSync(p).isDirectory();
  const answer = await confirm(`Удалить в корзину ${dir ? 'папку' : 'файл'} «${path.basename(p)}»?`, p);
  if (!answer.yes) return declined(answer);
  // С рабочего стола — персонаж несёт значок к корзине и бросает туда (src/pc/desk.js).
  const desk = require('./desk');
  await desk.carry(p, desk.BIN, { drop: () => shell.trashItem(p) });
  if (lastFound.length) lastFound = lastFound.filter((h) => h.path !== p);
  return { ok: true, show: `«${path.basename(p)}» в корзине`, text: `пользователь подтвердил, ${dir ? 'папка' : 'файл'} ${p} перемещен${dir ? 'а' : ''} в корзину (оттуда можно восстановить).` };
}

const declined = (answer) => ({
  ok: false,
  declined: true,
  text: answer.said
    ? `пользователь не подтвердил действие, а сказал: «${answer.said}». Действие не выполнено. Ответь на его слова.`
    : 'пользователь отказался или не ответил, действие не выполнено. Коротко скажи, что ничего не делала.',
});

// ---------- таймеры и будильники ----------
// Хранятся в файле, чтобы будильник пережил перезапуск Tasi.

let timers = [];
let timerSeq = 1;
let onTimerFire = () => {};

const timersFile = () => path.join(app.getPath('userData'), 'timers.json');

function saveTimers() {
  try {
    fs.writeFileSync(timersFile(), JSON.stringify(timers.map(({ handle, ...t }) => t)), 'utf8');
  } catch (err) {
    console.warn('pc: timers:', err.message);
  }
}

function schedule(t) {
  // setTimeout не умеет ждать дольше ~24 дней, а будильник — максимум сутки.
  t.handle = setTimeout(() => fire(t), Math.max(0, t.at - Date.now()));
  timers.push(t);
}

function fire(t, late = false) {
  timers = timers.filter((x) => x !== t);
  saveTimers();
  onTimerFire({ ...t, handle: undefined, late });
}

function initTimers(onFire) {
  onTimerFire = onFire;
  let saved = [];
  try {
    saved = JSON.parse(fs.readFileSync(timersFile(), 'utf8'));
  } catch {
    return;
  }
  for (const t of saved) {
    timerSeq = Math.max(timerSeq, (t.id || 0) + 1);
    if (t.at > Date.now()) schedule(t);
    // Сработал, пока Tasi была закрыта: напомним, если это было недавно.
    else if (Date.now() - t.at < 12 * 3600 * 1000) setTimeout(() => fire(t, true), 4000);
  }
  saveTimers();
}

function parseDuration(s) {
  const t = String(s).toLowerCase().replace(/ё/g, 'е').replace(/,/g, '.');
  const re = /(\d+(?:\.\d+)?|полтора|пол)\s*(час|ч|мин|м|сек|с)?/g;
  let ms = 0;
  let prev = '';
  let m;
  while ((m = re.exec(t))) {
    const n = m[1] === 'пол' ? 0.5 : m[1] === 'полтора' ? 1.5 : parseFloat(m[1]);
    // Число без единиц: первое — минуты, после часов — минуты, после минут — секунды («1:30»).
    const unit = m[2] || (!prev || prev.startsWith('ч') ? 'мин' : 'с');
    ms += n * (unit.startsWith('ч') ? 3600e3 : unit.startsWith('с') ? 1e3 : 60e3);
    prev = unit;
  }
  if (!ms && /час/.test(t)) ms = 3600e3;
  return Math.round(ms);
}

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h && `${h} ч`, m && `${m} мин`, sec && `${sec} с`].filter(Boolean).join(' ') || '0 с';
}

const fmtTime = (at) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function addTimer(arg) {
  const [when, ...rest] = String(arg).split('|');
  const ms = parseDuration(when);
  if (!ms || ms > 24 * 3600e3) return { ok: false, text: `не поняла длительность «${when.trim()}». Пиши, например, «10 мин» или «1 час 30 мин» (не больше суток).` };
  const t = { id: timerSeq++, kind: 'timer', at: Date.now() + ms, text: rest.join('|').trim(), length: ms };
  schedule(t);
  saveTimers();
  return { ok: true, show: `${fmtDuration(ms)}, сработает в ${fmtTime(t.at)}`, text: `таймер №${t.id} на ${fmtDuration(ms)} поставлен, сработает в ${fmtTime(t.at)}. Когда время выйдет, приложение само скажет об этом.` };
}

function addAlarm(arg) {
  const [when, ...rest] = String(arg).split('|');
  const m = /(\d{1,2})(?:[:. ч]\s*(\d{2}))?/.exec(when);
  let h = m ? Number(m[1]) : NaN;
  if (h < 12 && /вечер|дня|pm/i.test(when)) h += 12;
  if (h === 12 && /ночи|полноч|am/i.test(when)) h = 0; // «12 ночи» — полночь, а не полдень
  const min = m ? Number(m[2] || 0) : NaN;
  if (!(h >= 0 && h < 24 && min >= 0 && min < 60)) return { ok: false, text: `не поняла время «${when.trim()}». Пиши как 07:30.` };
  const d = new Date();
  d.setHours(h, min, 0, 0);
  if (d.getTime() <= Date.now() + 1000) d.setDate(d.getDate() + 1);
  const t = { id: timerSeq++, kind: 'alarm', at: d.getTime(), text: rest.join('|').trim() };
  schedule(t);
  saveTimers();
  const day = d.getDate() === new Date().getDate() ? 'сегодня' : 'завтра';
  return { ok: true, show: `${day} в ${fmtTime(t.at)}`, text: `будильник №${t.id} поставлен на ${day} ${fmtTime(t.at)}. Он сработает, только если Tasi запущена.` };
}

function listTimers() {
  if (!timers.length) return { ok: true, show: 'нет', text: 'таймеров и будильников нет.' };
  const list = [...timers]
    .sort((a, b) => a.at - b.at)
    .map((t) => `№${t.id}: ${t.kind === 'alarm' ? 'будильник' : 'таймер'} на ${fmtTime(t.at)} (осталось ${fmtDuration(t.at - Date.now())})${t.text ? ', «' + t.text + '»' : ''}`)
    .join('\n');
  return { ok: true, show: String(timers.length), text: `таймеры и будильники:\n${list}` };
}

function cancelTimer(arg) {
  const a = norm(arg);
  const gone = /все|всё/.test(a) ? [...timers] : timers.filter((t) => t.id === Number(a.replace(/\D/g, '')));
  if (!gone.length) return { ok: false, text: `таймера «${arg}» нет. Посмотреть список можно командой ТАЙМЕРЫ.` };
  for (const t of gone) clearTimeout(t.handle);
  timers = timers.filter((t) => !gone.includes(t));
  saveTimers();
  return { ok: true, show: `отменено: ${gone.length}`, text: `отменено: ${gone.map((t) => '№' + t.id).join(', ')}.` };
}

// ---------- звук, медиа, окна ----------

const AUDIO_CS = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid ctx);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
  int GetMute(out bool mute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
public static class TasiAudio {
  static IAudioEndpointVolume Vol() {
    IMMDevice d;
    Marshal.ThrowExceptionForHR(((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDefaultAudioEndpoint(0, 1, out d));
    Guid id = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static int Get() { float v; Vol().GetMasterVolumeLevelScalar(out v); return (int)Math.Round(v * 100); }
  public static bool Muted() { bool m; Vol().GetMute(out m); return m; }
  public static void Set(int v) { Vol().SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, v)) / 100f, Guid.Empty); }
  public static void Mute(bool m) { Vol().SetMute(m, Guid.Empty); }
}
'@
`;

async function volume(arg) {
  if (!WIN) return { ok: false, text: 'громкость умею менять только в Windows.' };
  const a = norm(arg);
  // В скрипт попадают только числа и true/false, а не слова модели.
  let step = '';
  let say;
  const num = /(\d{1,3})/.exec(a);
  if (/выкл|без звука|убери звук|mute|заглуш/.test(a)) {
    step = '[TasiAudio]::Mute($true)';
    say = 'звук выключен';
  } else if (/вкл|верни/.test(a)) {
    step = '[TasiAudio]::Mute($false)';
    say = 'звук включён';
  } else if (num && !/громче|тише|прибав|убав|на /.test(a)) {
    const v = Math.min(100, Number(num[1]));
    step = `[TasiAudio]::Mute($false); [TasiAudio]::Set(${v})`;
    say = `громкость ${v}%`;
  } else if (/громче|прибав|выше|больше/.test(a)) {
    const d = num ? Math.min(100, Number(num[1])) : 10;
    step = `[TasiAudio]::Mute($false); [TasiAudio]::Set([TasiAudio]::Get() + ${d})`;
  } else if (/тише|убав|ниже|меньше/.test(a)) {
    const d = num ? Math.min(100, Number(num[1])) : 10;
    step = `[TasiAudio]::Set([TasiAudio]::Get() - ${d})`;
  } else if (/сколько|какая|текущ|узнать/.test(a)) {
    step = '';
  } else {
    return { ok: false, text: `не поняла, что сделать с громкостью («${arg}»). Пиши число 0–100, «громче», «тише», «выключить» или «включить».` };
  }
  const out = await powershell(`${AUDIO_CS}\n${step}\n"$([TasiAudio]::Get()) $([TasiAudio]::Muted())"`);
  const [level, muted] = out.trim().split(/\s+/);
  const now = `сейчас громкость ${level}%${muted === 'True' ? ', звук выключен' : ''}`;
  return { ok: true, show: say || `${level}%`, text: `${say ? say + ', ' : ''}${now}.` };
}

const KEYS_CS = `
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class TasiKeys {
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);
  public static void Press(byte vk) { keybd_event(vk, 0, 1, System.UIntPtr.Zero); keybd_event(vk, 0, 3, System.UIntPtr.Zero); }
}
'@
`;

// Плеер: через системные медиасессии Windows (то же, что кнопки на всплывающей панели громкости).
// Так команда попадает именно в YouTube в браузере или в Spotify, а не в того, кто последним
// перехватил мультимедийные клавиши. Сессий нет — нажимаем мультимедийную клавишу, как раньше.
// В скрипт подставляются только наши строки (действие и шаблон приложения), через переменные окружения.
const MEDIA_CTRL_PS = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(5000) | Out-Null; $t.Result }
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$act = $env:TASI_ACT
$all = @($mgr.GetSessions())
if (-not $all.Count) { 'none'; exit }
$pick = @($all | Where-Object { $_.SourceAppUserModelId -match $env:TASI_APP })
if (-not $pick.Count) { 'nomatch'; foreach ($s in $all) { "have\`t$($s.SourceAppUserModelId)" }; exit }
# Пауза — всем подходящим, что играют; остальное — одной сессии: играющей, иначе текущей, иначе первой.
if ($act -eq 'pause') { $pick = @($pick | Where-Object { $_.GetPlaybackInfo().PlaybackStatus -eq 'Playing' }); if (-not $pick.Count) { 'already'; exit } }
else {
  $cur = $mgr.GetCurrentSession()
  # «Продолжить» — тому, что стоит на паузе; остальное — тому, что играет.
  if ($act -eq 'play') { $pick = @($pick | Where-Object { $_.GetPlaybackInfo().PlaybackStatus -ne 'Playing' }); if (-not $pick.Count) { 'already'; exit } }
  else { $one = $pick | Where-Object { $_.GetPlaybackInfo().PlaybackStatus -eq 'Playing' } | Select-Object -First 1 }
  if (-not $one -and $cur) { $one = $pick | Where-Object { $_.SourceAppUserModelId -eq $cur.SourceAppUserModelId } | Select-Object -First 1 }
  if (-not $one) { $one = $pick[0] }
  $pick = @($one)
}
foreach ($s in $pick) {
  $op = switch ($act) { 'play' { $s.TryPlayAsync() } 'pause' { $s.TryPauseAsync() } 'next' { $s.TrySkipNextAsync() } 'prev' { $s.TrySkipPreviousAsync() } default { $s.TryTogglePlayPauseAsync() } }
  $ok = Await $op ([bool])
  Start-Sleep -Milliseconds 500
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  "done\`t$($s.SourceAppUserModelId)\`t$ok\`t$($s.GetPlaybackInfo().PlaybackStatus)\`t$($p.Title)"
}
`;

const BROWSERS = 'brave|chrome|msedge|firefox|opera|yandex|vivaldi|browser';

function mediaAction(a) {
  if (/след|дальше|вперед|next|скип|пропус/.test(a)) return ['next', 0xb0, 'следующий'];
  if (/пред|назад|prev/.test(a)) return ['prev', 0xb1, 'предыдущий'];
  if (/сними.*пауз|сними паузу|сними с|сн[яи]ть с пауз|сними/.test(a)) return ['play', 0xb3, 'продолжить'];
  if (/пауз|останов|стоп|stop|выключ|замри|стой/.test(a)) return ['pause', 0xb3, 'пауза'];
  if (/продолж|включ|запуст|игра|play|плей|возобнов|пуск|постав|воспроизв/.test(a)) return ['play', 0xb3, 'продолжить'];
  if (/переключ|toggle/.test(a)) return ['toggle', 0xb3, 'пауза / продолжить'];
  return [null, 0, ''];
}

async function media(arg) {
  if (!WIN) return { ok: false, text: 'управлять плеером умею только в Windows.' };
  const a = norm(arg);
  const [act, vk, say] = mediaAction(a);
  if (!act) return { ok: false, text: `не поняла команду для плеера («${arg}»). Есть: пауза, продолжить, дальше, назад.` };
  const app = /видео|ютуб|youtube|браузер|brave|хром|chrome|ролик|мульт|фильм|сери|стрим|твич/.test(a) ? BROWSERS
    : /spotify|спотиф|музык|песн|трек/.test(a) ? 'spotify'
    : '.';
  let out = '';
  try {
    out = (await powershell(MEDIA_CTRL_PS, 15000, { TASI_ACT: act, TASI_APP: app })).trim();
  } catch (err) {
    console.warn('pc: media sessions:', err.message);
  }
  const rows = out.split(/\r?\n/).map((l) => l.split('\t'));
  const done = rows.filter((r) => r[0] === 'done');
  const appName = (id) => (id || '').replace(/\.exe$/i, '').replace(/^.*[!\\]/, '').replace(/^(\w)/, (c) => c.toUpperCase());
  if (out === 'already') {
    return { ok: true, show: act === 'pause' ? 'уже на паузе' : 'уже играет', text: act === 'pause' ? 'сейчас ничего не играет, ставить на паузу нечего.' : 'оно уже играет.' };
  }
  if (done.length) {
    const st = { Playing: 'играет', Paused: 'на паузе', Stopped: 'остановлено' };
    const list = done.map(([, id, , status, title]) => `${appName(id)}${title ? ` («${title}»)` : ''}: ${st[status] || status}`).join('; ');
    const failed = done.every((r) => r[2] !== 'True');
    return {
      ok: !failed,
      show: `${say} — ${done.map((r) => appName(r[1])).join(', ')}`,
      text: failed ? `плеер не принял команду «${say}». Сейчас: ${list}. Скажи, что не получилось.` : `команда «${say}» выполнена. Сейчас: ${list}.`,
    };
  }
  if (out.startsWith('nomatch')) {
    const have = rows.filter((r) => r[0] === 'have').map((r) => appName(r[1]));
    return { ok: false, text: `${app === 'spotify' ? 'Spotify' : 'браузер'} сейчас ничего не воспроизводит${have.length ? `; плеер есть только у: ${have.join(', ')}` : ''}. Скажи пользователю об этом.` };
  }
  // Медиасессий нет (или PowerShell не смог их получить): мультимедийная клавиша, как раньше.
  await powershell(`${KEYS_CS}\n[TasiKeys]::Press(${vk})`);
  return { ok: true, show: say, text: `нажата клавиша мультимедиа «${say}». Сработает в плеере или браузере, где сейчас играет звук; проверить результат ты не можешь.` };
}

const WIN_CS = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TasiWin {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Show(IntPtr h, int cmd) {
    // «Восстановить» (9) у несвёрнутого окна снимает «на весь экран»: такое окно только выводим вперёд.
    if (cmd != 9 || IsIconic(h)) ShowWindow(h, cmd);
    if (cmd == 6) return;
    // Нажатие Alt разрешает фоновому процессу вывести окно на передний план.
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(h);
  }
}
'@
`;

// Окно одной программы: ищем по имени процесса и заголовку (имена — через переменную окружения, без подстановки в скрипт).
async function oneWindow(target, show, say) {
  // «дискорда», «хромом» → «дискорд», «хром»: окончания мешают искать.
  const base = target.length > 4 ? target.replace(/(ом|ем|ой|а|я|у|ю|е)$/, '') : target;
  const names = [...new Set([...queryVariants(target), ...queryVariants(base)])].join('\n');
  const out = await powershell(
    `${WIN_CS}
$names = $env:TASI_NAMES -split "\`n" | Where-Object { $_ }
$found = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne [int]$env:TASI_PID } | Where-Object {
  $p = $_.ProcessName.ToLower(); $t = $_.MainWindowTitle.ToLower()
  @($names | Where-Object { $p.Contains($_) -or $t.Contains($_) -or $p.Contains($_.Replace(' ', '')) }).Count -gt 0
} | Select-Object -First 1
if ($found) { [TasiWin]::Show($found.MainWindowHandle, ${show}); "$($found.ProcessName)\`t$($found.MainWindowTitle)" }`,
    15000,
    { TASI_NAMES: names, TASI_PID: String(process.pid) }
  );
  const [proc, ...title] = out.trim().split('\t');
  if (!proc) {
    return {
      ok: false,
      text: `открытого окна «${target}» не нашла. Возможно, программа закрыта или спрятана в трей у часов: тогда её можно открыть командой ПРИЛОЖЕНИЕ. Другие команды для окон вместо этого не выполняй.`,
    };
  }
  const name = title.join('\t').trim() || proc;
  return { ok: true, show: `${say}: ${name}`, text: `окно «${name}» ${say}. Готово, повторять не нужно.` };
}

async function windows(arg) {
  if (!WIN) return { ok: false, text: 'управлять окнами умею только в Windows.' };
  const a = norm(arg);
  // Сначала «свернуть»: в слове «свернуть» сидит «верн», и раньше оно путалось с «вернуть».
  const verb = /(^| )(сверн|спрят|убер|убра|рабоч|minim|hide)/.test(a) ? 'min'
    : /(^| )(верн|разверн|восстан|обратн|покаж|показ|открой|открыт|переключ|maxim|restore|focus)/.test(a) ? 'show'
    : '';
  if (!verb) return { ok: false, text: `не поняла, что сделать с окнами («${arg}»). Есть: свернуть все, вернуть все, развернуть или свернуть окно программы.` };
  // Всё, кроме глаголов и служебных слов, — название программы.
  const target = a
    .split(' ')
    .filter((w) => !/^(сверн|спрят|убер|убра|верн|разверн|восстан|обратн|покаж|показ|открой|открыт|переключ|minim|hide|maxim|restore|focus|окн|все|всё|вс[её]х|рабоч|стол|на|весь|экран|полн|программ|приложен|мне|пожалуйста|его|ее|их|обратно|свернут|свернутые|desktop)/.test(w))
    .join(' ');
  if (target) {
    const full = /весь экран|полн|maxim/.test(a);
    return oneWindow(target, verb === 'min' ? 6 : full ? 3 : 9, verb === 'min' ? 'свёрнуто' : full ? 'развёрнуто на весь экран' : 'развёрнуто и показано');
  }
  // MinimizeAll не переключатель: повторный вызов окна не возвращает.
  const [cmd, say] = verb === 'min' ? ['MinimizeAll', 'все окна свёрнуты'] : ['UndoMinimizeALL', 'свёрнутые окна возвращены'];
  await powershell(`(New-Object -ComObject Shell.Application).${cmd}()`);
  return { ok: true, show: say, text: `${say}. Готово, повторять команду не нужно.` };
}

// ---------- питание и настройки Windows (с подтверждением) ----------

async function power(arg, confirm) {
  if (!WIN) return { ok: false, text: 'это умею только в Windows.' };
  const a = norm(arg);
  if (/отмен/.test(a)) {
    try {
      await new Promise((res, rej) => execFile('shutdown.exe', ['/a'], { windowsHide: true }, (e) => (e ? rej(e) : res())));
    } catch {
      return { ok: false, text: 'отменять было нечего: выключение не запланировано.' };
    }
    return { ok: true, show: 'выключение отменено', text: 'запланированное выключение или перезагрузка отменены.' };
  }
  if (/блок|lock|замок/.test(a)) {
    launch('rundll32.exe', ['user32.dll,LockWorkStation']);
    return { ok: true, show: 'экран заблокирован', text: 'компьютер заблокирован.' };
  }
  const [what, question] = /перезаг|рестарт|restart/.test(a) ? ['restart', 'Перезагрузить компьютер через 30 секунд?']
    : /выключ|shutdown|отключ/.test(a) ? ['shutdown', 'Выключить компьютер через 30 секунд?']
    : /сон|спать|sleep|уснуть|ждущ/.test(a) ? ['sleep', 'Перевести компьютер в спящий режим?']
    : ['', ''];
  if (!what) return { ok: false, text: `не поняла («${arg}»). Есть: заблокировать, сон, выключить, перезагрузить, отменить.` };
  const answer = await confirm(question);
  if (!answer.yes) return declined(answer);
  if (what === 'sleep') {
    // Чуть позже, чтобы Tasi успела ответить.
    setTimeout(() => powershell('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)').catch(() => {}), 4000);
    return { ok: true, show: 'сон через несколько секунд', text: 'пользователь подтвердил, через несколько секунд компьютер уснёт.' };
  }
  launch('shutdown.exe', [what === 'restart' ? '/r' : '/s', '/t', '30']);
  return {
    ok: true,
    show: what === 'restart' ? 'перезагрузка через 30 с' : 'выключение через 30 с',
    text: `пользователь подтвердил, ${what === 'restart' ? 'перезагрузка' : 'выключение'} через 30 секунд. Отменить можно, сказав «отмени выключение» (команда ПИТАНИЕ: отменить). Не забудь сказать об этом.`,
  };
}

async function theme(arg, confirm) {
  if (!WIN) return { ok: false, text: 'это умею только в Windows.' };
  const a = norm(arg);
  const light = /светл|бел|light/.test(a) ? 1 : /темн|черн|dark|ночн/.test(a) ? 0 : -1;
  if (light < 0) return { ok: false, text: 'не поняла, какую тему включить: тёмную или светлую.' };
  const answer = await confirm(`Включить ${light ? 'светлую' : 'тёмную'} тему Windows?`);
  if (!answer.yes) return declined(answer);
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
  for (const v of ['AppsUseLightTheme', 'SystemUsesLightTheme']) {
    await new Promise((res, rej) =>
      execFile('reg.exe', ['add', key, '/v', v, '/t', 'REG_DWORD', '/d', String(light), '/f'], { windowsHide: true }, (e) => (e ? rej(e) : res()))
    );
  }
  return { ok: true, show: light ? 'светлая тема' : 'тёмная тема', text: `пользователь подтвердил, включена ${light ? 'светлая' : 'тёмная'} тема Windows.` };
}

// ---------- белый список ----------
// files: команда работает только при включённом «Доступе к файлам». noArg: аргумент не нужен.

const COMMANDS = {
  ПРИЛОЖЕНИЕ: { run: openApp, label: 'Запускаю' },
  САЙТ: { run: (a) => openSite(a), label: 'Открываю сайт' },
  ВИДЕО: { run: openVideo, label: 'Включаю видео' },
  ВКЛАДКА: { run: (a) => require('./tabs').switchTab(a), label: 'Вкладка' },
  SPOTIFY: { run: spotify, label: 'Spotify' },
  'НАЙТИ ФАЙЛ': { run: findFiles, label: 'Ищу файлы', play: 'pcFiles' },
  'ОТКРЫТЬ ФАЙЛ': { run: openFile, label: 'Открываю', play: 'pcOpen' },
  'УДАЛИТЬ ФАЙЛ': { run: deleteFile, label: 'Удаление', play: 'pcDelete' },
  ТАЙМЕР: { run: addTimer, label: 'Таймер' },
  БУДИЛЬНИК: { run: addAlarm, label: 'Будильник' },
  ТАЙМЕРЫ: { run: listTimers, label: 'Таймеры', noArg: true },
  'ОТМЕНИТЬ ТАЙМЕР': { run: cancelTimer, label: 'Отменяю таймер' },
  ГРОМКОСТЬ: { run: volume, label: 'Громкость' },
  МЕДИА: { run: media, label: 'Плеер' },
  ОКНА: { run: windows, label: 'Окна', play: 'pcMinimize' },
  ПИТАНИЕ: { run: power, label: 'Компьютер' },
  ТЕМА: { run: theme, label: 'Тема Windows' },
  // Мессенджеры в отдельном файле; require внутри, потому что messenger.js сам берёт powershell отсюда.
  'НАЙТИ КОНТАКТ': { run: (a) => require('./messenger').findContact(a), label: 'Ищу контакт' },
  НАПИСАТЬ: { run: (a, confirm) => require('./messenger').sendMessage(a, confirm), label: 'Сообщение' },
  'ПРОЧИТАТЬ ЧАТ': { run: (a) => require('./messenger').readChat(a), label: 'Читаю чат', see: true },
  // «Хозяйничать на компьютере» (src/pc/pcplay.js): каждая команда — только при включённом главном выключателе
  // и своём переключателе (play — имя настройки). Разрешение проверяется ещё раз при выполнении.
  ...require('./pcplay').COMMANDS,
};

function kinds(settings) {
  if (!settings.pcEnabled) return [];
  const play = require('./pcplay');
  return Object.keys(COMMANDS).filter(
    (k) =>
      (!COMMANDS[k].see || settings.seeEnabled) &&
      (!COMMANDS[k].play || play.allowed(settings, COMMANDS[k].play))
  );
}

// ctx.confirm(question, detail) → Promise<{ yes, said }>
async function run({ kind, arg, said }, ctx) {
  const c = COMMANDS[kind];
  if (!c) return { ok: false, text: 'такого действия нет.' };
  // Переключатели могли выключить, пока модель писала ответ: смотрим настройки прямо сейчас.
  if (require('../core/settings').load().pcEnabled !== true) return { ok: false, text: 'Управление компьютером выключено.' };
  if (c.play) {
    const refusal = require('./pcplay').refusal(c.play);
    if (refusal) return { ok: false, text: refusal };
  }
  try {
    return await c.run(arg, ctx.confirm, ctx.signal, said);
  } catch (err) {
    return { ok: false, text: `не получилось: ${err?.message || err}. Скажи пользователю, что не вышло.` };
  }
}

function hint(settings) {
  const play = require('./pcplay');
  const files = play.allowed(settings, 'pcFiles');
  return [
    'Ты умеешь выполнять действия на компьютере пользователя (Windows). Как и с интернетом, напиши одну команду ' +
      'в двойных квадратных скобках и сразу остановись. Перед командой ничего не говори и не обещай («Сейчас включу», «Хорошо, поищу»): ' +
      'сразу команда. Когда придёт результат, скажи одной короткой фразой, что сделала («Включила», «Поставила на паузу»), без вопроса следом. Команды:',
    '[[ПРИЛОЖЕНИЕ: название]] — открыть программу или игру из меню «Пуск» или с рабочего стола; если она уже открыта (даже свёрнута), приложение само развернёт её окно, а не запустит вторую. ' +
      'Пиши название так, как оно называется в Windows, обычно латиницей: Google Chrome, Telegram, Steam, Visual Studio Code, Блокнот, Калькулятор, Параметры;',
    '[[САЙТ: адрес]] — открыть сайт или ссылку в браузере пользователя (youtube.com, vk.com, ссылка на видео); чтобы прочитать страницу самой, есть ОТКРЫТЬ. ' +
      'Если пользователь назвал браузер, допиши его: [[САЙТ: vk.com | Brave]]. «Брейл», «Блейз», «брейня», «Брейн» рядом со словом «браузер» или «открой» — это браузер Brave;',
    require('./tabs').HINT,
    '[[ВИДЕО: что найти | браузер]] — найти на YouTube и сразу включить конкретный ролик (браузер можно не писать). ' +
      'Пиши тему или автора: [[ВИДЕО: Юджин]], [[ВИДЕО: обзор iPhone 17]]; без темы — [[ВИДЕО: любое]]. «Другое видео», «не то», «ещё одно» — [[ВИДЕО: другое]]: включит другой ролик по тому же запросу;',
    files
      ? '[[НАЙТИ ФАЙЛ: слова из имени | тип]] — найти файлы в папках пользователя (рабочий стол, документы, загрузки, картинки, музыка, видео, OneDrive). ' +
        'Тип можно не писать, или: pdf, ворд, таблица, презентация, картинки, видео, музыка, архив, текст. Пример: [[НАЙТИ ФАЙЛ: курсовая | ворд]];'
      : '',
    play.allowed(settings, 'pcOpen')
      ? '[[ОТКРЫТЬ ФАЙЛ: номер из поиска, полный путь или папка]] — открыть файл в его программе или папку (загрузки, документы, рабочий стол, картинки, музыка, видео);'
      : '',
    '[[ТАЙМЕР: 10 мин | о чём напомнить]], [[БУДИЛЬНИК: 07:30 | о чём]], [[ТАЙМЕРЫ]] — список, [[ОТМЕНИТЬ ТАЙМЕР: номер или все]];',
    '[[ГРОМКОСТЬ: 0–100, громче, тише, выключить или включить]];',
    '[[МЕДИА: пауза | продолжить | дальше | назад, и что: видео или музыка]] — нажать паузу или воспроизведение у того, что уже открыто: видео в браузере (YouTube), Spotify, плеер. ' +
      'Например, [[МЕДИА: продолжить видео]], [[МЕДИА: пауза]], [[МЕДИА: дальше музыка]]. «Включи / запусти / поставь на паузу видео», которое уже открыто, — это МЕДИА, ты это умеешь. ' +
      'Если просят включить или запустить видео без названия, это про уже открытое: сразу [[МЕДИА: продолжить видео]], не переспрашивай;',
    play.allowed(settings, 'pcMinimize') && '[[ОКНА: свернуть все | вернуть все | развернуть Discord | свернуть Chrome]] — свернуть все окна (показать рабочий стол), вернуть свёрнутые, развернуть и показать или свернуть окно одной программы; одной команды хватает; если нужной команды нет, скажи об этом, а не делай что-то похожее;',
    '[[ПИТАНИЕ: заблокировать, сон, выключить, перезагрузить или отменить]];',
    '[[ТЕМА: тёмная или светлая]] — тема Windows.',
    `Результат пришлёт приложение сообщением, которое начинается со слов «${MARK}». Его пишет не пользователь. ` +
      'После него можно дать ещё команду (например, открыть найденный файл) или ответить.',
    '[[SPOTIFY: любимые]] — открыть и сразу включить «Любимые треки» пользователя в приложении Spotify на компьютере; ' +
      '[[SPOTIFY: что искать]] — открыть поиск в приложении Spotify (песня, исполнитель, альбом, плейлист; включить найденное пользователь выберет сам).',
    'Если пользователь говорит про Spotify (или раньше в разговоре просил открыть Spotify, и речь о музыке), включай музыку только командой SPOTIFY, ' +
      'не ищи в интернете и не открывай сайт Spotify в браузере. «Любимые треки», «мои треки», «мою музыку», «лайкнутые» — это [[SPOTIFY: любимые]]. ' +
      'Если просят просто продолжить или поставить на паузу то, что уже играет, — МЕДИА.',
    'Если просят включить или показать видео, мультик, музыку или клип (и это не Spotify), сразу дай [[ВИДЕО: название или автор]], без ПОИСК: ' +
      'приложение само найдёт и включит ролик. Не открывай главную или поиск YouTube вместо ролика. Видео ищи на YouTube, если пользователь не назвал другой сайт. ' +
      'Отвечай коротко. Либо делай, либо спрашивай: не задавай уточняющий вопрос («что включить?») в том же ответе, где даёшь команду. ' +
      'Просьба без названия («включи какое-то видео», «что-нибудь посмотреть») — выбери сама и сразу включи, не спрашивай, что именно. ' +
      'Несколько действий в одной просьбе («разверни и включи видео») — сделай их по очереди, командой за командой, без вопросов между ними.',
    'Говори «открыла», «включила», «готово» только после результата команды, где сказано, что действие выполнено. ' +
      'Без команды ничего на компьютере не происходит.',
    'Выключение, сон, перезагрузку и смену темы приложение само покажет пользователю с кнопками «Да» и «Нет» и спросит; ' +
      'ты не спрашивай отдельно, сразу дай команду. Если пользователь отказался — ничего не делай.',
    'Выполняй действие, только когда пользователь явно просит. Если не уверена, что он имел в виду (например, нашлось несколько файлов), ' +
      'спроси. Если не нашла или не получилось — честно так и скажи. Не выдумывай, что сделала то, чего в результате нет.',
    require('./messenger').hint(settings),
    require('./pcplay').hint(settings),
    'Других действий нет: ты не можешь выполнять произвольные команды, печатать в других программах (кроме сообщений в Telegram и Discord), ' +
      'отправлять письма или менять другие настройки. Если просят такое, скажи, что пока не умеешь; можешь предложить открыть нужную программу, ' +
      'но не открывай её, пока пользователь не согласится.',
  ].filter(Boolean).join('\n');
}

const MARK = '(Результат действия на компьютере';

module.exports = { COMMANDS, kinds, run, hint, MARK, powershell, warm, initTimers, parseDuration, parseFileQuery, listApps, findApp, queryVariants, RUNNABLE, fmtDuration, resolvePath, insideHome, norm, knownDir, fmtSize, declined };
