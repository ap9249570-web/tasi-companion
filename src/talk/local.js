// Своя модель на компьютере: Llama и близкие открытые модели через Ollama (без интернета и ключей).
// Каталог упорядочен от самых мощных к самым слабым. Для каждой модели прикидываем, потянет ли её
// этот компьютер: целиком в видеопамяти — быстро, частично в обычной памяти — медленно, иначе — нет.
// Скачиваем только ту модель, которую пользователь выбрал и попросил скачать.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OLLAMA = process.env.TASI_OLLAMA || 'http://127.0.0.1:11434';
const GB = 1e9; // размеры моделей — как их пишет Ollama (десятичные ГБ)
const GIB = 1024 ** 3; // память компьютера — как её показывает Windows

// Размеры — сколько скачивается (по реестру Ollama, декабрь 2026). ru: насколько хорошо говорит по-русски (1–3).
const CATALOG = [
  // Семейство Llama (Meta)
  { id: 'llama4:maverick', family: 'llama', name: 'Llama 4 Maverick (400B)', size: 244.8, ru: 2, note: 'самая мощная Llama, для серверов' },
  { id: 'llama3.1:405b', family: 'llama', name: 'Llama 3.1 405B', size: 243.1, ru: 2, note: 'огромная, для серверов' },
  { id: 'llama4:scout', family: 'llama', name: 'Llama 4 Scout (109B)', size: 67.4, ru: 2, note: 'нужна мощная рабочая станция' },
  { id: 'llama3.3:70b', family: 'llama', name: 'Llama 3.3 70B', size: 42.5, ru: 2, note: 'лучшая из «средних» Llama' },
  { id: 'llama3.1:70b', family: 'llama', name: 'Llama 3.1 70B', size: 42.5, ru: 2, note: '' },
  { id: 'llama3.2-vision:11b', family: 'llama', name: 'Llama 3.2 Vision 11B', size: 7.8, ru: 1, note: 'понимает и картинки' },
  { id: 'llama3.1:8b', family: 'llama', name: 'Llama 3.1 8B', size: 4.9, ru: 2, note: 'лучшая Llama для домашнего ПК' },
  { id: 'dolphin3:8b', family: 'llama', name: 'Dolphin 3 (Llama 3.1 8B)', size: 4.9, ru: 2, note: 'Llama без цензуры' },
  { id: 'llama3:8b', family: 'llama', name: 'Llama 3 8B', size: 4.7, ru: 1, note: 'прошлое поколение' },
  { id: 'llama3.2:3b', family: 'llama', name: 'Llama 3.2 3B', size: 2.0, ru: 1, note: 'лёгкая, по-русски слабовата' },
  { id: 'llama3.2:1b', family: 'llama', name: 'Llama 3.2 1B', size: 1.3, ru: 1, note: 'самая лёгкая, по-русски плохо' },
  // Близкие открытые модели: того же класса, но заметно лучше говорят по-русски
  { id: 'qwen3.6:35b', family: 'open', name: 'Qwen 3.6 35B', size: 22.6, ru: 3, note: '' },
  { id: 'gemma4:26b', family: 'open', name: 'Gemma 4 26B', size: 18.7, ru: 3, note: '' },
  { id: 'qwen3.6:27b', family: 'open', name: 'Qwen 3.6 27B', size: 17.8, ru: 3, note: '' },
  { id: 'mistral-small3.2:24b', family: 'open', name: 'Mistral Small 3.2 24B', size: 15.2, ru: 3, note: '' },
  { id: 'gemma4:12b', family: 'open', name: 'Gemma 4 12B', size: 8.0, ru: 3, note: 'чуть больше видеопамяти 8 ГБ' },
  { id: 'qwen3.5:9b', family: 'open', name: 'Qwen 3.5 9B', size: 6.6, ru: 3, note: 'умная и быстрая' },
  { id: 'gemma4:e4b', family: 'open', name: 'Gemma 4 E4B', size: 6.6, ru: 3, note: 'хорошо по-русски' },
  { id: 'qwen3:8b', family: 'open', name: 'Qwen 3 8B', size: 5.2, ru: 2, note: '' },
  { id: 'gemma4:e2b', family: 'open', name: 'Gemma 4 E2B', size: 4.6, ru: 2, note: '' },
  { id: 'gemma3:4b', family: 'open', name: 'Gemma 3 4B', size: 3.4, ru: 2, note: 'ею же смотрят «глаза»', eyes: true },
  { id: 'qwen3.5:4b', family: 'open', name: 'Qwen 3.5 4B', size: 3.3, ru: 2, note: '' },
  { id: 'qwen3.5:2b', family: 'open', name: 'Qwen 3.5 2B', size: 2.7, ru: 1, note: 'для слабых компьютеров' },
];

// ---------- железо ----------

let hw = null;
function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, out) => resolve(err ? '' : String(out)));
  });
}

// Видеокарта и память. Видеопамять NVIDIA точно знает nvidia-smi; у остальных карт считаем,
// что модель пойдёт на процессоре (так Ollama и сделает, если нет CUDA/ROCm).
async function hardware() {
  if (hw) return hw;
  const ram = os.totalmem() / GIB;
  let gpu = '';
  let vram = 0;
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  const line = smi.split(/\r?\n/).find((l) => l.includes(','));
  if (line) {
    const [name, mib] = line.split(',').map((s) => s.trim());
    gpu = name;
    vram = (Number(mib) * 1024 * 1024) / GIB;
  }
  hw = { gpu, vram: Math.round(vram * 10) / 10, ram: Math.round(ram * 10) / 10, cpu: os.cpus()[0]?.model?.trim() || '' };
  return hw;
}

// fast — целиком в видеопамяти (с запасом на контекст), slow — часть в обычной памяти,
// no — не поместится. Обычной памяти отдаём меньше половины: остальное занято Windows, браузером и самой Таси.
function fit(sizeGb, h) {
  const need = sizeGb + 1.3; // контекст разговора и служебные буферы
  if (h.vram && need <= h.vram) return 'fast';
  if (need <= h.vram + h.ram * 0.45) return 'slow';
  return 'no';
}

// ---------- Ollama ----------

function ollamaExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Ollama', 'ollama.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

async function alive() {
  try {
    const res = await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// Ollama установлена, но не запущена — запускаем сервер сами (тихо, без окна).
let starting = null;
async function ensureRunning() {
  if (await alive()) return true;
  if (!starting) {
    starting = (async () => {
      const exe = ollamaExe();
      if (!exe) return false;
      try {
        // Без detached: такой сервер остаётся без консоли, и каждый его служебный процесс
        // (llama-server, проверка видеокарты) открывал своё окно — оно мигало на экране.
        // С windowsHide у сервера скрытая консоль, её наследуют все его процессы.
        // Цена: сервер закрывается вместе с Tasi, при следующем запуске она поднимет его снова.
        spawn(exe, ['serve'], { stdio: 'ignore', windowsHide: true }).unref();
      } catch {
        return false;
      }
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (await alive()) return true;
      }
      return false;
    })().finally(() => {
      starting = null;
    });
  }
  return starting;
}

function notRunningError() {
  return new Error(
    ollamaExe()
      ? 'Не получилось запустить Ollama. Запустите её из меню «Пуск» и попробуйте ещё раз.'
      : 'Для своей модели нужна бесплатная программа Ollama (ollama.com). Установите её и выберите модель на вкладке «ИИ».'
  );
}

async function installed() {
  const res = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`Ollama ответила кодом ${res.status}`);
  return ((await res.json()).models || []).map((m) => m.name);
}

// Ollama пишет «llama3.1:8b», а без тега — «…:latest».
const sameModel = (a, b) => a === b || a === `${b}:latest` || b === `${a}:latest`;
const isInstalled = (list, id) => list.some((n) => sameModel(n, id));

// Каталог для вкладки «ИИ»: что потянет компьютер и что уже скачано.
async function catalog() {
  const h = await hardware();
  const running = await ensureRunning();
  let have = [];
  if (running) have = await installed().catch(() => []);
  const models = CATALOG.map((m) => ({ ...m, fit: fit(m.size, h), installed: isInstalled(have, m.id) }));
  // Рекомендуем самую мощную из тех, что пойдут быстро: среди Llama и среди остальных.
  for (const family of ['llama', 'open']) {
    const best = models.find((m) => m.family === family && m.fit === 'fast' && m.ru >= 2);
    if (best) best.recommended = true;
  }
  return { hardware: h, ollama: running ? 'running' : ollamaExe() ? 'stopped' : 'missing', models };
}

// ---------- скачивание и удаление ----------

const pulls = new Map(); // модель → AbortController

async function pull(id, onProgress) {
  if (!CATALOG.some((m) => m.id === id)) throw new Error('Такой модели нет в списке.');
  if (pulls.has(id)) throw new Error('Эта модель уже скачивается.');
  if (!(await ensureRunning())) throw notRunningError();
  const controller = new AbortController();
  pulls.set(id, controller);
  try {
    const res = await fetch(`${OLLAMA}/api/pull`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: id, stream: true }),
    });
    if (!res.ok) throw new Error(`Ollama не смогла начать скачивание (код ${res.status}).`);
    // Модель качается слоями: считаем общий прогресс по всем слоям.
    const layers = new Map();
    let last = 0;
    for await (const j of ndjson(res)) {
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      if (j.digest && j.total) layers.set(j.digest, { total: j.total, done: j.completed || 0 });
      let total = 0;
      let done = 0;
      for (const l of layers.values()) {
        total += l.total;
        done += l.done;
      }
      if (Date.now() - last > 300 || j.status === 'success') {
        last = Date.now();
        onProgress({ id, status: j.status || '', total, done });
      }
    }
    return { ok: true };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, cancelled: true };
    if (err?.message?.startsWith('Ollama')) throw err;
    throw new Error(`Скачивание прервалось: ${err?.message || err}. Можно нажать «Скачать» ещё раз — продолжится с того же места.`);
  } finally {
    pulls.delete(id);
  }
}

function cancelPull(id) {
  pulls.get(id)?.abort();
}

async function remove(id) {
  if (!CATALOG.some((m) => m.id === id)) throw new Error('Такой модели нет в списке.');
  if (!(await ensureRunning())) throw notRunningError();
  const res = await fetch(`${OLLAMA}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: id }),
  });
  if (!res.ok && res.status !== 404) throw new Error(`Ollama не смогла удалить модель (код ${res.status}).`);
  return { ok: true };
}

// ---------- разговор ----------

async function* ndjson(res) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line);
      } catch {
        // неполная или служебная строка
      }
    }
  }
  if (buffer.trim()) {
    try {
      yield JSON.parse(buffer);
    } catch {
      // хвост без конца строки
    }
  }
}

// Умеет ли модель «рассуждать» (Qwen 3, Gemma 4…): таким выключаем рассуждение, иначе первое слово
// ответа приходит через десятки секунд. Моделям без рассуждения think:false не передаём — Ollama ругается.
const thinkCache = new Map();
async function canThink(model) {
  if (thinkCache.has(model)) return thinkCache.get(model);
  let yes = false;
  try {
    const res = await fetch(`${OLLAMA}/api/show`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    if (res.ok) yes = ((await res.json()).capabilities || []).includes('thinking');
  } catch {
    // не узнали — считаем, что не умеет
  }
  thinkCache.set(model, yes);
  return yes;
}

const KEEP_ALIVE = '30m'; // модель остаётся в видеопамяти полчаса после ответа: следующий ответ без загрузки
const NUM_CTX = 8192; // длина контекста: подсказка Таси большая, стандартных 4096 не хватает

async function chatBody(model, messages, extra = {}) {
  return {
    model,
    messages,
    keep_alive: KEEP_ALIVE,
    ...((await canThink(model)) ? { think: false } : {}),
    ...extra,
    options: { num_ctx: NUM_CTX, ...(extra.options || {}) },
  };
}

function checkModel(settings) {
  const model = settings.localModel;
  if (!model) throw new Error('Не выбрана своя модель. Откройте вкладку «ИИ» и выберите модель (и скачайте её).');
  return model;
}

async function notInstalledError(model) {
  const have = await installed().catch(() => null);
  if (have && !isInstalled(have, model)) {
    return new Error(`Модель ${model} ещё не скачана. Откройте вкладку «ИИ» и нажмите «Скачать».`);
  }
  return null;
}

// Первый кусок ответа ждём дольше, чем у облака: большая модель сперва загружается с диска в видеокарту.
const FIRST_BYTE_MS = 180000;
const STALL_MS = 60000;

// Потоковый ответ: onDelta на каждый кусок текста. Возвращает { text, aborted }.
async function stream(session, settings, system, messages, maxTokens, onDelta) {
  const model = checkModel(settings);
  if (!(await ensureRunning())) throw notRunningError();
  const controller = new AbortController();
  session.abort = () => controller.abort();
  let stalled = false;
  let watchdog = null;
  const arm = (ms) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, ms);
  };
  arm(FIRST_BYTE_MS);
  let text = '';
  try {
    const res = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        await chatBody(model, [{ role: 'system', content: system }, ...messages], {
          stream: true,
          options: { temperature: 0.7, num_predict: maxTokens },
        })
      ),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 404) throw (await notInstalledError(model)) || new Error(`Модель ${model} не найдена в Ollama.`);
      let detail = '';
      try {
        detail = JSON.parse(body).error || '';
      } catch {
        // не JSON
      }
      if (/memory|CUDA|out of/i.test(detail)) {
        throw new Error(`Модели ${model} не хватает памяти компьютера. Выберите модель поменьше на вкладке «ИИ».`);
      }
      throw new Error(`Своя модель не смогла ответить (код ${res.status})${detail ? ': ' + String(detail).slice(0, 200) : '.'}`);
    }
    for await (const j of ndjson(res)) {
      arm(STALL_MS);
      if (j.error) throw new Error(`Своя модель: ${j.error}`);
      const delta = j.message?.content;
      if (delta) {
        text += delta;
        onDelta(delta);
      }
    }
    return { text };
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      if (stalled && !text) throw new Error('Своя модель слишком долго не отвечает. Возможно, она великовата для этого компьютера.');
      return { text, aborted: !stalled };
    }
    if (err?.message?.startsWith('Сво') || err?.message?.startsWith('Модел')) throw err;
    throw new Error(`Связь с Ollama оборвалась: ${err?.message || err}`);
  } finally {
    clearTimeout(watchdog);
  }
}

// Короткий запрос без потока (память и другие служебные задачи).
async function complete(settings, system, user) {
  const model = checkModel(settings);
  if (!(await ensureRunning())) throw notRunningError();
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(180000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      await chatBody(
        model,
        [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        { stream: false, options: { temperature: 0.1, num_predict: 800 } }
      )
    ),
  });
  if (!res.ok) throw (await notInstalledError(model)) || new Error(`Ollama ответила кодом ${res.status}`);
  return (await res.json()).message?.content || '';
}

// Пока человек говорит, заранее загружаем модель в видеокарту (запрос без текста только загружает её).
// Не чаще раза в 20 с: Ollama и так держит модель KEEP_ALIVE.
let warmedAt = 0;
async function warm(settings) {
  const model = settings.localModel;
  if (!model || Date.now() - warmedAt < 20000) return;
  warmedAt = Date.now();
  if (!(await alive())) return;
  fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    signal: AbortSignal.timeout(120000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: KEEP_ALIVE, options: { num_ctx: NUM_CTX } }),
  }).catch(() => {});
}

module.exports = { CATALOG, catalog, hardware, fit, pull, cancelPull, remove, stream, complete, warm, ensureRunning, ollamaExe };
