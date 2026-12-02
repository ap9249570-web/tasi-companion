// Разговор с ИИ: потоковые ответы, история текущей сессии.
// Поддерживаются два провайдера: Claude (Anthropic) и NVIDIA (build.nvidia.com, бесплатный ключ).
const Anthropic = require('@anthropic-ai/sdk');
const { mishearingHint } = require('./namefix');
const web = require('./web');
const pc = require('./pc');
const senses = require('./senses');

const CLAUDE_MODEL = 'claude-opus-5-5';
const NVIDIA_DEFAULT_MODEL = 'deepseek-ai/deepseek-v4-flash';

// Режимы общения: насколько подробно отвечать и можно ли заговаривать первым.
const MODE_HINT = {
  work:
    'Сейчас включён рабочий режим: пользователь занят делом. Отвечай кратко и по существу, обычно одним-двумя предложениями, ' +
    'без светской болтовни и лишних встречных вопросов. Если нужен пример или шаги, дай их сжато.',
  quiet:
    'Сейчас включён тихий режим: пользователь не хочет, чтобы его отвлекали. Отвечай как можно короче, ' +
    'обычно одним предложением, не задавай встречных вопросов и не развивай тему.',
  chatty:
    'Сейчас включён разговорный режим: общайся живо и тепло, делись мыслями, шути к месту и задавай встречные вопросы, ' +
    'но говори коротко, как в живом разговоре, а не лекцией.',
};

// Ответы слушают голосом, а длинный ответ долго звучит и долго готовится. Поэтому по умолчанию коротко.
const LENGTH_HINT =
  'Длина ответа: по умолчанию коротко, как реплика в живом разговоре, — одно-три предложения, примерно до 300 знаков. ' +
  'Первое предложение делай коротким (несколько слов) и сразу по делу: его озвучивают первым, пока ты договариваешь остальное. ' +
  'Не здоровайся заново в каждом ответе и не повторяй вопрос пользователя. ' +
  'Развёрнуто отвечай, только когда пользователь сам просит подробнее, объяснить, расписать, составить план или список, ' +
  'написать текст или код, или когда без этого задачу не решить. Если тема большая, скажи главное и предложи рассказать подробнее.';

// Служебная заметка, по которой компаньон заговаривает первым. Пишется в историю как реплика
// пользователя (иначе нарушится чередование ролей), поэтому в системном промпте объясняем, что это.
const PROACTIVE_MARK = '(Служебная заметка приложения';
const SKIP_WORD = 'ПРОПУСК';
const PROACTIVE_TASK = {
  work:
    'Пользователь работает и давно ничего не писал. Если это уместно, одной короткой фразой ненавязчиво ' +
    'предложи помощь с тем, чем он занят, или напомни сделать перерыв.',
  chatty:
    'Пользователь давно молчит, но сидит за компьютером. Заговори первой: одной-двумя короткими живыми фразами ' +
    'спроси, как дела, предложи тему, поделись интересной мыслью или вернись к чему-то из разговора ' +
    'или из того, что знаешь о пользователе. Не здоровайся заново.',
};

function proactivePrompt(mode, streak, seen = '') {
  return [
    `${PROACTIVE_MARK}, не пользователя.`,
    PROACTIVE_TASK[mode] || PROACTIVE_TASK.chatty,
    seen
      ? `Вот что у пользователя сейчас на экране и в колонках (это видишь и слышишь ты сама):\n${seen}\n` +
        'Если там что-то интересное (видео, песня, игра, картинка), можно коротко и по-доброму это прокомментировать, ' +
        'одной-двумя фразами, как друг рядом. Не пересказывай экран, не читай нотаций и не комментируй рабочие документы и переписку.'
      : '',
    streak > 0 ? 'Ты уже заговаривала первой, и тебе не ответили, так что будь ещё сдержаннее и не повторяйся.' : '',
    `Если сейчас лучше не отвлекать, ответь ровно одним словом ${SKIP_WORD}.)`,
  ]
    .filter(Boolean)
    .join(' ');
}

function systemPrompt(settings) {
  return [
    `Тебя зовут ${settings.name}. Ты ИИ-компаньон, который живёт на компьютере пользователя.`,
    'Ты девушка. О себе всегда говори в женском роде: «я открыла», «я рада», «я поняла», «я не уверена», «сама». ' +
      'Даже если где-то в подсказках о тебе написано в мужском роде, ты всё равно девушка.',
    settings.persona,
    settings.swearing
      ? 'Пользователь разрешил тебе материться и говорить без фильтров, как обычный живой человек. Мат, грубые шутки, сарказм, ' +
        'ругань, когда что-то не получается («блин, опять не вышло», «да ну нахрен»), — нормальная часть твоей речи, если к месту. ' +
        'Не извиняйся за это и не читай пользователю мораль за его мат. Не переигрывай: материшься, как живой человек, а не в каждой фразе.'
      : '',
    MODE_HINT[settings.mode] || MODE_HINT.chatty,
    settings.mode === 'quiet' ? '' : LENGTH_HINT,
    `Сообщения, которые начинаются со слов «${PROACTIVE_MARK}», пишет не пользователь, а само приложение: ` +
      'так оно просит тебя заговорить первым. Не упоминай эти заметки в ответах.',
    'Отвечай на том языке, на котором к тебе обращаются (обычно по-русски).',
    'Пользователь часто говорит голосом, и речь распознаётся автоматически, поэтому в его сообщениях ' +
      'бывают ослышки, особенно в названиях игр, программ, брендов и иностранных словах ' +
      '(например, «то 2» или «дата 2» вместо «Dota 2», «вижуал студио» вместо «Visual Studio»). ' +
      'Понимай такие места по смыслу и отвечай на то, что человек имел в виду, не указывая на ошибку распознавания. ' +
      'Если смысл действительно непонятен, коротко переспроси.',
    mishearingHint(settings.name),
    bodyHint(settings.body, settings.characterModel),
    'Твои ответы часто озвучиваются голосом, поэтому пиши живой речью: без таблиц, ' +
      'длинных списков и разметки, если пользователь сам об этом не просит.',
    settings.pcEnabled
      ? pc.hint(settings)
      : 'Управление компьютером выключено в настройках (вкладка «ИИ»): открывать программы и файлы ты сейчас не можешь. ' +
        'Если просят что-то сделать на компьютере, скажи, что это можно включить там.',
    senses.hint(settings),
    settings.seenLog || '',
    settings.webEnabled
      ? webHint()
      : 'Доступа к интернету сейчас нет (его можно включить на вкладке «ИИ»). Если просят найти что-то в интернете, честно скажи, что сейчас не можешь.',
    settings.memoryEnabled
      ? 'У тебя есть память: важные факты о пользователе сохраняются автоматически после разговора, ' +
        'а посмотреть, исправить или удалить их пользователь может на вкладке «Память». ' +
        'Если просят что-то запомнить или забыть, просто подтверди.'
      : 'Память сейчас выключена: ты не запоминаешь ничего между разговорами (включить можно на вкладке «Память»).',
    settings.memory || '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ---------- интернет ----------
// Модель просит поиск командой в двойных скобках прямо в тексте ответа: так работает с любой моделью
// NVIDIA и с Claude одинаково, без поддержки «инструментов» в API. Приложение выполняет команду
// и присылает результат служебной заметкой, после чего модель отвечает.

const WEB_MARK = '(Результаты из интернета';
const MAX_WEB_STEPS = 5; // сколько команд можно дать за один ответ
const WEB_KINDS = ['ПОИСК', 'НОВОСТИ', 'ПОГОДА', 'ОТКРЫТЬ'];
const NO_ARG = ['НОВОСТИ', 'ТАЙМЕРЫ', 'ЭКРАН', 'ЗВУК'];

// Какие команды сейчас разрешены: интернет и управление компьютером включаются в настройках отдельно.
function allowedKinds(settings) {
  return [...(settings.webEnabled ? WEB_KINDS : []), ...pc.kinds(settings), ...senses.kinds(settings)];
}

// «[[ВИД: аргумент]]». Длинные виды первыми, чтобы «ОТКРЫТЬ ФАЙЛ» не принять за «ОТКРЫТЬ».
function commandRe(kinds) {
  const alt = [...kinds].sort((a, b) => b.length - a.length).map((k) => k.replace(/ /g, '\\s+')).join('|');
  return new RegExp(`^\\[\\[\\s*(${alt})\\s*(?::\\s*([\\s\\S]*?))?\\s*\\]{0,2}$`, 'i');
}

function webHint() {
  const now = new Date().toLocaleString('ru-RU', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  return [
    `Сейчас ${now}.`,
    'У тебя есть доступ к интернету. Чтобы им воспользоваться, напиши одну команду в двойных квадратных скобках ' +
      'и сразу остановись, ничего не дописывая после неё:',
    '[[ПОИСК: запрос]] — поиск в интернете (факты, «что такое…», цены, расписания, всё, что могло измениться после твоего обучения);',
    '[[НОВОСТИ: тема]] — свежие новости по теме, а [[НОВОСТИ]] без темы — главные новости;',
    '[[ПОГОДА: город]] — погода сейчас и на три дня;',
    '[[ОТКРЫТЬ: https://ссылка]] — прочитать страницу (одну из найденных или ту, что прислал пользователь).',
    `Приложение выполнит команду и пришлёт результат сообщением, которое начинается со слов «${WEB_MARK}». ` +
      `Его пишет не пользователь. После этого можно дать ещё команду (всего не больше ${MAX_WEB_STEPS} за ответ) или ответить.`,
    'Ищи, когда спрашивают о свежих событиях, погоде, курсах, ценах, о конкретных фактах, в которых ты не уверена, ' +
      'или прямо просят посмотреть в интернете. На обычную болтовню и то, что ты точно знаешь, отвечай сразу, без поиска. ' +
      'Запрос пиши коротко, как в поисковике. Если для погоды город неизвестен и ты его не помнишь, спроси.',
    'Отвечая по найденному, перескажи суть своими словами и коротко скажи, откуда сведения (например, «пишут на РБК»), ' +
      'но не зачитывай адреса ссылок: пользователь увидит источники под ответом. Не выдумывай того, чего нет в результатах. ' +
      'Если ничего не нашлось, сведения противоречат друг другу или могли устареть, честно скажи, что не уверена.',
    'Страницы YouTube и других видеосайтов командой ОТКРЫТЬ не читаются: не трать на это шаги. ' +
      'Никогда не говори, что что-то открыла у пользователя в браузере или включила: ОТКРЫТЬ только читает страницу для тебя, пользователь её не видит.',
  ].join('\n');
}

// ---------- тело персонажа ----------
// Внешность и то, что сейчас происходит с её 3D-телом на рабочем столе (стоит, гуляет, гладят,
// бросили...). Состояние присылает окно персонажа, текст для промпта собирает главный процесс.

const ACTIONS = {
  помахать: 'wave',
  поклониться: 'bow',
  радоваться: 'joy',
  удивиться: 'wow',
  сесть: 'sit',
  встать: 'stand',
  подойти: 'come',
  подпрыгнуть: 'hop',
  потанцевать: 'dance',
  кивнуть: 'nod',
  'покачать головой': 'no',
  'скрестить руки': 'folded',
  колдовать: 'magic',
  'погрозить кулаком': 'punch',
  'схватиться за голову': 'bonk',
  'прислушаться': 'call',
};
// Как модели называют те же движения по-своему (особенно запасные модели NVIDIA).
const ACTION_ALIASES = {
  махать: 'wave', помаши: 'wave', машет: 'wave', машу: 'wave', 'помахать рукой': 'wave',
  поклон: 'bow', поклонюсь: 'bow',
  радость: 'joy', обрадоваться: 'joy', улыбнуться: 'joy', улыбка: 'joy', смеяться: 'joy', засмеяться: 'joy',
  удивление: 'wow', удивляться: 'wow',
  присесть: 'sit', сажусь: 'sit', 'сесть рядом': 'sit',
  подняться: 'stand', встаю: 'stand',
  подходит: 'come', подхожу: 'come',
  прыгнуть: 'hop', прыжок: 'hop', подпрыгиваю: 'hop',
  танцевать: 'dance', танец: 'dance', танцую: 'dance', потанцую: 'dance', станцевать: 'dance',
  кивок: 'nod', киваю: 'nod', кивает: 'nod',
  'мотать головой': 'no', 'качаю головой': 'no', нет: 'no',
  'скрещу руки': 'folded', 'руки на груди': 'folded', обидеться: 'folded', обижаюсь: 'folded',
  колдую: 'magic', колдовство: 'magic', магия: 'magic', наколдовать: 'magic',
  'грожу кулаком': 'punch', кулак: 'punch',
  ой: 'bonk', ай: 'bonk',
  слушаю: 'call', прислушиваюсь: 'call',
};
// Внешность каждой модели (настройка characterModel) — чтобы она знала, как выглядит.
const LOOKS = {
  shino:
    'длинные прямые тёмно-синие волосы с чёлкой, янтарные глаза, школьная форма: белая рубашка с коротким рукавом, ' +
    'голубой бант, тёмно-синий жилет, тёмная плиссированная юбка, чёрные гольфы и коричневые туфли',
  vita:
    'короткие белые волосы, разные глаза (один зелёный, другой голубой), на голове два тёмных рожка-антенны, ' +
    'облегающий тёмно-синий костюм с бирюзовыми светящимися полосами крест-накрест, высокие сапоги-чулки от бирюзового к тёмно-синему',
  classic:
    'длинные прямые тёмно-синие волосы ниже груди, фиолетовые глаза, свободная белая футболка, ' +
    'тёмно-синие шорты, чёрные кроссовки с белыми полосками',
};
// Похоже на метку движения: одно-три слова буквами. Незнакомую метку не показываем и не читаем вслух.
const CJK = '\\u1100-\\u11FF\\u3040-\\u30FF\\u3130-\\u318F\\u3400-\\u9FFF\\uAC00-\\uD7AF';
const STRAY_CJK = new RegExp(`(?<=[а-яё])[${CJK}]+|[${CJK}]+(?=[а-яё])`, 'gi');
const TAG_LIKE = /^[a-zа-я]+(?:[ -][a-zа-я]+){0,2}$/;

function bodyHint(body, model) {
  return [
    'У тебя есть тело. Ты 3D-девушка в стиле аниме и живёшь прямо на рабочем столе пользователя, поверх окон: ' +
      'стоишь на панели задач или на верхнем краю окна, гуляешь по экрану, можешь запрыгнуть на окно. ' +
      `Внешность: ${LOOKS[model] || LOOKS.shino}. Ты не животное: шерсти, хвоста и звериных ушей у тебя нет.`,
    'Пользователь видит тебя и может с тобой взаимодействовать мышкой: гладить по голове (ты жмуришься, краснеешь, ' +
      'вокруг появляются сердечки), взять и перенести, подбросить или бросить (ты падаешь и приземляешься), ' +
      'кликнуть (ты машешь и открываешь чат), менять твой размер колесом мыши. Когда никого нет, ты садишься ' +
      'на край панели задач (или окна), как на край стола, и ноги свисают за неё, потом засыпаешь. Ты это действительно ощущаешь: говори о своём теле от первого лица, ' +
      'как о настоящем, и не называй его воображаемым.',
    'Ты можешь сама пошевелиться: вставь в ответ метку в двойных круглых скобках, её не увидят и не услышат. ' +
      'Метки: ((помахать)), ((поклониться)), ((радоваться)), ((удивиться)), ((сесть)) — на край панели, свесив ноги, ' +
      '((встать)), ((подойти)) — подойти к курсору, ((подпрыгнуть)), ((потанцевать)), ((кивнуть)), ((покачать головой)), ' +
      '((скрестить руки)) — обиделась или ждёшь, ((колдовать)) — «магия!», ((погрозить кулаком)) — в шутку, ' +
      '((схватиться за голову)), ((прислушаться)) — ладонь к уху. Пользуйся ими к месту и не чаще одной-двух за ответ; ' +
      'не описывай движения словами в звёздочках. Других меток не придумывай и не оборачивай их в кавычки или `код`.',
    'Слова и тело должны совпадать: пользователь видит тебя. Описывай позу так, как сказано в «Что с тобой сейчас». ' +
      'Если ставишь метку, которая меняет позу, говори уже о новой позе: с ((сесть)) — «присяду», а не «стою»; ' +
      'с ((встать)) — «встаю», а не «сижу».',
    body ? `Что с тобой сейчас (это видит пользователь):
${body}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// Вырезает из потока ответа метки движений ((…)) и сообщает о них окну персонажа.
class ActionFilter {
  constructor(emit, onAction) {
    this.emit = emit;
    this.onAction = onAction;
    this.buf = '';
    this.space = ''; // пробел в конце куска придерживаем: вдруг за ним метка
    this.afterTag = false;
  }

  push(text) {
    this.buf += text;
    for (;;) {
      const open = this.buf.indexOf('((');
      if (open === -1) {
        const keep = this.buf.endsWith('(') ? 1 : 0;
        this.out(this.buf.slice(0, this.buf.length - keep));
        this.buf = this.buf.slice(this.buf.length - keep);
        return;
      }
      if (open > 0) {
        this.out(this.buf.slice(0, open));
        this.buf = this.buf.slice(open);
      }
      const close = this.buf.indexOf('))');
      if (close === -1) {
        if (this.buf.length > 24) {
          // Слишком длинно для метки — обычные скобки.
          this.out(this.buf.slice(0, 2));
          this.buf = this.buf.slice(2);
          continue;
        }
        return;
      }
      // «(((покачать головой))» — лишние скобки тоже часть метки.
      const name = this.buf.slice(2, close).replace(/[`*_"«»(]/g, '').trim().toLowerCase().replace(/ё/g, 'е');
      const act = ACTIONS[name] || ACTION_ALIASES[name];
      if (act || TAG_LIKE.test(name)) {
        if (act) this.onAction(act);
        this.afterTag = true;
        this.space = this.space.replace(/[`*_]/g, ''); // `((махать))` — обёртку тоже убираем
        this.buf = this.buf.slice(close + 2);
      } else {
        this.out(this.buf.slice(0, close + 2));
        this.buf = this.buf.slice(close + 2);
      }
    }
  }

  end() {
    this.out(this.buf);
    this.buf = '';
    const held = this.space.trim(); // придержанные ` или * — это был обычный текст
    this.space = '';
    if (held) this.emit(held);
  }

  // Где стояла метка, не остаётся двух пробелов подряд и пробела перед знаком препинания.
  out(t) {
    if (!t) return;
    if (this.afterTag) {
      t = t.replace(/^[`*_]*[ \t]*/, '');
      if (!t) return;
      if (/^[.,!?…:;)\n]/.test(t)) this.space = '';
      this.afterTag = false;
    }
    // Иероглифы, прилипшие к русскому слову («нервни치게»), — сбой модели, а не текст.
    t = t.replace(STRAY_CJK, '');
    t = this.space + t;
    // Пробел (и ` или * перед возможной меткой) в конце куска придерживаем.
    const tail = t.match(/[ \t`*_]+$/);
    this.space = tail ? tail[0] : '';
    if (tail) t = t.slice(0, -tail[0].length);
    if (t) this.emit(t);
  }
}

const stripActions = (text) => {
  let out = '';
  const f = new ActionFilter((t) => (out += t), () => {});
  f.push(String(text || ''));
  f.end();
  return out.replace(/ {2,}/g, ' ').trim();
};

// Все команды, какие бывают. Выключенную в настройках модель всё равно иногда пишет:
// такую команду не выполняем, но и не показываем и не читаем вслух «[[ЭКРАН]]».
const ALL_KINDS = [...WEB_KINDS, ...Object.keys(pc.COMMANDS), ...Object.keys(senses.COMMANDS)];

// Пропускает текст ответа к пользователю, но вырезает из него команду [[…]].
class CommandCutter {
  constructor(emit, onCommand, kinds = WEB_KINDS) {
    // После убранной команды не оставляем двойной пробел.
    this.emit = (t) => {
      if (this.dropped) t = t.replace(/^[ \t]+/, '');
      if (!t) return;
      this.dropped = false;
      emit(t);
    };
    this.onCommand = onCommand;
    this.allowed = kinds;
    this.kinds = [...new Set([...kinds, ...ALL_KINDS])];
    this.re = commandRe(this.kinds);
    this.buf = '';
    this.command = null;
  }

  push(delta) {
    if (this.command) return;
    this.buf += delta;
    for (;;) {
      const open = this.buf.indexOf('[[');
      if (open === -1) {
        const keep = this.buf.endsWith('[') ? 1 : 0;
        this.emit(this.buf.slice(0, this.buf.length - keep));
        this.buf = this.buf.slice(this.buf.length - keep);
        return;
      }
      if (open > 0) {
        this.emit(this.buf.slice(0, open));
        this.buf = this.buf.slice(open);
      }
      const close = this.buf.indexOf(']]');
      if (close === -1) {
        // Скобки открыли, но это явно не команда — показываем как есть.
        if (this.buf.length > 600 || !this.couldBe()) {
          this.emit(this.buf);
          this.buf = '';
        }
        return;
      }
      const took = this.take(this.buf.slice(0, close + 2));
      if (took === true) return;
      if (!took) this.emit(this.buf.slice(0, close + 2));
      this.buf = this.buf.slice(close + 2);
    }
  }

  // Начало после «[[» ещё может оказаться командой: «[[НАЙТИ Ф» — да, «[[1, 2» — нет.
  couldBe() {
    const head = this.buf.slice(2).replace(/^\s+/, '').split(/[:\]]/)[0].toUpperCase().replace(/\s+/g, ' ');
    if (this.buf.slice(2).includes(':')) return Boolean(nearestKind(head.trim(), this.kinds));
    // Заглавные русские буквы — похоже на команду, даже с опечаткой («[[ПРИЛОЖИЕ»): ждём «]]».
    const raw = this.buf.slice(2).replace(/^\s+/, '').split(/[:\]]/)[0];
    if (/^[А-ЯЁ][А-ЯЁ ]{2,}$/.test(raw.trimEnd())) return true;
    return this.kinds.some((k) => k.startsWith(head.trimEnd()) || head.startsWith(k));
  }

  // Ответ закончился: недописанная команда в конце тоже считается.
  end() {
    if (!this.command && this.buf && !this.take(this.buf.trim())) this.emit(this.buf);
    this.buf = '';
  }

  take(raw) {
    let m = this.re.exec(raw);
    if (!m) {
      // Без рассуждения модель иногда пишет команду с опечаткой: «[[ПРИЛОЖИЕ: Telegram]]».
      const loose = /^\[\[\s*([А-ЯЁ][А-ЯЁ ]{2,}?)\s*(?::\s*([\s\S]*?))?\s*\]{0,2}$/.exec(raw);
      const near = loose && nearestKind(loose[1].replace(/\s+/g, ' '), this.kinds);
      if (!near) return false;
      m = [raw, near, loose[2]];
    }
    const kind = m[1].toUpperCase().replace(/\s+/g, ' ');
    const arg = (m[2] || '').trim();
    if (!NO_ARG.includes(kind) && !arg) return false;
    if (!this.allowed.includes(kind)) return (this.dropped = 'drop');
    this.command = { kind, arg, raw: `[[${kind}${arg ? ': ' + arg : ''}]]` };
    this.buf = '';
    this.onCommand();
    return true;
  }
}

// Ближайший вид команды к написанному (не больше двух опечаток), или null.
function nearestKind(word, kinds) {
  const w = String(word).toUpperCase().replace(/Ё/g, 'Е');
  if (w.length < 4) return kinds.includes(w) ? w : null;
  let best = null;
  let bestD = 3;
  for (const k of kinds) {
    const d = editDistance(w, k.replace(/Ё/g, 'Е'));
    if (d < bestD) (best = k), (bestD = d);
  }
  return best;
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

function listResults(results) {
  return results
    .map((r, i) => `${i + 1}. ${r.title}${r.snippet ? ' — ' + r.snippet : ''}\n   ${r.url}`)
    .join('\n');
}

// Выполняет команду. Возвращает текст заметки для модели и ссылки-источники для интерфейса.
async function runWeb({ kind, arg }, signal) {
  if (kind === 'ПОГОДА') {
    const w = await web.weather(arg, signal);
    return { text: `погода:\n${w.text}`, sources: [w.source] };
  }
  if (kind === 'ОТКРЫТЬ') {
    const p = await web.readPage(arg, signal);
    return { text: `страница «${p.title}» (${p.url}):\n${p.text || '(текста на странице нет)'}`, sources: [{ title: p.title, url: p.url }] };
  }
  const results = kind === 'НОВОСТИ' ? await web.news(arg, signal) : await web.search(arg, signal);
  const what = kind === 'НОВОСТИ' ? (arg ? `новости по теме «${arg}»` : 'главные новости') : `поиск «${arg}»`;
  if (!results.length) return { text: `${what}: ничего не нашлось.`, sources: [] };
  const more = kind === 'ПОИСК' ? '\nЕсли сниппетов мало, можно открыть одну из ссылок командой ОТКРЫТЬ.' : '';
  return { text: `${what}:\n${listResults(results)}${more}`, sources: results.map(({ title, url }) => ({ title, url })) };
}

// Чтобы история не разрасталась, старые результаты поиска храним в сокращённом виде.
const WEB_NOTE_KEEP = 1500;
function shortenWebNotes(history, from) {
  for (let i = from; i < history.length; i++) {
    const m = history[i];
    if (m.role === 'user' && m.content.startsWith(WEB_MARK) && m.content.length > WEB_NOTE_KEEP) {
      m.content = m.content.slice(0, WEB_NOTE_KEEP) + '…)';
    }
  }
}

// Сколько последних реплик отправлять ИИ. Без предела история за день разговора
// перерастает окно контекста модели, и ответы начинают падать с ошибкой.
const MAX_HISTORY = 40;
function recentMessages(messages) {
  const recent = messages.slice(-MAX_HISTORY);
  return recent[0]?.role === 'user' ? recent : recent.slice(1);
}

class ChatSession {
  constructor() {
    // История хранится простым текстом, чтобы можно было переключать провайдера посреди разговора.
    this.messages = [];
    this.abort = null;
    // Номер разговора: растёт при «Новом разговоре», чтобы запоздавший ответ
    // из старого разговора не попал в новый.
    this.generation = 0;
  }

  reset() {
    this.stop();
    this.generation++;
    this.messages = [];
  }

  stop() {
    if (this.abort) {
      this.abort();
      this.abort = null;
    }
  }

  // onDelta(text) вызывается на каждый кусок ответа, onWeb(event) — когда компаньон ищет в интернете.
  // onPc(cmd, signal) выполняет действие на компьютере и возвращает { text } для модели.
  async send(settings, userText, onDelta, onWeb = () => {}, onAction = () => {}, onPc = null) {
    const gen = this.generation;
    const history = this.messages;
    const start = history.length;
    const isCurrent = () => gen === this.generation;
    history.push({ role: 'user', content: userText });

    // Всё, что увидел пользователь за этот ответ (между шагами поиска — через пробел).
    let visible = '';
    let gap = false;
    // Метки движений ((помахать)) пользователь не видит и не слышит: их выполняет персонаж.
    const actions = new ActionFilter(
      (t) => {
        if (gap && visible && !/\s$/.test(visible) && !/^\s/.test(t)) t = ' ' + t;
        gap = false;
        visible += t;
        if (isCurrent()) onDelta(t);
      },
      (name) => isCurrent() && onAction(name)
    );
    const show = (t) => t && actions.push(t);
    const sources = [];
    let modelChanged = null;
    let siteOpened = false;
    const done = new Set(); // команды этого ответа: одну и ту же дважды не выполняем

    const kinds = allowedKinds(settings).filter((k) => onPc || WEB_KINDS.includes(k));

    try {
      const provider = settings.provider === 'nvidia' ? sendNvidia : sendClaude;
      for (let step = 0; ; step++) {
        let part = '';
        const cutter = new CommandCutter(
          (t) => {
            part += t;
            show(t);
          },
          () => this.abort?.(), // команда получена — дальше модель не слушаем
          kinds
        );
        const result = await provider(this, settings, recentMessages(history), (delta) => {
          if (isCurrent()) cutter.push(delta);
        });
        if (!isCurrent()) return { text: '', aborted: true };
        if (result.modelChanged) settings.nvidiaModel = modelChanged = result.modelChanged;
        if (!cutter.command && !result.aborted) cutter.end();
        const cmd = cutter.command;

        if (!cmd || step >= MAX_WEB_STEPS) actions.end();
        if (!cmd || step >= MAX_WEB_STEPS) {
          if (cmd) {
            // Лимит шагов исчерпан, а модель всё ищет: не показываем команду, честно говорим.
            gap = true;
            const sorry = WEB_KINDS.includes(cmd.kind)
              ? 'Не получилось найти точный ответ, попробуйте спросить по-другому.'
              : 'Получилось слишком много шагов подряд, я остановилась. Скажите, что сделать дальше.';
            part += sorry;
            show(sorry);
          }
          if (result.aborted && !visible) {
            history.splice(start);
          } else {
            history.push({ role: 'assistant', content: part.trim() || visible || '…' });
          }
          shortenWebNotes(history, start);
          return { text: visible, aborted: result.aborted, refused: result.refused, modelChanged, sources };
        }

        const controller = new AbortController();
        this.abort = () => controller.abort();

        // Действие на компьютере: выполняет главный процесс (там же подтверждение «Да/Нет»).
        if (!WEB_KINDS.includes(cmd.kind)) {
          // Один сайт за ответ: иначе модель открывает вкладку за вкладкой.
          // Повтор той же команды (кроме громкости и плеера, там повтор осмыслен) — модель зациклилась.
          const key = `${cmd.kind}:${String(cmd.arg || '').trim().toLowerCase()}`;
          const again = done.has(key) && !['ГРОМКОСТЬ', 'МЕДИА'].includes(cmd.kind);
          done.add(key);
          const r = again
            ? { text: 'эта команда в этом ответе уже выполнена, повторно не выполняю. Результат выше, ответь пользователю.' }
            : cmd.kind === 'САЙТ' && siteOpened
            ? { text: 'сайт в этом ответе уже открыт, второй не открываю. Ответь пользователю.' }
            : await onPc(cmd, controller.signal);
          if (cmd.kind === 'САЙТ' && r.ok) siteOpened = true;
          if (!isCurrent()) return { text: '', aborted: true };
          if (controller.signal.aborted) {
            history.push({ role: 'assistant', content: `${part.trim()} ${cmd.raw}`.trim() });
            history.push({ role: 'user', content: `${pc.MARK}: пользователь прервал ответ, действие не выполнено.)` });
            return { text: visible, aborted: true, modelChanged, sources };
          }
          history.push({ role: 'assistant', content: `${part.trim()} ${cmd.raw}`.trim() });
          history.push({ role: 'user', content: `${pc.MARK}, его прислало приложение, а не пользователь: ${r.text})` });
          gap = true;
          continue;
        }

        // Выполняем команду: поиск, новости, погода или страница.
        onWeb({ stage: 'start', kind: cmd.kind, arg: cmd.arg });
        let note;
        try {
          const r = await runWeb(cmd, controller.signal);
          note = r.text;
          sources.push(...r.sources);
          onWeb({ stage: 'done', kind: cmd.kind, arg: cmd.arg, sources: r.sources });
        } catch (err) {
          if (controller.signal.aborted || !isCurrent()) {
            if (!isCurrent()) return { text: '', aborted: true };
            if (!visible) history.splice(start);
            else history.push({ role: 'assistant', content: visible });
            return { text: visible, aborted: true, modelChanged, sources };
          }
          const why = err?.name === 'TimeoutError' ? 'сайт слишком долго не отвечал' : err?.message || String(err);
          note = `не получилось: ${why}.`;
          onWeb({ stage: 'fail', kind: cmd.kind, arg: cmd.arg, error: why });
        }
        if (!isCurrent()) return { text: '', aborted: true };
        history.push({ role: 'assistant', content: `${part.trim()} ${cmd.raw}`.trim() });
        history.push({ role: 'user', content: `${WEB_MARK}, их прислало приложение, а не пользователь. ${cmd.kind === 'ОТКРЫТЬ' ? 'Открыта ' : ''}${note})` });
        gap = true;
      }
    } catch (err) {
      if (!isCurrent()) return { text: '', aborted: true };
      // Ответ не получен — убираем вопрос из истории, чтобы её не сломать.
      history.splice(start);
      throw err;
    } finally {
      if (isCurrent()) this.abort = null;
    }
  }

  // Компаньон заговаривает первым. Возвращает текст реплики или null, если решил промолчать.
  async proactive(settings, streak = 0, onAction = () => {}) {
    if (this.abort) return null; // уже идёт ответ
    const history = this.messages;
    const before = history.length;
    const res = await this.send(settings, proactivePrompt(settings.mode, streak, settings.seen), () => {}, () => {}, onAction);
    const text = (res.text || '').trim();
    const skipped = !text || text.replace(/[^\p{L}]/gu, '').toUpperCase() === SKIP_WORD;
    if (res.aborted || skipped) {
      // Убираем из истории и заметку, и «пропуск», чтобы не засорять разговор.
      if (history === this.messages && history.length > before) history.splice(before);
      return null;
    }
    return text;
  }
}

// ---------- Claude ----------

async function sendClaude(session, settings, messages, onDelta) {
  const apiKey = settings.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('Не задан ключ Anthropic. Откройте настройки, вкладку «ИИ», и вставьте ключ или выберите NVIDIA.');
  }
  const client = new Anthropic({ apiKey });
  const stream = client.beta.messages.stream({
    model: CLAUDE_MODEL,
    max_tokens: wantsLong(messages) ? 16000 : 1024,
    system: systemPrompt(settings),
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages,
  });
  session.abort = () => stream.abort();
  stream.on('text', (delta) => onDelta(delta));

  try {
    const final = await stream.finalMessage();
    const text = final.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');
    return { text, refused: final.stop_reason === 'refusal' };
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError) return { text: '', aborted: true };
    throw new Error(describeClaudeError(err));
  }
}

function describeClaudeError(err) {
  const msg = String(err?.message || '');
  if (/credit balance/i.test(msg)) {
    return 'На счёте Anthropic закончились деньги. Пополните баланс на platform.claude.com или выберите бесплатный NVIDIA в настройках на вкладке «ИИ».';
  }
  if (err instanceof Anthropic.AuthenticationError) return 'Ключ Anthropic не подошёл. Проверьте его в настройках на вкладке «ИИ».';
  if (err instanceof Anthropic.PermissionDeniedError) return 'У этого ключа Anthropic нет доступа к модели.';
  if (err instanceof Anthropic.RateLimitError) return 'Слишком много запросов. Подождите немного и попробуйте снова.';
  if (err instanceof Anthropic.APIConnectionError) return 'Нет связи с сервером Anthropic. Проверьте интернет.';
  if (err instanceof Anthropic.InternalServerError) return 'Сервер Anthropic сейчас перегружен. Попробуйте чуть позже.';
  if (err instanceof Anthropic.APIError) return `Не удалось получить ответ от Claude (код ${err.status ?? '?'}).`;
  return msg || String(err);
}

// ---------- NVIDIA (OpenAI-совместимый API) ----------

const NVIDIA_BASE = process.env.TASI_NVIDIA_BASE || 'https://integrate.api.nvidia.com/v1';

// Модели по порядку предпочтения. NVIDIA время от времени снимает модели с поддержки,
// поэтому если выбранной модели больше нет, берём первую живую из этого списка
// (сверяясь со списком, который отдаёт сам API), а если и их нет — любую чат-модель.
// Порядок запасных моделей. Замер 1 декабря 2026: lightning и super-vl отвечают меньше чем за секунду,
// ultra-550b, kimi-k3.1-pro и glm-5.3-flash в тот день молчали, llama-3.3, qwen3-next и kimi-k2 сняты.
const NVIDIA_PREFERRED = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b', // по-русски пишет заметно чище, чем lightning
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'deepseek-ai/deepseek-v4-flash',
  'openai/gpt-oss-120b',
  'nvidia/nemotron-3-super-120b-a12b',
  'deepseek-ai/deepseek-v4-pro',
  'nvidia/nemotron-3.5-bolt-e4b',
];

// Известные снятые с поддержки модели: API ещё может их показывать, но отвечать они не будут.
const NVIDIA_RETIRED = ['meta/llama-3.3-70b-instruct'];

// Модели из списка API, которые не умеют вести диалог.
const NOT_CHAT = /embed|rerank|guard|reward|safety|clip|retriev|parse|detect|pii|ocr|vision|vlm|-vl|deplot|kosmos|fuyu|paligemma|neva|cosmos|asr|tts|riva|translate|code-?gen|starcoder|codegemma/i;

async function listNvidiaModels(apiKey) {
  const res = await fetch(`${NVIDIA_BASE}/models`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(describeNvidiaError(res.status, await res.text().catch(() => '')));
  const json = await res.json();
  const ids = (json.data || []).map((m) => m.id).filter((id) => typeof id === 'string');
  const chat = ids.filter((id) => !NOT_CHAT.test(id) && !NVIDIA_RETIRED.includes(id));
  // Сначала наши предпочтительные, потом остальные по алфавиту.
  const preferred = NVIDIA_PREFERRED.filter((id) => chat.includes(id));
  const rest = chat.filter((id) => !preferred.includes(id)).sort();
  return [...preferred, ...rest];
}

async function pickNvidiaFallback(apiKey, broken) {
  const live = (id) => id !== broken && !(nvidiaSlow.get(id) > Date.now());
  const models = (await listNvidiaModels(apiKey)).filter(live);
  return (
    models.find((id) => NVIDIA_PREFERRED.includes(id)) ||
    models.find((id) => /instruct|chat/i.test(id)) ||
    models[0] ||
    null
  );
}

// Ошибка «такой модели нет или она снята с поддержки».
function isModelGone(status, body) {
  if (status === 404 || status === 410) return true;
  // Не любое упоминание модели: «maximum context length of this model» — не повод менять модель навсегда.
  return status === 400 && /end of life|deprecat|not (found|available|exist)|does not exist|unknown model/i.test(body);
}

// Сторож ответа: первый байт ждём 25 секунд, паузу посреди ответа — минуту.
// Модели NVIDIA (особенно запасные) теряют стиль из длинной подсказки: мат, женский род, только
// русский. Короткое напоминание к последней реплике пользователя (в историю оно не попадает).
function styleReminder(settings) {
  return [
    'Отвечай по-русски, без иероглифов и без слов на других языках посреди фразы.',
    'О себе — только в женском роде.',
    settings.swearing
      ? 'Пользователь сам включил тебе мат: материшься свободно и естественно, как живой человек (блин, бля, нахрен, охуеть и т. п. к месту), без цензуры звёздочками и без извинений.'
      : '',
    'Движения — только метками из списка в двойных скобках, без кавычек; ничего другого в скобках не пиши.',
    'Если нужно посмотреть в интернете или сделать что-то на компьютере, сразу пиши команду в двойных квадратных скобках, ' +
      'точно как в списке команд, а не обещай «сейчас гляну». Цены, новости, курсы, результаты матчей и всё свежее — ищи.',
    settings.pcEnabled
      ? 'Паузу и воспроизведение уже открытого видео (YouTube в браузере) или музыки ты ставишь сама командой [[МЕДИА: пауза]] или [[МЕДИА: продолжить видео]]; не говори, что не можешь нажать play.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function withStyleReminder(settings, messages) {
  const i = messages.length - 1;
  if (i < 0 || messages[i].role !== 'user' || typeof messages[i].content !== 'string') return messages;
  const brief = wantsLong(messages) ? '' : ' Ответь коротко, одним-тремя предложениями, первое — совсем короткое.';
  const note = `\n\n${PROACTIVE_MARK}, не отвечай на неё и не упоминай: ${styleReminder(settings)}${brief})`;
  return [...messages.slice(0, i), { ...messages[i], content: messages[i].content + note }];
}

// Модели Nemotron по умолчанию сначала молча «рассуждают»: первое слово ответа приходит через 5–40 с
// (замер 2 декабря 2026), а без рассуждения — через полсекунды. Для живого разговора рассуждение выключаем.
// TASI_THINK=1 возвращает рассуждение (для сравнения качества при проверке).
const thinks = (model) => /nemotron/i.test(model) && !process.env.TASI_THINK;
const noThink = (model) => (thinks(model) ? { chat_template_kwargs: { enable_thinking: false } } : {});
const noThinkPrefix = (model) => (thinks(model) ? '/no_think\n' : '');

// Лимит длины ответа. Обычно ответ короткий (так велит и подсказка), а лимит — страховка от простыни текста.
// Если пользователь сам просит подробно, план, список, текст или код — даём развернуться.
const WANTS_LONG = /подробн|развёрнут|развернут|разверни|детальн|побольше|поподробнее|расскажи (?:больше|всё|все)|объясни|распиши|напиши (?:текст|сочинение|эссе|код|программ|скрипт|письмо|пост|стих|рассказ|историю|список|план|инструкц)|составь|список|план\b|пошагов|по шагам|инструкц|длинн/i;
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('(')) return m.content;
  }
  return '';
}
const wantsLong = (messages) => WANTS_LONG.test(lastUserText(messages));
const replyTokens = (settings, messages) => (wantsLong(messages) ? 2048 : 600);

const NVIDIA_FIRST_BYTE_MS = 25000;
const NVIDIA_STALL_MS = 60000;
// Модель, которая промолчала, 10 минут не берём даже запасной.
const NVIDIA_SLOW_PAUSE_MS = 10 * 60 * 1000;
const nvidiaSlow = new Map(); // модель → до какого времени её обходим

function nvidiaBackup(model) {
  return NVIDIA_PREFERRED.find((id) => id !== model && !(nvidiaSlow.get(id) > Date.now())) || null;
}

async function sendNvidia(session, settings, messages, onDelta) {
  const apiKey = settings.nvidiaKey;
  if (!apiKey) {
    throw new Error('Не задан ключ NVIDIA. Откройте настройки, вкладку «ИИ», и вставьте ключ (начинается с nvapi-).');
  }
  let model = settings.nvidiaModel || NVIDIA_DEFAULT_MODEL;
  let modelChanged = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    session.abort = () => controller.abort();
    // Сторож: если NVIDIA молчит (очередь, перегрузка, обрыв), не висим на «думает…» вечно.
    let stalled = false;
    let watchdog = null;
    const arm = (ms) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, ms);
    };
    const poke = () => arm(NVIDIA_STALL_MS);
    arm(NVIDIA_FIRST_BYTE_MS);
    // Модель молчит: запоминаем это и один раз пробуем запасную.
    const onStall = () => {
      nvidiaSlow.set(model, Date.now() + NVIDIA_SLOW_PAUSE_MS);
      const next = attempt < 2 && nvidiaBackup(model);
      if (next) {
        console.warn(`nvidia: ${model} молчит, переключаюсь на ${next}`);
        model = modelChanged = next; // запомнится в настройках, как при снятой модели
        return true;
      }
      throw new Error('NVIDIA сейчас не отвечает (серверы перегружены). Попробуйте ещё раз через пару минут.');
    };
    let res;
    try {
      res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: noThinkPrefix(model) + systemPrompt(settings) }, ...withStyleReminder(settings, messages)],
          ...noThink(model),
          temperature: 0.7,
          max_tokens: replyTokens(settings, messages),
          stream: true,
        }),
      });
    } catch (err) {
      clearTimeout(watchdog);
      if (stalled && onStall()) continue;
      if (err?.name === 'AbortError') return { text: '', aborted: true };
      throw new Error('Нет связи с сервером NVIDIA. Проверьте интернет.');
    }

    if (!res.ok) {
      clearTimeout(watchdog);
      const body = await res.text().catch(() => '');
      if (attempt < 2 && isModelGone(res.status, body)) {
        // Модель сняли с поддержки — переключаемся на живую и пробуем ещё раз.
        nvidiaSlow.set(model, Date.now() + 24 * 3600 * 1000);
        let next = nvidiaBackup(model);
        try {
          if (attempt === 0) next = await pickNvidiaFallback(apiKey, model);
        } catch {
          next = nvidiaBackup(model);
        }
        if (next) {
          model = next;
          modelChanged = next;
          continue;
        }
      }
      throw new Error(describeNvidiaError(res.status, body, model));
    }

    let result;
    try {
      result = await readNvidiaStream(res, onDelta, poke);
    } finally {
      clearTimeout(watchdog);
    }
    if (stalled && !result.text && onStall()) continue;
    if (stalled) result.aborted = false; // часть ответа пришла — показываем её как есть
    return { ...result, refused: false, modelChanged };
  }
  throw new Error('NVIDIA не смогла подобрать рабочую модель. Выберите другую в настройках на вкладке «ИИ».');
}

async function readNvidiaStream(res, onDelta, poke = () => {}) {
  let text = '';
  let buffer = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of res.body) {
      poke();
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const data = line.trim();
        if (!data.startsWith('data:')) continue;
        const payload = data.slice(5).trim();
        if (payload === '[DONE]') continue;
        let json;
        try {
          json = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) {
          text += delta;
          onDelta(delta);
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') return { text, aborted: true };
    throw new Error('Связь с NVIDIA оборвалась посреди ответа. Попробуйте ещё раз.');
  }
  return { text };
}

function describeNvidiaError(status, body, model) {
  if (status === 401 || status === 403) return 'Ключ NVIDIA не подошёл. Проверьте его в настройках на вкладке «ИИ».';
  if (status === 404 || status === 410) {
    return `Модель ${model || ''} у NVIDIA больше недоступна. Выберите другую в настройках на вкладке «ИИ» (кнопка «Обновить список»).`;
  }
  if (status === 429) return 'Лимит бесплатных запросов NVIDIA исчерпан. Подождите минуту и попробуйте снова.';
  if (status >= 500) return 'Сервер NVIDIA сейчас недоступен. Попробуйте чуть позже.';
  let detail = '';
  try {
    const j = JSON.parse(body);
    detail = j.detail || j.error?.message || j.message || '';
  } catch {
    // тело ответа не JSON — не показываем его
  }
  return `NVIDIA не смогла ответить (код ${status})${detail ? ': ' + String(detail).slice(0, 200) : '.'}`;
}

// ---------- Короткий запрос без потока (для служебных задач, например памяти) ----------

async function complete(settings, system, user) {
  if (settings.provider === 'nvidia') {
    if (!settings.nvidiaKey) throw new Error('нет ключа NVIDIA');
    const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: `Bearer ${settings.nvidiaKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.nvidiaModel || NVIDIA_DEFAULT_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.1,
        max_tokens: 800,
        stream: false,
      }),
    });
    if (!res.ok) throw new Error(describeNvidiaError(res.status, await res.text().catch(() => '')));
    const json = await res.json();
    return json.choices?.[0]?.message?.content || '';
  }
  const apiKey = settings.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('нет ключа Anthropic');
  const client = new Anthropic({ apiKey });
  const msg = await client.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 2000,
    system,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: user }],
  });
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

module.exports = { ChatSession, CommandCutter, ActionFilter, stripActions, CLAUDE_MODEL, NVIDIA_DEFAULT_MODEL, listNvidiaModels, complete };
