// Переключение вкладок браузера по названию или назначению: «YouTube», «Клод», «вкладка с аниме», «почта».
// Вкладки читаем через UI Automation Windows: полоса вкладок Chromium-браузеров (Brave, Chrome, Edge, Opera,
// Яндекс) и Firefox видна как список элементов TabItem с заголовками страниц. Ни расширений, ни ключей
// отладки браузеру не нужно. Нужную вкладку выбираем тем же UI Automation и выводим окно браузера вперёд.
// Если подходящей вкладки нет, честно говорим об этом и даём модели список открытых вкладок.

const BROWSERS = ['brave', 'chrome', 'msedge', 'firefox', 'opera', 'browser', 'vivaldi'];

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Имя вкладки в UI Automation — не чистый заголовок. Brave/Chrome по-русски пишут, например,
// «Вкладка "Вкладка "Заголовок" закреплена" использует 271 МБ памяти»: обёртка «Вкладка "…"» (у закреплённой — дважды)
// и состояния через кавычку. Ещё бывают хвосты « - Brave», « - Использование памяти: …», звук.
const STATE = new RegExp(
  '"?\\s*(?:закреплен\\S*|воспроизводится (?:аудио|звук)\\S*|звук (?:выключен|отключ)\\S*|использует [^"]*памяти|' +
    'pinned|playing audio|audio (?:playing|muted)|muted|uses [^"]*memory|' +
    '[-–—]\\s*(?:использование памяти|memory usage)[^"]*|[-–—]\\s*(?:воспроизведение аудио|звук выключен)|' +
    '[-–—]\\s*(?:Brave|Google Chrome|Chrome|Microsoft Edge|Mozilla Firefox|Opera|Яндекс Браузер|Vivaldi))\\s*"?\\s*$',
  'i'
);
function cleanTitle(title) {
  let t = String(title || '').trim();
  while (/^(?:Вкладка|Tab)\s*"/i.test(t)) t = t.replace(/^(?:Вкладка|Tab)\s*"/i, '');
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(STATE, '').trim();
  }
  return t.replace(/"+$/, '').trim();
}

// Назначения: как люди называют вкладку → слова, по которым её видно в заголовке.
// Распознавание речи пишет «Claude» по-разному: «клод», «клауд», «cloud».
// \b в JS не работает с кириллицей, поэтому границы слова — через \p{L}.
const w = (src) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, 'u');
const PURPOSES = [
  { say: w('ютуб\\S*|ютьюб\\S*|ютюб\\S*|youtube|видос\\S*|видео'), title: /youtube/i },
  { say: w('клод\\S*|клауд\\S*|клоуд\\S*|claude|cloud'), title: /claude/i },
  { say: w('джимейл\\S*|гмейл\\S*|gmail|g mail|почт\\S*|mail'), title: /gmail|почта|inbox|входящие|mail/i },
  {
    say: w('аниме|анимэ|anime|анимешк\\S*|серия|серию|серии|тайтл\\S*'),
    title: /anime|аниме|аніме|серія|animego|jut ?su|anilibria|anilib|anixart|shikimori|crunchyroll|yummy|animevost|серия|эпизод|episode|сезон/i,
  },
  { say: w('чат gpt|чатгпт\\S*|chatgpt|гпт'), title: /chatgpt/i },
  { say: w('вк|вконтакте|vk'), title: /vk|вконтакте/i },
  { say: w('телеграм\\S*|telegram'), title: /telegram/i },
  { say: w('дискорд\\S*|discord'), title: /discord/i },
  { say: w('твитч\\S*|twitch'), title: /twitch/i },
  { say: w('гугл|google|поиск\\S*'), title: /google|поиск/i },
  { say: w('переводчик\\S*|translate'), title: /переводчик|translate/i },
  { say: w('гитхаб\\S*|github'), title: /github/i },
  { say: w('спотифай\\S*|spotify'), title: /spotify/i },
];

// Служебные слова просьбы: «переключись на вкладку с …», «открой ту, где …».
const FILLER = new Set(
  ('вкладк вкладка вкладку вкладке вкладки вкладкой таб tab переключи переключись переключиться перейди перейти ' +
    'открой покажи верни вернись на в с со где там тот ту та то эту это этой этот которая который которой ' +
    'мой мою моя мне браузер браузере брейв brave хром chrome сайт страниц страницу страница окно открыт открыта открытая открытую')
    .split(' ')
);

const stem = (w) => (w.length > 5 ? w.slice(0, w.length - 2) : w);

// «Следующая», «предыдущая», «первая», «последняя» — по порядку вкладок в окне, где сейчас активная.
const NEXT = w('следующ\\S*|дальше|вправо|правее|next');
const PREV = w('предыдущ\\S*|прошл\\S*|назад|влево|левее|previous|prev');
const FIRST = w('перв\\S*|first');
const LAST = w('последн\\S*|last');
// «Другая вкладка YouTube» — любая подходящая, кроме той, что открыта сейчас.
const OTHER = w('друг\\S*|ещ[её] одн\\S*|other|another');
const WORDS_OF_ORDER = /^(следующ|дальше|вправо|правее|next|предыдущ|прошл|назад|влево|левее|previous|prev|перв|first|последн|last|друг|ещ|одн|other|another)/;

function relative(q, tabs) {
  const cur = tabs.find((t) => t.active) || tabs[0];
  const row = tabs.filter((t) => t.hwnd === cur.hwnd);
  const i = row.indexOf(cur);
  if (NEXT.test(q) || OTHER.test(q)) return row[(i + 1) % row.length];
  if (PREV.test(q)) return row[(i - 1 + row.length) % row.length];
  if (FIRST.test(q)) return row[0];
  if (LAST.test(q)) return row[row.length - 1];
  return null;
}

// Лучшая вкладка для просьбы. tabs: [{ title, active, hwnd }] в порядке слева направо.
// Возвращает { tab, score, ties } или null.
function match(query, tabs) {
  const q = norm(query);
  if (!q || !tabs.length) return null;
  // Номер из прошлого списка: «2» или «вкладка 2».
  const num = q.match(/^(?:\D*\s)?(\d{1,2})$/);
  if (num) {
    const tab = tabs[Number(num[1]) - 1];
    return tab ? { tab, score: 10, ties: 1 } : null;
  }
  const purposes = PURPOSES.filter((p) => p.say.test(q));
  const words = q.split(' ').filter((x) => x.length > 1 && !FILLER.has(x) && !WORDS_OF_ORDER.test(x));
  if (!purposes.length && !words.length) {
    const tab = relative(q, tabs);
    return tab ? { tab, score: 10, ties: 1 } : null;
  }
  const other = OTHER.test(q);
  let best = null;
  let ties = 0;
  for (const tab of tabs) {
    if (other && tab.active) continue;
    const title = cleanTitle(tab.title);
    const t = norm(title);
    let score = 0;
    for (const p of purposes) if (p.title.test(title)) score += 3;
    for (const x of words) {
      if (t.includes(x)) score += 2;
      else if (x.length > 3 && t.includes(stem(x))) score += 1;
    }
    if (!score) continue;
    // При равенстве лучше уже активная вкладка: тогда достаточно вывести её окно вперёд.
    if (!best || score > best.score || (score === best.score && tab.active && !best.tab.active)) {
      ties = best && score === best.score ? ties + 1 : 1;
      best = { tab, score };
    } else if (score === best.score) ties++;
  }
  return best && { ...best, ties };
}

// ---------- Windows ----------

const TYPES = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TasiTabSwitch {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@
$UIA = [Windows.Automation.AutomationElement]
$CT = [Windows.Automation.ControlType]
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
# Вкладки браузера — только в его собственной полосе вкладок. Внутрь страниц (Document) не заходим:
# там тоже бывают «вкладки» (чипы YouTube «Все видео», «Автор: …»), и раньше их принимали за вкладки браузера.
function TabItems($el, $depth = 0) {
  $c = $walker.GetFirstChild($el)
  while ($c) {
    $ct = $c.Current.ControlType
    if ($ct -eq $CT::TabItem) { $c }
    elseif ($ct -ne $CT::Document -and $depth -lt 25) { TabItems $c ($depth + 1) }
    $c = $walker.GetNextSibling($c)
  }
}
$browsers = @(${BROWSERS.map((b) => `'${b}'`).join(',')})
function BrowserWindows {
  $pids = @{}
  foreach ($p in Get-Process -ErrorAction SilentlyContinue) { if ($browsers -contains $p.ProcessName.ToLower()) { $pids[$p.Id] = $p.ProcessName.ToLower() } }
  foreach ($w in $UIA::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    try { $c = $w.Current } catch { continue }
    if ($pids.ContainsKey($c.ProcessId) -and $c.NativeWindowHandle) { [pscustomobject]@{ el = $w; hwnd = $c.NativeWindowHandle; browser = $pids[$c.ProcessId] } }
  }
}
`;

const LIST_PS = `${TYPES}
$out = @()
foreach ($w in BrowserWindows) {
  $i = 0
  foreach ($t in (TabItems $w.el)) {
    $sel = $false
    try { $sel = $t.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch {}
    $out += [pscustomobject]@{ hwnd = [int64]$w.hwnd; browser = $w.browser; i = $i; title = $t.Current.Name; active = $sel }
    $i++
  }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

// Выбирает вкладку i в окне hwnd (заголовок должен совпасть: вкладки могли сдвинуться) и выводит окно вперёд.
const SELECT_PS = `${TYPES}
$w = BrowserWindows | Where-Object { $_.hwnd -eq [int64]$env:TASI_HWND } | Select-Object -First 1
if (-not $w) { 'gone'; exit }
$tabs = (TabItems $w.el)
$tab = $null
foreach ($t in $tabs) { if ($t.Current.Name -eq $env:TASI_TITLE) { $tab = $t; break } }
if (-not $tab) { 'gone'; exit }
$h = [IntPtr][int64]$env:TASI_HWND
if ([TasiTabSwitch]::IsIconic($h)) { [TasiTabSwitch]::ShowWindow($h, 9) | Out-Null }
# Нажатие Alt разрешает фоновому процессу вывести чужое окно вперёд.
[TasiTabSwitch]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [TasiTabSwitch]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[TasiTabSwitch]::SetForegroundWindow($h) | Out-Null
$done = $false
try { $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); $done = $true } catch {}
if (-not $done) { try { $tab.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); $done = $true } catch {} }
if (-not $done) { 'cant'; exit }
Start-Sleep -Milliseconds 150
$sel = $false
try { $sel = $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { $sel = $true }
if ($sel) { 'ok' } else { 'cant' }
`;

const ps = (...a) => require('./pc').powershell(...a);

async function list() {
  if (process.platform !== 'win32') return [];
  const out = (await ps(LIST_PS, 15000)).trim();
  return out ? JSON.parse(out) : [];
}

let lastList = []; // последний показанный модели список: «вкладка 3» — номер из него

const short = (title) => {
  const t = cleanTitle(title);
  return t.length > 70 ? t.slice(0, 67) + '…' : t;
};

// [[ВКЛАДКА: что]]
async function switchTab(arg, _confirm, _signal, said) {
  let query = String(arg || '').trim();
  // «На другую вкладку YouTube»: модель часто пишет просто [[ВКЛАДКА: YouTube]] — «другую» берём из слов пользователя.
  if (OTHER.test(norm(said)) && !OTHER.test(norm(query)) && !/\d/.test(query)) query += ' другая';
  if (!query) return { ok: false, text: 'не сказано, какую вкладку открыть. Спроси пользователя.' };
  // «Следующую» модель иногда дописывает сама, сразу после нужного переключения, и уводит с правильной вкладки.
  // По порядку переключаем, только если об этом говорил сам пользователь.
  const ordinal = (t) => NEXT.test(t) || PREV.test(t) || FIRST.test(t) || LAST.test(t);
  if (said && ordinal(norm(query)) && !ordinal(norm(said)) && !OTHER.test(norm(said))) {
    return { ok: false, text: 'пользователь не просил следующую или предыдущую вкладку; ничего не переключала. Если нужная вкладка уже открыта — просто коротко ответь.' };
  }
  let tabs = await list();
  if (!tabs.length) return { ok: false, text: 'открытых окон браузера не нашла (или у браузера нет видимых вкладок). Скажи об этом честно.' };
  // Номер — из списка, который модель видела в прошлый раз.
  const byNumber = /^\D*\d{1,2}$/.test(norm(query)) && lastList.length ? lastList : tabs;
  const found = match(query, byNumber);
  const named = tabs.map((t, i) => `${i + 1}) «${short(t.title)}»`).join(', ');
  if (!found) {
    lastList = tabs;
    return {
      ok: false,
      text:
        `вкладку «${query}» не нашла: ни один заголовок открытых вкладок на это не похож. Открыты: ${named}. ` +
        'Если одна из них явно то, что просили (по смыслу), дай [[ВКЛАДКА: её номер]]; если нет — честно скажи, что такой вкладки нет, ничего не открывай.',
    };
  }
  const tab = found.tab;
  const r = (await ps(SELECT_PS, 15000, { TASI_HWND: String(tab.hwnd), TASI_TITLE: tab.title })).trim();
  if (!r.endsWith('ok')) {
    return { ok: false, text: `вкладку «${short(tab.title)}» нашла, но переключиться не получилось (${r === 'gone' ? 'она закрылась или сдвинулась' : 'браузер не дал'}). Скажи об этом.` };
  }
  lastList = tabs;
  const more = found.ties > 1 ? ` Подходящих вкладок было ${found.ties}, выбрана первая.` : '';
  return {
    ok: true,
    show: short(tab.title),
    text: `переключила браузер на вкладку «${short(tab.title)}».${more} Готово: коротко скажи пользователю, на какую вкладку переключила.`,
  };
}

const HINT =
  '[[ВКЛАДКА: что]] — переключиться на уже открытую вкладку браузера (Brave, Chrome, Edge, Firefox) по названию или назначению: ' +
  '[[ВКЛАДКА: YouTube]], [[ВКЛАДКА: Claude]], [[ВКЛАДКА: аниме]], [[ВКЛАДКА: Gmail]], [[ВКЛАДКА: курсовая]]. «Клод», «Клауд», «Cloud» — это Claude. ' +
  'По порядку: [[ВКЛАДКА: следующая]], [[ВКЛАДКА: предыдущая]], [[ВКЛАДКА: первая]], [[ВКЛАДКА: последняя]]; ' +
  'другая вкладка того же сайта — [[ВКЛАДКА: другая YouTube]]. ' +
  '«Вернись / перейди / открой обратно YouTube (Gmail, аниме…)», когда речь об уже открытой вкладке, — это ВКЛАДКА, а не ВИДЕО и не САЙТ: ' +
  'не включай новое видео и не открывай сайт заново. ' +
  'Какие вкладки открыты, ты не знаешь, пока не дашь команду: всегда сначала дай [[ВКЛАДКА: …]], не отвечай «такой нет» наугад ' +
  'и не говори «переключила» без команды. Если такой вкладки нет, приложение скажет, какие открыты, — тогда честно скажи, что такой нет.';

module.exports = { switchTab, list, match, cleanTitle, HINT };
