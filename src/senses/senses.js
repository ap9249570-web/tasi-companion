// Глаза и уши компаньона. Оба выключены по умолчанию и включаются в настройках (вкладка «ИИ»).
// Глаза: снимок экрана по просьбе ([[ЭКРАН]]); снимок уходит в модель со зрением (NVIDIA или Claude),
// обратно приходит описание текстом, сам снимок нигде не сохраняется. Если открыто окно, похожее
// на банк, пароли или оплату, снимок не делается.
// Уши: звук компьютера (то, что играет в колонках) приходит из окна чата, последние полминуты
// держим в памяти и по просьбе ([[ЗВУК]]) распознаём локально Whisper'ом. Плюс название того,
// что сейчас играет, из системного плеера Windows (YouTube в браузере, Spotify, Яндекс Музыка…).
const { desktopCapturer, screen } = require('electron');
const Anthropic = require('@anthropic-ai/sdk');
const pc = require('../pc/pc');
const stt = require('../voice/stt');
const hearing = require('../voice/hearing');

const WIN = process.platform === 'win32';
const MARK = pc.MARK;

// ---------- окна на экране ----------

// Видимые окна сверху вниз (порядок Z): процесс, заголовок, прямоугольник в пикселях экрана.
const WINDOWS_SCRIPT = `
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class TasiSee {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmRect(IntPtr h, int a, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmInt(IntPtr h, int a, out int v, int size);
  public static List<string> List() {
    var outp = new List<string>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      int cloaked = 0; DwmInt(h, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      RECT r; if (DwmRect(h, 9, out r, 16) != 0) return true;
      if (r.R - r.L < 50 || r.B - r.T < 50) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      outp.Add(pid + "\\t" + (h == fg ? 1 : 0) + "\\t" + r.L + "\\t" + r.T + "\\t" + r.R + "\\t" + r.B + "\\t" + c.ToString() + "\\t" + t.ToString().Replace("\\t", " "));
      return true;
    }, IntPtr.Zero);
    return outp;
  }
}
'@
[TasiSee]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) | Out-Null
$names = @{}
Get-Process | ForEach-Object { $names[[uint32]$_.Id] = $_.ProcessName }
foreach ($l in [TasiSee]::List()) { $pid0 = [uint32]($l.Split("\`t")[0]); $names[$pid0] + "\`t" + $l }
`;

const SHELL = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|Windows\.UI\.Core\.CoreWindow|ForegroundStaging|MultitaskingViewFrame|TaskListThumbnailWnd|XamlExplorerHostIslandWindow|TopLevelWindowForOverflowXamlIsland|Shell_InputSwitchTopLevelWindow)$/;

async function listWindows() {
  if (!WIN) return [];
  const out = await pc.powershell(WINDOWS_SCRIPT, 20000);
  const list = [];
  for (const line of out.split(/\r?\n/)) {
    const p = line.split('\t');
    if (p.length < 9) continue;
    const [proc, pid, fg, l, t, r, b, cls, ...title] = p;
    if (Number(pid) === process.pid || SHELL.test(cls)) continue;
    list.push({ proc, pid: Number(pid), fg: fg === '1', x: +l, y: +t, w: r - l, h: b - t, cls, title: title.join(' ').trim() });
  }
  return list;
}

// Окна, которые не показываем никому: банки, пароли, оплата, вход в аккаунт, госуслуги.
// Лучше лишний раз отказаться, чем отправить в ИИ номер карты.
const PRIVATE_TITLE = new RegExp(
  [
    'парол', 'password', 'passwd', 'пин-?код', '\\bpin\\b', 'вход в (аккаунт|систему|личный)', 'sign ?in', 'log ?in\\b', 'авторизац',
    'банк', 'bank', 'сбер', 'sber', 'тинькофф', 'tinkoff', 't-?bank', 'втб', '\\bvtb\\b', 'альфа', 'alfa', 'райффайзен', 'raiffeisen',
    'газпромбанк', 'совкомбанк', 'халва', 'qiwi', 'юmoney', 'yoomoney', 'ю\\.?касса', 'paypal', 'revolut', 'wise\\.com',
    'госуслуг', 'gosuslugi', 'nalog', 'налогов', 'оплат', 'payment', 'checkout', 'номер карты', 'card number', 'cvv', 'cvc',
    'кошел[её]к', 'wallet', 'metamask', 'binance', 'bybit', 'okx', 'kucoin', 'exodus', 'ledger', 'trezor', 'seed',
    'keepass', 'bitwarden', '1password', 'lastpass', 'dashlane', 'enpass', 'authenticator', 'учётн|учетн', 'credential',
  ].join('|'),
  'i'
);
const PRIVATE_PROC = /^(keepass\w*|bitwarden|1password|lastpass|dashlane|enpass|credentialuibroker|consent|lockapp|logonui|authenticator|exodus|ledger live|trezor suite)$/i;
const PRIVATE_CLASS = /^(Credential Dialog Xaml Host|#32770 \(Credential\))$/;

function isPrivate(w) {
  return PRIVATE_PROC.test(w.proc) || PRIVATE_CLASS.test(w.cls) || PRIVATE_TITLE.test(w.title);
}

const describeWin = (w) => `«${w.title || w.proc}»${w.title && w.proc ? ` (${w.proc})` : ''}`;

// ---------- снимок экрана ----------

// Экран, на котором окно, с которым работает пользователь (самое верхнее не наше окно).
function displayFor(win) {
  if (!win) return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const r = screen.screenToDipRect(null, { x: win.x, y: win.y, width: win.w, height: win.h });
  return screen.getDisplayNearestPoint({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
}

// NVIDIA берёт картинку прямо в запросе, но не больше ~180 КБ в base64. Уменьшаем, пока не влезет.
const MAX_B64 = 170000;
function toJpeg(img) {
  for (const [width, quality] of [[1280, 70], [1280, 55], [1024, 55], [800, 50], [640, 45]]) {
    const scaled = img.getSize().width > width ? img.resize({ width, quality: 'good' }) : img;
    const b64 = scaled.toJPEG(quality).toString('base64');
    if (b64.length <= MAX_B64) return b64;
  }
  return img.resize({ width: 512 }).toJPEG(40).toString('base64');
}

async function capture(display) {
  const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows не дал сделать снимок экрана');
  return toJpeg(src.thumbnail);
}

// ---------- модель со зрением ----------

const NVIDIA_BASE = process.env.TASI_NVIDIA_BASE || 'https://integrate.api.nvidia.com/v1';
// Бесплатные модели NVIDIA, которые понимают картинки, по порядку предпочтения.
const NVIDIA_VISION = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'google/gemma-3-12b-it',
  'google/gemma-3-4b-it',
];
// Модели из списка, которые этому ключу не отвечают (404 «Not found for account»): больше не пробуем.
const nvidiaGone = new Set();
const CLAUDE_MODEL = 'claude-opus-5-5';

let nvidiaModels = null; // какие модели есть у NVIDIA (спрашиваем один раз за запуск)
let visionModel = null; // какая из моделей со зрением ответила

let cacheKey = ''; // для какого ключа NVIDIA запомнены список и недоступные модели

async function nvidiaVisionCandidates(apiKey) {
  // Ключ сменили — у нового ключа могут быть другие модели: забываем всё, что узнали про старый.
  if (apiKey !== cacheKey) {
    cacheKey = apiKey;
    nvidiaModels = null;
    visionModel = null;
    nvidiaGone.clear();
  }
  if (!nvidiaModels) {
    try {
      const res = await fetch(`${NVIDIA_BASE}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15000) });
      if (res.ok) nvidiaModels = ((await res.json()).data || []).map((m) => m.id);
    } catch {
      // нет списка — пробуем по порядку
    }
  }
  const known = (nvidiaModels ? NVIDIA_VISION.filter((id) => nvidiaModels.includes(id)) : NVIDIA_VISION).filter((id) => !nvidiaGone.has(id));
  const list = known.length ? known : NVIDIA_VISION.filter((id) => !nvidiaGone.has(id));
  return visionModel && list.includes(visionModel) ? [visionModel, ...list.filter((id) => id !== visionModel)] : list;
}

function visionPrompt(question, settings, active, brief = false) {
  return [
    brief
      ? 'Это снимок экрана компьютера пользователя. В 2–3 предложениях по-русски скажи, чем он сейчас занят: ' +
        'какая программа или сайт, что именно открыто (название видео, игры, документа, с кем переписка — без пересказа сообщений).'
      : 'Это снимок экрана компьютера пользователя. Опиши по-русски, что на нём, коротко (до 8 предложений): ' +
        'какая программа или сайт открыты, что в них происходит, ключевой текст и заголовки дословно, если это видео или игра — что в кадре и как называется.',
    active ? `Окно, с которым сейчас работает пользователь: ${describeWin(active)}.` : '',
    `Поверх окон может быть видно маленькое окно чата и 3D-девушку с тёмно-синими волосами — это сам компаньон ${settings.name}, их не описывай.`,
    question ? `Пользователь спрашивает: «${question}». Обрати на это особое внимание.` : '',
    'Если что-то мелко или неразборчиво, так и скажи, не выдумывай.',
  ]
    .filter(Boolean)
    .join('\n');
}

// Со своей моделью (Ollama) на снимок по просьбе смотрит облако, если есть его ключ: NVIDIA, иначе Claude.
function visionProvider(settings) {
  if (settings.provider !== 'local') return settings.provider;
  return settings.nvidiaKey ? 'nvidia' : 'claude';
}

async function describe(settings, jpeg, prompt, signal) {
  if (visionProvider(settings) !== 'nvidia') {
    const apiKey = settings.apiKey || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('нет ключа Anthropic');
    const client = new Anthropic({ apiKey });
    const msg = await client.messages.create(
      {
        model: CLAUDE_MODEL,
        max_tokens: 1500,
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg } }, { type: 'text', text: prompt }] }],
      },
      { signal }
    );
    return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  }
  if (!settings.nvidiaKey) throw new Error('нет ключа NVIDIA');
  // Показываем самую понятную ошибку: «модель недоступна» (404) — только если других не было.
  let lastErr = null;
  const fail = (msg, weak = false) => {
    if (!weak || !lastErr) lastErr = new Error(msg);
  };
  const candidates = await nvidiaVisionCandidates(settings.nvidiaKey);
  if (!candidates.length) throw new Error('у NVIDIA для вашего ключа нет модели со зрением. Можно выбрать Claude на вкладке «ИИ»');
  for (const model of candidates) {
    let res;
    try {
      res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
        method: 'POST',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000),
        headers: { Authorization: `Bearer ${settings.nvidiaKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          model,
          // Nemotron по умолчанию долго рассуждает и тратит на это весь лимит, а ответ остаётся пустым.
          // Рассуждение выключаем (/no_think и enable_thinking), а лимит берём с запасом.
          messages: [
            { role: 'system', content: '/no_think' },
            { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}` } }] },
          ],
          chat_template_kwargs: { enable_thinking: false },
          temperature: 0.2,
          max_tokens: 3000,
          stream: false,
        }),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      fail(err?.name === 'TimeoutError' ? 'модель зрения NVIDIA слишком долго не отвечала' : 'нет связи с NVIDIA');
      continue;
    }
    if (res.ok) {
      // Модели с рассуждением иногда пишут ход мыслей в <think>…</think> — он не нужен.
      const text = ((await res.json()).choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (text) {
        visionModel = model;
        return text;
      }
      fail('модель зрения NVIDIA ничего не ответила');
      continue;
    }
    const body = await res.text().catch(() => '');
    console.warn('see:', model, res.status, body.slice(0, 200));
    if (res.status === 404 || res.status === 410) {
      nvidiaGone.add(model);
      fail('модель зрения NVIDIA недоступна для вашего ключа', true);
      continue;
    }
    fail(
      res.status === 429 ? 'лимит запросов NVIDIA, подождите минуту'
        : res.status === 401 || res.status === 403 ? 'ключ NVIDIA не подошёл'
        : res.status >= 500 ? 'сервер NVIDIA сейчас недоступен, попробуйте чуть позже'
        : `NVIDIA ответила ошибкой ${res.status}`
    );
    if (res.status === 401 || res.status === 403 || res.status === 429) break;
  }
  throw lastErr || new Error('у NVIDIA не нашлось модели со зрением');
}

// Посмотреть на экран. Возвращает { ok, text, show } как действия на компьютере.
async function look(settings, question, signal, opts = {}) {
  if (!settings.seeEnabled) return { ok: false, text: 'видеть экран выключено в настройках. Скажи, что включить можно на вкладке «ИИ» («Видеть экран»).' };
  let windows = opts.windows || null;
  if (!windows) {
    try {
      windows = await listWindows();
    } catch (err) {
      console.warn('see: windows:', err?.message || err);
    }
  }
  // Не удалось узнать, какие окна открыты, — значит, не можем проверить, нет ли банка или паролей. Не снимаем.
  if (WIN && !windows?.length) {
    return { ok: false, show: 'не смотрю: не видно, какие окна открыты', text: 'снимок не сделан: не получилось проверить, нет ли на экране личных окон (банк, пароли). Скажи пользователю, что сейчас посмотреть не вышло, пусть попробует ещё раз.' };
  }
  windows = windows || [];
  const active = windows.find((w) => w.fg) || windows[0] || null;
  const display = displayFor(active);
  const onDisplay = windows.filter((w) => {
    const r = screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.w, height: w.h });
    const b = display.bounds;
    return r.x < b.x + b.width && r.x + r.width > b.x && r.y < b.y + b.height && r.y + r.height > b.y;
  });
  const secret = onDisplay.find(isPrivate);
  if (secret) {
    return {
      ok: false,
      private: true,
      show: 'не смотрю: открыто личное окно',
      text: 'снимок не сделан: на экране открыто окно, похожее на банк, пароли, оплату или вход в аккаунт. Такие окна приложение не снимает ради приватности. ' +
        'Скажи пользователю об этом; если хочет, пусть свернёт это окно и попросит ещё раз.',
    };
  }
  const jpeg = await capture(display);
  const text = await describe(settings, jpeg, visionPrompt(question, settings, active, opts.brief), signal);
  const titles = onDisplay.slice(0, 6).map(describeWin).join(', ');
  return {
    ok: true,
    desc: text,
    title: active ? describeWin(active) : '',
    show: active ? (active.title || active.proc).slice(0, 60) : 'экран',
    text:
      `снимок экрана посмотрела модель со зрением (сам снимок не сохранён). Её описание:\n${text}` +
      (titles ? `\nОткрытые окна сверху вниз: ${titles}.` : '') +
      '\nОтвечай по этому описанию как будто видишь сама, но не выдумывай деталей, которых в нём нет.',
  };
}

// ---------- звук компьютера ----------

const RATE = 16000;
const KEEP = 30 * RATE; // помним последние 30 секунд
let chunks = []; // { at: Date.now(), samples }
let kept = 0;

function feedAudio(samples) {
  chunks.push({ at: Date.now(), samples });
  kept += samples.length;
  while (chunks.length > 1 && kept - chunks[0].samples.length >= KEEP) kept -= chunks.shift().samples.length;
}

function resetAudio() {
  chunks = [];
  kept = 0;
}

// Звук за последние sec секунд, без кусков старше этого (пока Tasi говорила, звук не пишется).
function recentAudio(sec) {
  const since = Date.now() - sec * 1000;
  const parts = chunks.filter((c) => c.at >= since).map((c) => c.samples);
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const peak = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

// Что играет в системном плеере Windows (то же, что показывает всплывающая панель громкости).
const MEDIA_SCRIPT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(5000) | Out-Null; $t.Result }
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
foreach ($s in $mgr.GetSessions()) {
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $st = $s.GetPlaybackInfo().PlaybackStatus
  "$($s.SourceAppUserModelId)\`t$st\`t$($p.Artist)\`t$($p.Title)"
}
`;

async function nowPlaying() {
  if (!WIN) return [];
  try {
    const out = await pc.powershell(MEDIA_SCRIPT, 15000);
    return out
      .split(/\r?\n/)
      .map((l) => l.split('\t'))
      .filter((p) => p.length >= 4 && p[3].trim())
      .map(([app, status, artist, title]) => ({
        app: app.replace(/\.exe$/i, '').replace(/^.*[!\\]/, ''),
        playing: status === 'Playing',
        artist: artist.trim(),
        title: title.trim(),
      }));
  } catch (err) {
    console.warn('hear: media:', err?.message || err);
    return [];
  }
}

function mediaLine(list) {
  if (!list.length) return '';
  return list
    .slice(0, 3)
    .map((m) => `${m.playing ? 'играет' : 'на паузе'}: ${m.artist ? `${m.artist} — ` : ''}${m.title} (${m.app})`)
    .join('; ');
}

// Послушать, что играет. Возвращает { ok, text, show }.
async function listen(settings) {
  if (!settings.hearEnabled) return { ok: false, text: 'слышать звук компьютера выключено в настройках. Скажи, что включить можно на вкладке «ИИ» («Слышать звук компьютера»).' };
  // При постоянном слухе речь уже распознана: берём готовый текст за минуту, второй раз Whisper не гоняем.
  const always = hearing.isOn() ? hearing.recentText(60) : null;
  const [media, heard] = await Promise.all([
    nowPlaying(),
    always ? { silent: false, text: always } : hearRecent(25),
  ]);
  const playing = mediaLine(media);
  const parts = [
    playing ? `системный плеер Windows: ${playing}.` : 'системный плеер Windows ничего не сообщает.',
    heard.silent
      ? 'Из колонок последние полминуты почти ничего не слышно.'
      : heard.text
        ? `Распознанные слова из звука компьютера за последние ~25 секунд (распознавание автоматическое, в песнях и на чужом языке бывает неточным): «${heard.text}».`
        : 'Звук из колонок есть, но слов не разобрать: похоже на музыку без слов, игру или шум.',
    'Говори об этом как о том, что слышишь сама, но не выдумывай того, чего тут нет. Песню или видео можно коротко и к месту прокомментировать.',
  ];
  const show = media.find((m) => m.playing) || media[0];
  return { ok: true, show: show ? `${show.artist ? show.artist + ' — ' : ''}${show.title}`.slice(0, 60) : heard.silent ? 'тишина' : 'звук компьютера', text: parts.join('\n') };
}

async function hearRecent(sec) {
  const audio = recentAudio(sec);
  if (audio.length < RATE || peak(audio) < 0.01) return { silent: true, text: '' };
  try {
    return { silent: false, text: (await stt.transcribe(audio)).slice(0, 1200) };
  } catch (err) {
    console.warn('hear:', err?.message || err);
    return { silent: false, text: '' };
  }
}

// ---------- для постоянных глаз (src/senses/eyes.js), когда своей модели нет ----------

function cloudReady(settings) {
  return visionProvider(settings) === 'nvidia' ? Boolean(settings.nvidiaKey) : Boolean(settings.apiKey || process.env.ANTHROPIC_API_KEY);
}

// Короткое описание готового кадра облачной моделью.
function describeBrief(settings, img) {
  return describe(settings, toJpeg(img), visionPrompt('', settings, null, true));
}

// ---------- для «заговорить первым» ----------

// Короткая сводка того, что сейчас у пользователя на экране и в колонках. Пустая строка — смотреть не на что.
async function glance(settings) {
  const parts = [];
  if (settings.seeEnabled && settings.seenNow) {
    parts.push(`На экране: ${settings.seenNow}`); // постоянные глаза уже видят — второй снимок не нужен
  } else if (settings.seeEnabled) {
    try {
      const r = await look(settings, '');
      if (r.ok) parts.push(`На экране: ${r.text.replace(/^[^\n]*\n/, '').replace(/\nОтвечай[^\n]*$/, '')}`);
    } catch (err) {
      console.warn('glance see:', err?.message || err);
    }
  }
  if (settings.hearEnabled && settings.heardNow != null) {
    if (settings.heardNow) parts.push(`Звук компьютера: ${settings.heardNow}`); // постоянный слух уже всё распознал
  } else if (settings.hearEnabled) {
    const r = await listen(settings);
    if (r.ok && !/ничего не сообщает\.\nИз колонок последние полминуты почти ничего/.test(r.text)) {
      parts.push(`Звук компьютера: ${r.text.replace(/\nГовори[^\n]*$/, '')}`);
    }
  }
  return parts.join('\n');
}

// ---------- команды для модели ----------

const COMMANDS = {
  ЭКРАН: { label: 'Смотрю на экран', on: 'seeEnabled' },
  ЗВУК: { label: 'Слушаю звук компьютера', on: 'hearEnabled' },
};

function kinds(settings) {
  return Object.keys(COMMANDS).filter((k) => settings[COMMANDS[k].on]);
}

async function run({ kind, arg }, settings, signal) {
  try {
    return kind === 'ЭКРАН' ? await look(settings, arg, signal) : await listen(settings);
  } catch (err) {
    if (signal?.aborted) return { ok: false, text: 'прервано.' };
    return { ok: false, text: `не получилось: ${err?.message || err}. Скажи пользователю, что не вышло.` };
  }
}

function hint(settings) {
  const see = settings.seeEnabled
    ? '[[ЭКРАН]] или [[ЭКРАН: что именно интересует]] — посмотреть на экран пользователя (снимок посмотрит модель со зрением и опишет). ' +
      'Смотри, только когда об этом просят или без этого не ответить: «что у меня на экране», «глянь», «что за видео», «что тут написано», «помоги с этой ошибкой», «как тебе картинка». ' +
      'Если на экране банк, пароли или оплата, приложение снимок не сделает.'
    : 'Видеть экран пользователя ты сейчас не можешь: это выключено (включается на вкладке «ИИ», «Видеть экран»). Если просят посмотреть на экран, скажи об этом.';
  const hear = settings.hearEnabled
    ? '[[ЗВУК]] — послушать, что играет на компьютере: название из плеера Windows и распознанные слова за последние полминуты. ' +
      'Когда спрашивают, что играет, что за песня, о чём видео, что сказали в ролике. Это звук компьютера, а не микрофон и не твой голос.' +
      (settings.hearAlways ? ' Слушать постоянно включено: распознанная речь за последние минуты уже есть ниже, для неё команда не нужна.' : '')
    : 'Слышать звук компьютера (музыку, видео) ты сейчас не можешь: это выключено (вкладка «ИИ», «Слышать звук компьютера»).';
  return ['Глаза и уши.', see, hear, `Результат придёт сообщением, которое начинается со слов «${MARK}».`].join('\n');
}

module.exports = { COMMANDS, kinds, run, hint, glance, cloudReady, describeBrief, feedAudio, resetAudio, isPrivate, listWindows, nowPlaying };
