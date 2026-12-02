// Настройки компаньона: хранятся в папке данных приложения (userData/settings.json).
// Ключи API шифруются средствами ОС (safeStorage), если это доступно.
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  name: 'Таси',
  persona:
    'Ты дружелюбная и внимательная девушка-компаньон. Говоришь просто и тепло, без канцелярита. ' +
    'Помогаешь с учёбой и повседневными делами. Если не уверена в ответе, честно говоришь об этом.',
  mode: 'chatty', // work (рабочий) | quiet (тихий) | chatty (разговорный)
  initiative: 'rare', // off | rare | normal | often — как часто заговаривать первым
  swearing: false, // можно ли ей материться и говорить без фильтров (вкладка «Персонаж»)
  autoSpeak: true,
  speechRate: 1.0,
  voice: 'neural:irina', // neural:<id> — нейросетевой голос, иначе имя голоса Windows
  fishVoice: '', // id голоса из библиотеки Fish Audio (для голоса neural:fish)
  fishVoiceTitle: '',
  provider: '', // claude | nvidia; пусто — выбрать автоматически по сохранённому ключу
  nvidiaModel: 'deepseek-ai/deepseek-v4-flash',
  webEnabled: true, // доступ к интернету: поиск, новости, погода, чтение страниц
  pcEnabled: true, // управление компьютером: программы, сайты, таймеры, громкость, окна (только белый список)
  pcFiles: true, // доступ к файлам: поиск, открытие и удаление (в корзину, с подтверждением) в папках пользователя
  seeEnabled: false, // видеть экран: снимок по просьбе уходит в модель со зрением, не сохраняется
  seeAlways: false, // постоянные глаза: события окон + своя модель зрения (Ollama) каждые несколько секунд
  eyesInGames: false, // смотреть и в полноэкранных играх (иначе пауза, чтобы не отнимать видеокарту)
  eyesModel: '', // модель Ollama; пусто — первая подходящая из скачанных
  hearEnabled: false, // слышать звук компьютера: последние 30 с в памяти, распознаётся локально
  hearAlways: false, // постоянный слух: речь из колонок всё время распознаётся локально, текст 15 мин в памяти
  senseComments: false, // в разговорном режиме иногда самой комментировать экран и звук
  memoryEnabled: true, // запоминать важное о пользователе между разговорами
  alwaysListen: false, // микрофон всегда включён, отвечать, когда зовут по имени
  convoSeconds: 60, // беседа без имени после обращения: сколько секунд тишины до её конца (0 — без беседы)
  characterEnabled: true, // 3D-персонаж на рабочем столе
  characterModel: 'shino', // внешность: shino | vita | classic (src/character/MODEL-LICENSE.md)
  characterWalk: true, // гуляет по экрану сама
  characterWindows: true, // залезает на активное окно, прячется в полноэкранных играх и видео
  githubAlerts: false, // (для автора проекта) звук и фраза, когда на GitHub появился новый PR (Клод закончил работу) или PR влили
  characterHeight: 400, // высота окна персонажа в пикселях (200–720)
};

const OLD_PERSONA =
  'Ты дружелюбный и внимательный компаньон. Говоришь просто и тепло, без канцелярита. ' +
  'Помогаешь с учёбой и повседневными делами. Если не уверен в ответе, честно говоришь об этом.';

const RETIRED_NVIDIA_MODELS = ['meta/llama-3.3-70b-instruct'];

// Секретные поля: в файле хранятся как <имя>Enc (зашифровано) или <имя>Plain.
const SECRETS = ['apiKey', 'nvidiaKey', 'fishKey'];

function filePath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readRaw() {
  try {
    return JSON.parse(fs.readFileSync(filePath(), 'utf8'));
  } catch {
    return {};
  }
}

function decrypt(raw, name) {
  const enc = raw[`${name}Enc`];
  if (enc && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return '';
    }
  }
  return raw[`${name}Plain`] || '';
}

function load() {
  const raw = readRaw();
  const rest = { ...raw };
  const secrets = {};
  for (const name of SECRETS) {
    delete rest[`${name}Enc`];
    delete rest[`${name}Plain`];
    secrets[name] = decrypt(raw, name);
  }
  const s = { ...DEFAULTS, ...rest, ...secrets };
  // Раньше вместо режимов была «разговорчивость»: короткие ответы соответствуют рабочему режиму.
  if (!rest.mode && rest.talkativeness === 'short') s.mode = 'work';
  delete s.talkativeness;
  // Старая личность по умолчанию была в мужском роде: заменяем, если пользователь её не менял.
  if (s.persona === OLD_PERSONA) s.persona = DEFAULTS.persona;
  if (!['work', 'quiet', 'chatty'].includes(s.mode)) s.mode = DEFAULTS.mode;
  if (!['off', 'rare', 'normal', 'often'].includes(s.initiative)) s.initiative = DEFAULTS.initiative;
  if (![0, 30, 60, 120, 300].includes(s.convoSeconds)) s.convoSeconds = DEFAULTS.convoSeconds;
  // Раньше размер выбирали из трёх вариантов.
  if (!rest.characterHeight && rest.characterSize) s.characterHeight = { s: 300, m: 400, l: 520 }[rest.characterSize] || 400;
  delete s.characterSize;
  s.characterHeight = Math.round(Math.min(720, Math.max(200, Number(s.characterHeight) || DEFAULTS.characterHeight)));
  // Без ключа Claude по умолчанию NVIDIA: приветствие советует именно её бесплатный ключ.
  if (!s.provider) s.provider = s.apiKey || process.env.ANTHROPIC_API_KEY ? 'claude' : 'nvidia';
  // Модели, которые NVIDIA сняла с поддержки, заменяем на модель по умолчанию.
  if (RETIRED_NVIDIA_MODELS.includes(s.nvidiaModel)) s.nvidiaModel = DEFAULTS.nvidiaModel;
  return s;
}

function save(next) {
  const raw = readRaw();
  const merged = { ...load(), ...next };
  const out = {};
  for (const [k, v] of Object.entries(merged)) {
    if (!SECRETS.includes(k)) out[k] = v;
  }
  for (const name of SECRETS) {
    if (next[name]) {
      if (safeStorage.isEncryptionAvailable()) {
        out[`${name}Enc`] = safeStorage.encryptString(next[name]).toString('base64');
      } else {
        out[`${name}Plain`] = next[name];
      }
    } else {
      // Ключ не меняли: сохраняем его как было, даже если сейчас его не удалось расшифровать.
      if (raw[`${name}Enc`]) out[`${name}Enc`] = raw[`${name}Enc`];
      if (raw[`${name}Plain`]) out[`${name}Plain`] = raw[`${name}Plain`];
    }
  }
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(out, null, 2), 'utf8');
  return load();
}

// Для интерфейса: сами ключи наружу не отдаём, только факт их наличия.
function publicView(s) {
  const { apiKey, nvidiaKey, fishKey, ...rest } = s;
  const hasApiKey = Boolean(apiKey || process.env.ANTHROPIC_API_KEY);
  const hasNvidiaKey = Boolean(nvidiaKey);
  return {
    ...rest,
    hasApiKey,
    hasNvidiaKey,
    hasFishKey: Boolean(fishKey),
    ready: s.provider === 'nvidia' ? hasNvidiaKey : hasApiKey,
    // Для проверки инициативы без долгого ожидания: TASI_INITIATIVE_SECONDS=20 npm start.
    // Здесь, а не в settings:get, чтобы значение не терялось после сохранения настроек.
    initiativeSeconds: Number(process.env.TASI_INITIATIVE_SECONDS) || 0,
  };
}

module.exports = { load, save, publicView, DEFAULTS };
