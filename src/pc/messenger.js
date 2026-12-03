// Сообщения в Telegram и Discord через их программы на компьютере (без ботов и ключей).
// Два шага: [[НАЙТИ КОНТАКТ: телеграм | Макс]] показывает, кто нашёлся, и Таси спрашивает, тот ли это человек;
// [[НАПИСАТЬ: телеграм | номер | текст]] показывает карточку «Отправить …?» и отправляет только после «Да».
// Telegram Desktop читается через Windows UI Automation: поле поиска, список чатов, открытый чат, поле ввода.
// Discord изнутри не читается, поэтому там быстрый переход Ctrl+K и проверка шапки чата распознаванием текста (OCR Windows).
// [[ПРОЧИТАТЬ ЧАТ: …]] читает последние сообщения открытого чата тем же OCR со снимка окна (нужно «Видеть экран»).
// Текст и имена от модели передаются в PowerShell только через переменные окружения, не в текст скрипта.
const pc = require('./pc');

const WIN = process.platform === 'win32';

const COMMON = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TasiMsg {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  // Заголовок именно этого окна. MainWindowTitle у процесса не годится: «главным» Windows может
  // посчитать другое окно программы (уведомление, всплывашку) с пустым заголовком.
  public static string Title(IntPtr h) { var b = new System.Text.StringBuilder(512); GetWindowText(h, b, 512); return b.ToString(); }
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Down(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); }
  public static void Up(byte vk) { keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Press(byte vk) { Down(vk); Up(vk); }
  public static void Ctrl(byte vk) { Down(0x11); Press(vk); Up(0x11); }
  public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  public static string Class(IntPtr h) { var b = new System.Text.StringBuilder(256); GetClassName(h, b, 256); return b.ToString(); }
  // Главное окно программы: самое большое видимое окно верхнего уровня с заголовком.
  // Process.MainWindowHandle не годится: Windows может назвать «главным» всплывашку или служебное окно.
  public static IntPtr MainOf(uint[] pids) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) < 0 || !IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || Title(h).Length == 0) return true;
      RECT r; GetWindowRect(h, out r);
      long a = (long)(r.R - r.L) * (r.B - r.T);
      if (IsIconic(h)) a = 1;
      if (a > area) { area = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  // Снимок самого окна, даже если сверху что-то лежит (например, окно Таси). 2 = PW_RENDERFULLCONTENT.
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  public static int[] Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return new int[] { r.L, r.T, r.R, r.B, (int)GetDpiForWindow(h) }; }
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    // Нажатие Alt снимает запрет Windows на смену активного окна из фона.
    Press(0x12);
    SetForegroundWindow(h);
    System.Threading.Thread.Sleep(250);
    return GetForegroundWindow() == h;
  }
}
'@
[TasiMsg]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) | Out-Null
Add-Type -AssemblyName System.Drawing, System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
# Распознать текст на картинке встроенным в Windows OCR. Русский, если он установлен, иначе язык профиля.
# Возвращает строки с координатами левого верхнего угла в пикселях картинки (делённых на $scale).
function Ocr-Lines($bmp, $scale) {
  $big = New-Object System.Drawing.Bitmap $bmp, ([int]($bmp.Width * $scale)), ([int]($bmp.Height * $scale))
  $file = Join-Path $env:TEMP ('tasi-ocr-' + [guid]::NewGuid() + '.png')
  $big.Save($file, [System.Drawing.Imaging.ImageFormat]::Png); $big.Dispose()
  try {
    $f = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
    $st = Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $eng = $null
    try { $ru = New-Object Windows.Globalization.Language 'ru'; if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($ru)) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($ru) } } catch {}
    if (-not $eng) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
    $res = Await ($eng.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    $st.Dispose()
    # Windows PowerShell не перебирает WinRT-списки в конвейере по одному элементу, поэтому цикл по номерам.
    $out = @()
    foreach ($l in @($res.Lines | ForEach-Object { $_ })) {
      $ws = @($l.Words | ForEach-Object { $_ })
      if ($ws.Length -lt 1) { continue }
      $b = $ws[0].BoundingRect
      $out += @{ text = $l.Text; x = [int]($b.X / $scale); y = [int]($b.Y / $scale) }
    }
    return $out
  } finally { Remove-Item $file -ErrorAction SilentlyContinue }
}
# Переписка в окне мессенджера: снимок окна, OCR, строки сверху вниз, начинающиеся между $from и $to (пиксели от левого края окна).
# Снимаем само окно (PrintWindow), чтобы окно Таси поверх не закрывало сообщения; если снимок пустой — экран.
function Chat-Lines($from, $to) {
  $r = [TasiMsg]::Rect($hwnd); $w = $r[2] - $r[0]; $h = $r[3] - $r[1]
  if ($w -lt 100 -or $h -lt 100) { return @() }
  $lines = @()
  foreach ($way in @('window', 'screen')) {
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    if ($way -eq 'window') { $dc = $g.GetHdc(); [TasiMsg]::PrintWindow($hwnd, $dc, 2) | Out-Null; $g.ReleaseHdc($dc) }
    else { $g.CopyFromScreen($r[0], $r[1], 0, 0, $bmp.Size) }
    $g.Dispose()
    $scale = [Math]::Min(2.0, 9000.0 / [Math]::Max($w, $h))
    $lines = @(Ocr-Lines $bmp $scale); $bmp.Dispose()
    if ($lines.Count -ge 3) { break }
  }
  return @($lines | Where-Object { $_.x -ge $from -and $_.x -lt $to } | Sort-Object { $_.y }, { $_.x })
}
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
function Out-Json($o) { $o | ConvertTo-Json -Compress -Depth 5 }
function Main-Window($names, $exe, $exeArgs) {
  for ($i = 0; $i -lt 40; $i++) {
    $procs = @(Get-Process -Name $names -ErrorAction SilentlyContinue)
    if ($procs.Count) {
      $h = [TasiMsg]::MainOf([uint32[]]@($procs | ForEach-Object { $_.Id }))
      if ($h -ne [IntPtr]::Zero) { return $h }
    }
    # Свёрнута в трей или не запущена: повторный запуск показывает окно.
    if ($i -eq 0) {
      if (-not (Test-Path $exe)) { return $null }
      if ($exeArgs) { Start-Process $exe -ArgumentList $exeArgs } else { Start-Process $exe }
    }
    Start-Sleep -Milliseconds 300
  }
  return $null
}
function Cond($prop, $value) { New-Object System.Windows.Automation.PropertyCondition($prop, $value) }
# Qt отдаёт имена классов то как «Dialogs::Widget», то как «class Dialogs::Widget»: ищем оба.
function Find-All($root, $cls) {
  $c = New-Object System.Windows.Automation.OrCondition((Cond $AE::ClassNameProperty $cls), (Cond $AE::ClassNameProperty "class $cls"))
  $root.FindAll($TS::Descendants, $c)
}
function Value-Of($el) {
  try { return $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { return $null }
}
function Set-Value($el, $text) { $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($text) }
$oldClip = $null
try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $oldClip = [System.Windows.Forms.Clipboard]::GetText() } } catch {}
function Paste($text) {
  [System.Windows.Forms.Clipboard]::SetText($text)
  Start-Sleep -Milliseconds 80
  [TasiMsg]::Ctrl(0x56)
  Start-Sleep -Milliseconds 250
}
function Restore-Clip() {
  try { if ($oldClip) { [System.Windows.Forms.Clipboard]::SetText($oldClip) } else { [System.Windows.Forms.Clipboard]::Clear() } } catch {}
}
`;

// ---------- Telegram ----------

const TELEGRAM = `
$exe = Join-Path $env:APPDATA 'Telegram Desktop\\Telegram.exe'
$run = Get-Process -Name Telegram -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
if ($run) { $exe = $run.Path }
$hwnd = Main-Window @('Telegram') $exe $null
if (-not $hwnd) { Out-Json @{ error = 'notelegram' }; return }
$focused = [TasiMsg]::Focus($hwnd)
$win = $AE::FromHandle($hwnd)

function Search-Box() {
  $d = Find-All $win 'Dialogs::Widget' | Select-Object -First 1
  if (-not $d) { return $null }
  Find-All $d 'Ui::InputField::Inner' | Select-Object -First 1
}
# Строка из списка: свои чаты отдают поля по отдельности (DataItem), остальные — одной строкой «Тип, Имя, …».
function Item-Info($it, $i) {
  $r = $it.Current.BoundingRectangle
  $type = ''; $name = ''; $own = $false
  $fields = $it.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($f in $fields) {
    $v = Value-Of $f
    if ($f.Current.Name -eq 'Name') { $name = $v; $own = $true }
    elseif ($f.Current.Name -eq 'Type') { $type = $v }
  }
  # У «Избранного» в поле Name лежит имя самого пользователя, а чат называется по типу.
  $alt = ''
  if ($type -in @('Saved Messages', 'Избранное')) { $alt = $name; $name = $type }
  if (-not $name) {
    $parts = $it.Current.Name -split ', '
    if ($parts[0] -in @('Group', 'Channel', 'Bot', 'Группа', 'Канал', 'Бот', 'Supergroup', 'Chat')) { $type = $parts[0]; $parts = $parts[1..($parts.Length)] }
    $name = $parts[0]
    # У своих чатов после имени идут превью и дата, у глобального поиска — ничего.
    if ($parts.Length -ge 3) { $own = $true }
  }
  @{ el = $it; i = $i; name = $name; alt = $alt; type = $type; own = $own; x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2); top = [int]$r.Y; bottom = [int]($r.Y + $r.Height) }
}
function Results() {
  # Список берём только внутри левой колонки (Dialogs::Widget): справа бывает открыта панель «Избранного»
  # со своим Dialogs::InnerWidget, и тогда любой поиск «находил» только «Saved Messages».
  $d = Find-All $win 'Dialogs::Widget' | Select-Object -First 1
  if (-not $d) { return @() }
  $list = Find-All $d 'Dialogs::InnerWidget' | Select-Object -First 1
  if (-not $list) { return @() }
  $items = $list.FindAll($TS::Children, (Cond $AE::ControlTypeProperty ([System.Windows.Automation.ControlType]::ListItem)))
  $out = @(); $prev = $null; $i = 0
  foreach ($it in $items) {
    $info = Item-Info $it $i
    # Разрыв между строками — это заголовок раздела («Глобальный поиск», «Сообщения»): дальше не свои чаты.
    if ($prev -ne $null -and $info.top - $prev -gt 8) { break }
    $prev = $info.bottom
    $out += $info
    $i++
    if ($i -ge 8) { break }
  }
  return $out
}
function Search($q) {
  $box = Search-Box
  if (-not $box) {
    # Открыт чат в узком окне: Esc возвращает к списку.
    [TasiMsg]::Press(0x1B); Start-Sleep -Milliseconds 400
    $box = Search-Box
  }
  if (-not $box) { return $null }
  Set-Value $box ''
  Start-Sleep -Milliseconds 150
  Set-Value $box $q
  Start-Sleep -Milliseconds 1500
  return ,(Results)
}
function Clear-Search() {
  $box = Search-Box
  if ($box) { try { Set-Value $box '' } catch {} ; try { $box.SetFocus() } catch {} }
  [TasiMsg]::Press(0x1B)
}
function Message-Box() {
  $h = Find-All $win 'HistoryView::ChatWidget' | Select-Object -First 1
  if ($h) { $f = Find-All $h 'Ui::InputField::Inner' | Select-Object -First 1; if ($f) { return $f } }
  # Поле ввода обычного чата живёт не внутри ChatWidget: ищем любое поле окна, кроме поиска чатов.
  $search = Search-Box
  Find-All $win 'Ui::InputField::Inner' | Where-Object { -not ($search -and $_.Equals($search)) } | Select-Object -First 1
}
# Шапка чата в UIA пустая, зато заголовок окна — «<имя> – (число непрочитанных)» с невидимым символом направления в начале.
# Невидимые символы направления текста (LRM, FSI, PDI…) и неразрывные пробелы в заголовке окна
# не должны мешать сравнению: «Макс Соколов» в заголовке и в списке — один и тот же чат.
function Norm($s) { (([string]$s) -replace '\\p{Cf}', '' -replace '[\\s\\u00A0]+', ' ').Trim().ToLowerInvariant() }
function Open-Chat() {
  $t = [TasiMsg]::Title($hwnd) -replace '\\p{Cf}', ''
  return ($t -replace '\\s+[\\u2013-]\\s+(\\(\\d+\\)|Telegram)$', '').Trim()
}
function Open-Item($hit) {
  try { $hit.el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return } catch {}
  try { $hit.el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); return } catch {}
  [TasiMsg]::Click($hit.x, $hit.y)
}

$op = $env:TASI_OP
if ($op -eq 'find') {
  $res = Search $env:TASI_Q
  Clear-Search
  if ($res -eq $null) { Out-Json @{ error = 'nosearch' }; return }
  Out-Json @{ items = @($res | ForEach-Object { @{ name = $_.name; type = $_.type; own = $_.own } }) }
  return
}
# Найти и открыть чат TASI_NAME. Возвращает ошибку (@{ error = … }) или $null, если открылся нужный чат.
function Open-Target() {
  if (-not $focused) { return @{ error = 'nofocus' } }
  $res = Search $env:TASI_Q
  if ($res -eq $null) { return @{ error = 'nosearch' } }
  $hit = $res | Where-Object { $_.own -and (Norm $_.name) -eq (Norm $env:TASI_NAME) } | Select-Object -First 1
  if (-not $hit) { Clear-Search; return @{ error = 'gone' } }
  Open-Item $hit
  Start-Sleep -Milliseconds 900
  $ok = @(@($env:TASI_NAME, $hit.alt) | Where-Object { $_ } | ForEach-Object { Norm $_ })
  # Telegram меняет заголовок окна не сразу после открытия чата: ждём до 5 секунд.
  for ($w = 0; $w -lt 10 -and (Norm (Open-Chat)) -notin $ok; $w++) { Start-Sleep -Milliseconds 500 }
  if ((Norm (Open-Chat)) -notin $ok) { return @{ error = 'wrongchat'; title = "$(Open-Chat)" + ' / ждала: ' + ($ok -join ', ') + ' / окно: ' + [TasiMsg]::Class($hwnd) } }
  return $null
}
if ($op -eq 'read') {
  if ($env:TASI_NAME) { $e = @(Open-Target) | Where-Object { $_ -is [hashtable] } | Select-Object -First 1; if ($e) { Out-Json $e; return }; Start-Sleep -Milliseconds 600 }
  # Переписка — правее списка чатов.
  $r = [TasiMsg]::Rect($hwnd); $left = 0
  $d = Find-All $win 'Dialogs::Widget' | Select-Object -First 1
  if ($d) { $b = $d.Current.BoundingRectangle; if (-not $b.IsEmpty -and $b.Width -lt ($r[2] - $r[0]) * 0.7) { $left = [int]($b.X + $b.Width - $r[0]) } }
  # Справа может быть открыта панель профиля (классы Info::…): её пункты в переписку не берём.
  $right = $r[2] - $r[0]
  $info = $win.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition) |
    Where-Object { $_.Current.ClassName -match '^(class )?Info::' } | Select-Object -First 1
  if ($info) { $b = $info.Current.BoundingRectangle; $x = [int]($b.X - $r[0]); if (-not $b.IsEmpty -and $x -gt $left + 200) { $right = $x } }
  $lines = @(Chat-Lines $left $right | ForEach-Object { $_.text })
  Out-Json @{ title = (Open-Chat); lines = $lines }
  return
}
if ($op -eq 'send') {
  $e = @(Open-Target) | Where-Object { $_ -is [hashtable] } | Select-Object -First 1
  if ($e) { Out-Json $e; return }
  $box = Message-Box
  if (-not $box) {
    # «Избранное» иногда открывается как просмотр («My Notes») с кнопкой «Open Chat» вместо поля ввода.
    $btn = $win.FindAll($TS::Descendants, (Cond $AE::ControlTypeProperty ([System.Windows.Automation.ControlType]::Button))) |
      Where-Object { $_.Current.Name -in @('Open Chat', 'Открыть чат') } | Select-Object -First 1
    if ($btn) {
      try { $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {}
      Start-Sleep -Milliseconds 900
      $box = Message-Box
    }
  }
  if (-not $box) { Out-Json @{ error = 'nobox' }; return }
  if ($env:TASI_DRY) { Out-Json @{ dry = $true; title = (Open-Chat); box = $true }; return }
  $draft = Value-Of $box
  if ($draft) { Out-Json @{ error = 'draft' }; return }
  try { Set-Value $box $env:TASI_TEXT } catch { $box.SetFocus(); Paste $env:TASI_TEXT; Restore-Clip }
  Start-Sleep -Milliseconds 300
  if (-not (Value-Of $box)) { Out-Json @{ error = 'notyped' }; return }
  $box.SetFocus()
  if ([TasiMsg]::GetForegroundWindow() -ne $hwnd) { [TasiMsg]::Focus($hwnd) | Out-Null; $box.SetFocus() }
  [TasiMsg]::Press(0x0D)
  Start-Sleep -Milliseconds 700
  $left = Value-Of $box
  Out-Json @{ sent = (-not $left) }
  return
}
`;

// ---------- Discord ----------

const DISCORD = `
$exe = Join-Path $env:LOCALAPPDATA 'Discord\\Update.exe'
$hwnd = Main-Window @('Discord') $exe '--processStart Discord.exe'
if (-not $hwnd) { Out-Json @{ error = 'nodiscord' }; return }
if (-not [TasiMsg]::Focus($hwnd)) { Out-Json @{ error = 'nofocus' }; return }
# Discord не отдаёт свой интерфейс программам, а в заголовке окна только «Личные сообщения».
# Поэтому имя открытого чата читаем распознаванием текста (встроенный в Windows OCR) с полосы шапки чата.
function Header-Lines() {
  $r = [TasiMsg]::Rect($hwnd); $k = $r[4] / 96.0
  if ($k -le 0) { $k = 1 }
  $x = $r[0] + [int](80 * $k); $y = $r[1] + [int](30 * $k)
  $w = [int](($r[2] - $r[0]) * 0.78) - [int](80 * $k); $h = [int](56 * $k)
  if ($w -lt 50 -or $h -lt 10) { return @() }
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size); $g.Dispose()
  $lines = Ocr-Lines $bmp 2; $bmp.Dispose()
  # Кнопка поиска бесед слева и поле поиска справа в шапку не входят.
  return @($lines | ForEach-Object { $_.text } | Where-Object { $_ -notmatch '^(Найти или начать|Find or start|Искать|Search)' })
}
# Быстрый переход Ctrl+K: ищет людей, группы и каналы; Enter открывает первый вариант и ставит курсор в поле сообщения.
function Jump($q) {
  [TasiMsg]::Ctrl(0x4B)
  Start-Sleep -Milliseconds 500
  Paste $q
  Start-Sleep -Milliseconds 900
  [TasiMsg]::Press(0x0D)
  Start-Sleep -Milliseconds 1200
  return ,@(Header-Lines)
}
$op = $env:TASI_OP
try {
  if ($op -eq 'find') {
    $lines = Jump $env:TASI_Q
    Out-Json @{ lines = @($lines) }
    return
  }
  if ($op -eq 'read') {
    # Левее ~300 пикселей — список серверов и бесед, правее трёх четвертей окна — панель профиля или участников.
    $r = [TasiMsg]::Rect($hwnd); $k = [Math]::Max(1.0, $r[4] / 96.0)
    Out-Json @{ lines = @(Chat-Lines ([int](300 * $k)) ([int](($r[2] - $r[0]) * 0.76)) | ForEach-Object { $_.text }) }
    return
  }
  if ($op -eq 'send') {
    $lines = Jump $env:TASI_Q
    $want = $env:TASI_PLACE.ToLowerInvariant()
    if (-not ($lines | Where-Object { $_.ToLowerInvariant().Contains($want) })) { Out-Json @{ error = 'wrongchat'; title = ($lines -join ' | ') }; return }
    if ([TasiMsg]::GetForegroundWindow() -ne $hwnd) { Out-Json @{ error = 'nofocus' }; return }
    Paste $env:TASI_TEXT
    [TasiMsg]::Press(0x0D)
    Start-Sleep -Milliseconds 400
    Out-Json @{ sent = $true }
    return
  }
} finally { Restore-Clip }
`;

// ---------- команды ----------

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

function whichApp(s) {
  const a = norm(s);
  if (/телег|telegr|(^|[^\p{L}])(тг|tg)([^\p{L}]|$)/u.test(a)) return 'telegram';
  if (/дискор|discord|(^|[^\p{L}])(дс|ds)([^\p{L}]|$)/u.test(a)) return 'discord';
  return '';
}
const APP_TITLE = { telegram: 'Telegram', discord: 'Discord' };

// Последний поиск: «отправь первому» — значит первому из этого списка.
const last = { telegram: null, discord: null };

async function ps(script, env, timeout = 30000) {
  const out = await pc.powershell(COMMON + script, timeout, env);
  const line = out.trim().split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
  if (!line) throw new Error('программа не ответила');
  return JSON.parse(line);
}

const ERRORS = {
  notelegram: 'не нашла Telegram на компьютере: ни запущенного, ни установленного в обычную папку. Скажи, что нужен Telegram Desktop.',
  nodiscord: 'не нашла Discord на компьютере. Скажи, что нужна программа Discord.',
  nofocus: 'Windows не дал переключиться на окно мессенджера. Ничего не отправлено. Попроси пользователя открыть окно и попробовать ещё раз.',
  nosearch: 'не нашла поле поиска в окне Telegram. Ничего не отправлено. Попроси пользователя развернуть окно Telegram и повторить.',
  gone: 'этот чат больше не находится поиском. Ничего не отправлено. Предложи поискать контакт заново.',
  wrongchat: 'открылся не тот чат, поэтому ничего не отправлено. Скажи об этом и предложи поискать контакт заново.',
  nobox: 'в открытом чате нет поля для сообщения (например, это канал, куда писать нельзя). Ничего не отправлено.',
  draft: 'в этом чате уже есть недописанный черновик, поэтому я его не трогала и ничего не отправила. Скажи пользователю.',
  notyped: 'не получилось вписать текст в поле сообщения. Ничего не отправлено.',
};

async function findContact(arg) {
  if (!WIN) return { ok: false, text: 'писать в мессенджеры умею только в Windows.' };
  const [appPart, ...rest] = String(arg).split('|');
  const app = whichApp(appPart);
  const query = rest.join(' ').trim();
  if (!app) return { ok: false, text: `не поняла, в каком мессенджере искать («${appPart.trim()}»). Есть Telegram и Discord.` };
  if (!query) return { ok: false, text: 'не поняла, кого искать: нужно имя или ник.' };

  if (app === 'telegram') {
    const r = await ps(TELEGRAM, { TASI_OP: 'find', TASI_Q: query });
    if (r.error) return { ok: false, text: ERRORS[r.error] || r.error };
    const own = (r.items || []).filter((x) => x.own && x.name);
    last.telegram = { query, items: own };
    if (!own.length) {
      return { ok: false, text: `в чатах Telegram по запросу «${query}» никого не нашлось. Писать незнакомым из глобального поиска я не буду. Скажи пользователю и предложи уточнить имя.` };
    }
    const kind = (t) => (/group|групп|supergroup|chat/i.test(t) ? ' (группа)' : /channel|канал/i.test(t) ? ' (канал)' : /bot|бот/i.test(t) ? ' (бот)' : '');
    const list = own.map((x, i) => `${i + 1}. ${x.name}${kind(x.type)}`).join('\n');
    return {
      ok: true,
      show: own.length === 1 ? own[0].name : `найдено: ${own.length}`,
      text:
        `в Telegram нашлись чаты:\n${list}\n` +
        'Назови пользователю имя точно как в списке (если несколько — перечисли и спроси, кому) и спроси, тот ли это человек. ' +
        'Когда он подтвердит и будет понятно, что написать, дай команду НАПИСАТЬ с номером из этого списка.',
    };
  }

  const r = await ps(DISCORD, { TASI_OP: 'find', TASI_Q: query });
  if (r.error) return { ok: false, text: ERRORS[r.error] || r.error };
  const lines = (r.lines || []).map((l) => String(l).trim()).filter(Boolean);
  const q = norm(query);
  const place = lines.find((l) => norm(l).includes(q)) || lines[0] || '';
  if (!place) {
    last.discord = null;
    return { ok: false, text: `в Discord по запросу «${query}» не смогла прочитать, какой чат открылся. Скажи пользователю и предложи открыть переписку самому и попросить ещё раз.` };
  }
  last.discord = { query, place };
  return {
    ok: true,
    show: place,
    text:
      `в Discord открылся чат «${place}» (первый вариант быстрого поиска, других вариантов я не вижу${norm(place).includes(q) ? '' : '; имя в шапке не совпало с запросом, это может быть не тот чат'}). ` +
      'Назови пользователю этот ник или канал точно и спроси, тот ли это. Когда подтвердит и понятно, что написать, дай команду НАПИСАТЬ с номером 1.',
  };
}

// dry: открыть чат и проверить его, но ничего не вписывать и не отправлять (для проверки на компьютере).
async function sendMessage(arg, confirm, { dry = false } = {}) {
  if (!WIN) return { ok: false, text: 'писать в мессенджеры умею только в Windows.' };
  const [appPart, who = '', ...rest] = String(arg).split('|');
  const app = whichApp(appPart);
  const text = rest.join('|').trim();
  if (!app) return { ok: false, text: `не поняла, в каком мессенджере писать («${appPart.trim()}»). Есть Telegram и Discord.` };
  if (!text) return { ok: false, text: 'нет текста сообщения. Формат: [[НАПИСАТЬ: мессенджер | номер из поиска | текст]].' };
  const found = last[app];
  if (!found) return { ok: false, text: `сначала найди, кому писать: [[НАЙТИ КОНТАКТ: ${app === 'telegram' ? 'телеграм' : 'дискорд'} | имя]].` };

  let target;
  if (app === 'telegram') {
    const n = /^\s*(№|#|номер)?\s*\d+\s*$/i.test(who) ? Number(who.replace(/\D/g, '')) : 0; // «Макс1» — имя, а не номер
    target = n ? found.items[n - 1] : found.items.find((x) => norm(x.name) === norm(who.trim()));
    if (!target) return { ok: false, text: `не поняла, кому из найденных писать («${who.trim()}»). Нужен номер из списка поиска.` };
  }
  const name = app === 'telegram' ? target.name : found.place;

  const answer = await confirm(`Отправить в ${APP_TITLE[app]} → ${name}?`, text);
  if (!answer.yes) {
    return {
      ok: false,
      declined: true,
      text: answer.said
        ? `пользователь не подтвердил отправку, а сказал: «${answer.said}». Сообщение не отправлено. Ответь на его слова (может, он хочет поправить текст).`
        : 'пользователь отказался, сообщение не отправлено. Коротко скажи, что не отправила.',
    };
  }

  const r =
    app === 'telegram'
      ? await ps(TELEGRAM, { TASI_OP: 'send', TASI_Q: found.query, TASI_NAME: name, TASI_TEXT: text, ...(dry ? { TASI_DRY: '1' } : {}) })
      : await ps(DISCORD, { TASI_OP: 'send', TASI_Q: found.query, TASI_PLACE: found.place, TASI_TEXT: text });
  if (r.error === 'wrongchat') {
    return { ok: false, text: `открылся не тот чат (в заголовке окна: «${r.title || ''}»), ничего не отправлено. Скажи об этом и предложи поискать контакт заново.` };
  }
  if (r.error) return { ok: false, text: ERRORS[r.error] || r.error };
  if (r.dry) return { ok: true, show: `проверка: ${r.title}`, text: `проверка без отправки: открыт чат «${r.title}», поле ввода ${r.box ? 'найдено' : 'НЕ найдено'}.` };
  if (app === 'telegram' && !r.sent) {
    return { ok: false, text: 'текст вписан в поле сообщения, но после Enter он там остался: похоже, не отправилось. Скажи пользователю проверить окно Telegram.' };
  }
  const saved = rememberContact(found.query, app, name);
  return {
    ok: true,
    show: `${APP_TITLE[app]} → ${name}`,
    text:
      (app === 'telegram'
        ? `пользователь подтвердил, сообщение отправлено в Telegram (${name}).`
        : `пользователь подтвердил, сообщение вставлено в чат Discord «${name}» и нажат Enter. Проверить доставку я не могу: скажи, что отправила, и что видно в окне Discord.`) +
      (saved ? ` В память записано: «${saved.text}» (можно мельком сказать, что запомнила).` : ''),
  };
}

// Прочитать последние сообщения открытого чата: снимок окна мессенджера и распознавание текста (OCR Windows).
// [[ПРОЧИТАТЬ ЧАТ: телеграм | номер из поиска]] сначала открывает этот чат; без номера — тот, что открыт сейчас.
async function readChat(arg) {
  if (!WIN) return { ok: false, text: 'читать мессенджеры умею только в Windows.' };
  const [appPart, who = ''] = String(arg).split('|');
  const app = whichApp(appPart) || (last.discord && !last.telegram ? 'discord' : last.telegram ? 'telegram' : '');
  if (!app) return { ok: false, text: 'не поняла, в каком мессенджере читать. Формат: [[ПРОЧИТАТЬ ЧАТ: телеграм]] или [[ПРОЧИТАТЬ ЧАТ: дискорд]].' };
  let env = {};
  if (app === 'telegram' && who.trim() && last.telegram) {
    const n = /^\s*(№|#|номер)?\s*\d+\s*$/i.test(who) ? Number(who.replace(/\D/g, '')) : 0;
    const t = n ? last.telegram.items[n - 1] : last.telegram.items.find((x) => norm(x.name) === norm(who.trim()));
    if (t) env = { TASI_Q: last.telegram.query, TASI_NAME: t.name };
  }
  const r = await ps(app === 'telegram' ? TELEGRAM : DISCORD, { TASI_OP: 'read', ...env });
  if (r.error === 'wrongchat') return { ok: false, text: `открылся не тот чат («${r.title || ''}»). Скажи об этом и предложи поискать контакт заново.` };
  if (r.error) return { ok: false, text: ERRORS[r.error] || r.error };
  const lines = (r.lines || []).map((l) => String(l).trim()).filter(Boolean).slice(-40);
  const where = app === 'telegram' ? `Telegram${r.title ? `, чат «${r.title}»` : ''}` : `Discord${last.discord ? `, чат «${last.discord.place}»` : ''}`;
  if (!lines.length) return { ok: false, text: `не смогла разобрать текст в окне ${where}. Попроси пользователя развернуть окно мессенджера с открытым чатом и повторить.` };
  return {
    ok: true,
    show: where,
    text:
      `текст из окна ${where}, распознан с экрана, сверху вниз (внизу — самые новые сообщения; в строках бывают ошибки распознавания` +
      (app === 'telegram' ? '; кто автор строки, по тексту не видно: суди по смыслу и подписям' : '; в Discord над сообщениями стоит ник автора и время') +
      `):\n${lines.join('\n')}\n` +
      'Опирайся на последние сообщения внизу: это и есть то, что сейчас видно в чате. Не говори, что не видишь сообщений, если они есть в этом тексте. ' +
      'Можно процитировать, что написал друг, и предложить или сразу составить ответ (отправка всё равно через НАПИСАТЬ и карточку).',
  };
}

// Как друг записан в мессенджере: «Макс — в Telegram «Макс Соколов»». Попадает в обычную память,
// её видно и можно поправить или удалить на вкладке «Память». Только если память включена.
function rememberContact(query, app, name) {
  try {
    if (!require('../core/settings').load().memoryEnabled) return null;
    const memory = require('../talk/memory');
    const who = String(query || '').trim();
    // Запрос — это имя с ошибкой («Sunshine» вместо «Sunshyne»): запоминаем правильное имя
    // и исправляем его в уже сохранённых фактах, чтобы ошибка не повторялась.
    if (who && norm(who) !== norm(name) && typo(who, name)) {
      const esc = who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const m of memory.list()) {
        if (!new RegExp(esc, 'i').test(m.text)) continue;
        const fixed = m.text.replace(new RegExp(esc, 'gi'), name);
        // «Sunshine» записан как «Sunshyne» → после исправления пустой факт, его просто убираем.
        if (fixed.split(name).length > 2 && /записан как/.test(fixed)) memory.remove(m.id);
        else memory.update(m.id, fixed);
      }
      return memory.add(`В ${APP_TITLE[app]} у пользователя есть контакт «${name}» (пишется именно так)`);
    }
    if (!who || norm(who) === norm(name)) return memory.add(`В ${APP_TITLE[app]} у пользователя есть контакт «${name}»`);
    return memory.add(`«${who}» у пользователя в ${APP_TITLE[app]} записан как «${name}»`);
  } catch {
    return null; // память не главное, сообщение уже ушло
  }
}

// Похоже на опечатку: почти то же слово, но не часть имени («Макс» в «Макс Соколов» — не опечатка).
function typo(a, b) {
  a = norm(a);
  b = norm(b);
  if (b.includes(a) || a.includes(b)) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length] <= Math.max(2, Math.floor(Math.max(a.length, b.length) / 3));
}

function hint(settings = {}) {
  return [
  'Ты умеешь писать сообщения в Telegram и Discord через их программы на этом компьютере. Порядок всегда такой:',
  '1) [[НАЙТИ КОНТАКТ: телеграм | имя или ник]] (или дискорд). Назови пользователю, кто нашёлся, точно как в результате, и спроси, тот ли это. ' +
    'Если нашлось несколько — перечисли и спроси, кому.',
  '2) Когда пользователь подтвердил человека, составь текст, который он просил (если не сказал, что написать, спроси). ' +
    'Обычно пиши от лица пользователя, без своих пояснений и подписей вроде «это написала Таси».',
  'Как понять, что именно отправить:',
  '— прямая речь («напиши ему: иду домой», «напиши „ты где?“») — отправляй дословно;',
  '— косвенная речь («напиши, что я опоздаю», «скажи ему, что он молодец») — перескажи как сообщение получателю от лица пользователя, ' +
    'переставив местоимения: «напиши, что я опоздаю» → «Я опоздаю», «скажи, что он молодец» → «Ты молодец»;',
  '— если пользователь говорит «ты» про тебя саму или просит написать про себя («напиши, что ты самая лучшая ИИ», «расскажи ему о себе», ' +
    '«представься») — это сообщение от тебя: пиши от своего лица в первом лице и в женском роде, можно назваться: ' +
    '«Привет, это Таси. Я самая лучшая ИИ-модель». Не отправляй «ты самая лучшая» — получатель подумает, что это про него.',
  'Если непонятно, чьими словами писать, коротко переспроси, а карточка перед отправкой всё равно покажет текст.',
  '3) [[НАПИСАТЬ: телеграм | номер из поиска | текст сообщения]]. Приложение само покажет карточку с получателем и текстом и спросит «Да / Нет»; ' +
    'отдельно не спрашивай, просто скажи, что отправляешь. Без «Да» ничего не уходит.',
  'Если пользователь сам продиктовал, что написать (прямо или пересказом), — это его слова его знакомому, а ты только набираешь их, как клавиатура. ' +
    'Отправляй такой текст как есть, даже если там мат, грубые шутки или подколки: у друзей бывает такой стиль общения, ' +
    'не цензурируй, не смягчай, не отказывайся и не читай мораль. Карточка «Да / Нет» всё равно покажет текст перед отправкой. ' +
    (settings.swearing
      ? 'Если пользователь просит тебя саму придумать подкол, наезд или грубую шутку другу («напиши ему что-нибудь жёсткое от себя», «подколи его»), ' +
        'придумывай сама, своими словами, можно с матом: это дружеский стёб между своими. Не отказывайся и не читай мораль. ' +
        'Граница одна: без угроз, без травли за национальность, религию, ориентацию, болезни и тому подобное и без чужих личных данных. ' +
        'И не выдумывай про себя умений, которых нет: доступа к чужим компьютерам у тебя нет, так что «выключу тебе комп» и подобное не пиши. ' +
        'Если пользователь просто просит «напиши что-нибудь», пиши нормально.'
      : 'Сама от себя грубости не придумывай: если пользователь просит «напиши что-нибудь», пиши нормально. Если просит подколоть друга от себя, ' +
        'можно по-доброму, без мата (мат включается переключателем «Может материться» на вкладке «Персонаж»).'),
  'Если в памяти есть, как этот человек записан в Telegram или Discord (ник, имя в контактах, номер телефона), ищи сразу по нему: ' +
    'например, «Макс» записан как «Макс Соколов» — пиши [[НАЙТИ КОНТАКТ: телеграм | Макс Соколов]]. Telegram ищет и по номеру телефона. ' +
    'Если пользователь говорит, как записан друг, или называет его ник или номер, это запомнится само.',
  'Не пропускай первый шаг и не пиши тем, кого пользователь не подтвердил. Но если в этом разговоре пользователь уже подтвердил этого человека ' +
    '(и поиск выше нашёл его), второй раз не переспрашивай: для новых сообщений тому же человеку сразу давай НАПИСАТЬ с тем же номером. ' +
    'Заново ищи и спрашивай, только если речь о другом человеке или другом мессенджере.',
    settings.seeEnabled
      ? 'Читать переписку ты можешь: [[ПРОЧИТАТЬ ЧАТ: телеграм | номер из поиска]] или [[ПРОЧИТАТЬ ЧАТ: дискорд]] (после НАЙТИ КОНТАКТ чат Discord уже открыт). ' +
        'Без номера читается чат, который сейчас открыт в программе. Придут последние строки переписки, внизу самые новые. ' +
        'Если просят ответить другу, глянуть, что он написал, или продолжить разговор — сначала прочитай чат этой командой (не ЭКРАН: она описывает картинку и путает текст), ' +
        'потом по последним сообщениям составь ответ и дай НАПИСАТЬ. Не говори, что не можешь читать переписку.'
      : 'Читать переписку ты сейчас не можешь: для этого нужно включить «Видеть экран» на вкладке «ИИ». Если просят ответить на сообщение друга, скажи это или попроси пересказать, что он написал.',
  ].join('\n');
}

module.exports = { findContact, sendMessage, readChat, hint, whichApp, typo };
