// Настройки компаньона: хранятся в папке данных приложения (userData/settings.json).
// Ключи API шифруются средствами ОС (safeStorage), если это доступно.
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  name: 'Тасси',
  prevName: '', // прежнее имя после переименования: чтобы она понимала старые реплики в истории
  nameChosen: false, // имя выбрал сам пользователь (тогда имя по умолчанию его не заменяет)
  persona:
    'Ты дружелюбная и внимательная девушка-компаньон. Говоришь просто и тепло, без канцелярита. ' +
    'Помогаешь с учёбой и повседневными делами. Если не уверена в ответе, честно говоришь об этом.',
  mode: 'chatty', // work (рабочий) | quiet (тихий) | chatty (разговорный)
  initiative: 'rare', // off | rare | normal | often — как часто заговаривать первым
  swearing: false, // можно ли ей материться и говорить без фильтров (вкладка «Персонаж»)
  userGender: '', // m | f — пол пользователя, понятый по его словам («я понял»); пусто — неизвестно
  autoSpeak: true,
  speechRate: 1.0,
  lang: 'ru', // язык разговора: ru | uk | auto (оба: отвечает на том языке, на котором к ней обратились)
  voice: 'neural:irina', // neural:<id> — нейросетевой голос, иначе имя голоса Windows (для русской речи)
  voiceUk: 'neural:uk-tetiana', // голос для украинской речи, так же
  fishVoice: '', // id голоса из библиотеки Fish Audio (для голоса neural:fish)
  fishVoiceTitle: '',
  provider: '', // claude | nvidia | local; пусто — выбрать автоматически по сохранённому ключу
  nvidiaModel: 'deepseek-ai/deepseek-v4-flash',
  localModel: '', // своя модель в Ollama (provider local), например llama3.1:8b — src/talk/local.js
  webEnabled: true, // доступ к интернету: поиск, новости, погода, чтение страниц
  pcEnabled: true, // управление компьютером: программы, сайты, таймеры, громкость, окна (только белый список)
  pcFiles: true, // доступ к файлам: поиск и разрешённые действия в папках пользователя
  // «Хозяйничать на компьютере» (src/pc/pcplay.js, src/pc/focus.js): всё выключено, пока пользователь сам не включит.
  pcControl: false, // главный выключатель: без него ни одно действие ниже не выполняется
  pcOpen: false, // открывать файлы и папки, показывать их в Проводнике
  pcMinimize: false, // сворачивать окно, когда отвлёкся (строгий режим)
  pcCloseTab: false, // закрывать вкладку браузера (Ctrl+W)
  pcCloseWindow: false, // закрывать окна и браузер (мягко, как крестиком; не браузер — только после «да»)
  pcMove: false, // перемещать и переименовывать файлы и папки
  pcOrganize: false, // раскладывать файлы в папке по типам (сначала план и «да»)
  pcMkdir: false, // создавать папки
  pcDelete: false, // удалять файлы в корзину (каждый раз с «Да»)
  pcStrict: false, // строгий режим: следит за отвлечениями, когда договорились заняться делом
  seeEnabled: false, // видеть экран: снимок по просьбе уходит в модель со зрением, не сохраняется
  seeAlways: false, // постоянные глаза: события окон + своя модель зрения (Ollama) каждые несколько секунд
  eyesInGames: false, // смотреть и в полноэкранных играх (иначе пауза, чтобы не отнимать видеокарту)
  eyesModel: '', // модель Ollama; пусто — первая подходящая из скачанных
  hearEnabled: false, // слышать звук компьютера: последние 30 с в памяти, распознаётся локально
  hearAlways: false, // постоянный слух: речь из колонок всё время распознаётся локально, текст 15 мин в памяти
  senseComments: false, // в разговорном режиме иногда самой комментировать экран и звук
  watchTogether: true, // смотреть вместе: при постоянных глазах или слухе отзывается о видео, которое вы смотрите (src/senses/together.js)
  memoryEnabled: true, // запоминать важное о пользователе между разговорами
  alwaysListen: false, // микрофон всегда включён, отвечать, когда зовут по имени
  bargeIn: true, // можно перебить голосом: начал говорить — она замолкает и слушает (src/renderer/renderer.js, barge)
  backchannel: true, // изредка «угу»/«понимаю» в паузах, пока человек говорит (src/voice/listen.js, backchannel)
  convoSeconds: 60, // беседа без имени после обращения: сколько секунд тишины до её конца (0 — без беседы)
  characterEnabled: true, // 3D-персонаж на рабочем столе
  characterModel: 'shino', // внешность: shino | vita | neko | neko2 | classic (src/character/MODEL-LICENSE.md)
  characterWalk: true, // гуляет по экрану сама
  innerLife: true, // своё настроение и желания: сама решает, чего хочет (src/core/life.js)
  deskPlay: true, // иногда играет со значками рабочего стола и кладёт их на место (src/pc/desk.js)
  characterWindows: true, // залезает на активное окно, прячется в полноэкранных играх и видео
  githubAlerts: false, // звук и фраза, когда на GitHub появился новый PR (Клод закончил работу) или PR влили
  characterHeight: 400, // высота окна персонажа в пикселях (200–720)
};

const OLD_PERSONA =
  'Ты дружелюбный и внимательный компаньон. Говоришь просто и тепло, без канцелярита. ' +
  'Помогаешь с учёбой и повседневными делами. Если не уверен в ответе, честно говоришь об этом.';

const OLD_NAMES = ['Таси'];

// Имя: без лишних пробелов и кавычек, не длиннее 40 знаков; пустое — имя по умолчанию.
function cleanName(name) {
  const n = String(name || '')
    .replace(/[«»"“”„'`<>[\]{}()*_#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return n || DEFAULTS.name;
}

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
  // Имя по умолчанию было «Таси», теперь «Тасси». Сохранённое старое имя по умолчанию заменяем,
  // а имя, которое пользователь выбрал сам (даже то же «Таси»), не трогаем.
  s.name = cleanName(s.name);
  if (!s.nameChosen && OLD_NAMES.includes(s.name)) {
    s.prevName = s.prevName || s.name;
    s.name = DEFAULTS.name;
  }
  if (!['work', 'quiet', 'chatty'].includes(s.mode)) s.mode = DEFAULTS.mode;
  if (!['ru', 'uk', 'auto'].includes(s.lang)) s.lang = DEFAULTS.lang;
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
  const current = load();
  next = { ...next };
  // Новое имя (из настроек или из разговора): запоминаем прежнее, чтобы она понимала старые реплики.
  if ('name' in next) {
    next.name = cleanName(next.name);
    if (next.name !== current.name) {
      next.prevName = current.name;
      next.nameChosen = true;
    }
  }
  const merged = { ...current, ...next };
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
    ready: s.provider === 'nvidia' ? hasNvidiaKey : s.provider === 'local' ? Boolean(s.localModel) : hasApiKey,
    // Для проверки инициативы без долгого ожидания: TASI_INITIATIVE_SECONDS=20 npm start.
    // Здесь, а не в settings:get, чтобы значение не терялось после сохранения настроек.
    initiativeSeconds: Number(process.env.TASI_INITIATIVE_SECONDS) || 0,
  };
}

module.exports = { load, save, publicView, cleanName, DEFAULTS };
