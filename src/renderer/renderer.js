// Интерфейс чата: текст, голосовой ввод, озвучка ответов с субтитрами.
const $ = (id) => document.getElementById(id);
const log = $('log');
const input = $('input');
const micBtn = $('micBtn');
const sendBtn = $('sendBtn');
const statusEl = $('status');
const avatar = $('avatar');
const bubble = $('bubble');

let settings = null;
const CTL_KEYS = ['pcControl', 'pcOpen', 'pcMinimize', 'pcCloseTab', 'pcCloseWindow', 'pcMove', 'pcOrganize', 'pcMkdir', 'pcStrict', 'pcDelete'];
let busy = false;
let currentBotEl = null;

// ---------- статус и сообщения ----------

function setStatus(text) {
  $('statusText').textContent = text;
  // Цвет точки рядом со статусом: слушает / занят / ошибка / готов.
  statusEl.dataset.state = text.startsWith('слушаю') ? 'listen'
    : text === 'ошибка' ? 'error'
    : text.endsWith('…') ? 'busy'
    : 'ready';
}

// Иконки — SVG из набора в index.html; меняем, на какую ссылается кнопка.
function setIcon(btn, name) {
  btn.querySelector('use').setAttribute('href', '#i-' + name);
}

// В компактном режиме вместо истории виден «пузырь» с последней репликой.
function showBubble(text, isErr = false) {
  bubble.textContent = text;
  bubble.classList.toggle('err', isErr);
  bubble.scrollTop = bubble.scrollHeight;
}

function addMessage(kind, text) {
  if (kind.startsWith('bot')) showBubble(text);
  if (kind === 'err') showBubble(text, true);
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

function setBusy(v) {
  busy = v;
  syncSendBtn();
}

// Пока висит карточка «Да / Нет», ↑ отправляет ответ, как и Enter (см. sendLocked).
function syncSendBtn() {
  sendBtn.disabled = sendLocked(busy, !!confirmCard.pending);
}

// ---------- озвучка (TTS) ----------

// Озвучка: нейросетевые голоса (синтез в главном процессе) или системный голос Windows.
// Голос выбирается в настройках: "neural:<id>" — нейросетевой, иначе — имя системного голоса.
let neuralVoices = [];

// Язык речи (настройка «Язык разговора»): украинский режим — всегда украинский голос, русский — русский,
// «оба» — по последнему тексту, где язык виден по буквам (і, ї, є, ґ — украинский; ы, э, ъ, ё — русский).
// Фраза без таких букв («Так, добре.») говорится голосом того же языка, что и прошлая.
let speechLangNow = 'ru';
function speechLang(text = '') {
  const l = settings?.lang;
  if (l === 'uk') return 'uk';
  if (l !== 'auto') return 'ru';
  if (/[іїєґ]/i.test(text)) speechLangNow = 'uk';
  else if (/[ыэъё]/i.test(text)) speechLangNow = 'ru';
  return speechLangNow;
}
const voiceSetting = (lang) => (lang === 'uk' ? settings?.voiceUk : settings?.voice) || '';

const audioCtx = new AudioContext();
// Вся озвучка идёт через ttsBus. С него же снимаем громкость того, что она сейчас говорит:
// это образец для защиты от эха при перебивании (barge ниже) — свой голос из колонок не должен её перебить.
const ttsBus = audioCtx.createGain();
ttsBus.connect(audioCtx.destination);
const ttsTap = audioCtx.createAnalyser();
ttsTap.fftSize = 2048; // ~43 мс звука при 48 кГц — больше, чем шаг микрофона (32 мс)
ttsBus.connect(ttsTap);

const tts = {
  queue: [], // фразы в порядке произнесения: { text, audio: Promise<AudioBuffer|null>, owner }
  pending: '',
  speaking: false,
  generation: 0,
  source: null,
  sources: new Set(), // куски потоковой озвучки, которые звучат или ждут своей очереди
  streams: new Map(), // номер запроса → поток, который ещё приходит
  synths: new Set(), // номера запросов обычного синтеза, которые ещё идут
  reqSeq: 0,
  // Что уже сказано вслух (для перебивания): законченные фразы и та, что звучит сейчас.
  // owner — чей это текст: номер ответа (send) или 'proactive'; у таймера, оповещений и проб голоса — null.
  said: [],
  current: null, // { item, kind: 'buffer'|'stream'|'system', t0, dur, chars }
  held: false, // перебили: звук остановлен, очередь ждёт, чем кончится проверка (barge)
  startedAt: 0, // когда после тишины зазвучала первая фраза (performance.now())

  neuralId(text = '') {
    const v = voiceSetting(speechLang(text));
    if (!v.startsWith('neural:')) return null;
    const id = v.slice(7);
    return neuralVoices.some((n) => n.id === id) ? id : null;
  },

  systemVoice(text = '') {
    const lang = speechLang(text);
    const voices = speechSynthesis.getVoices();
    return (
      voices.find((v) => v.name === voiceSetting(lang)) ||
      voices.find((v) => v.lang?.toLowerCase().startsWith(lang)) ||
      null
    );
  },

  // Принимает текст по кускам и озвучивает целыми предложениями, не дожидаясь конца ответа.
  feed(delta, force = false, owner = null) {
    if (!settings?.autoSpeak && !force) return;
    this.pending += delta;
    this.pendingOwner = owner;
    const re = /[^.!?…\n]*[.!?…\n]+["»)]?\s+/g;
    let m;
    let last = 0;
    while ((m = re.exec(this.pending))) {
      this.enqueue(m[0], owner);
      last = re.lastIndex;
    }
    this.pending = this.pending.slice(last);
    // Самое начало ответа, а первое предложение длинное: не ждём его конца, озвучиваем часть до запятой.
    // Так первый звук раньше, а интонация на запятой почти не страдает.
    if (!this.speaking && !this.held && !this.queue.length && this.pending.length > 70) {
      const cut = this.pending.slice(25).search(/[,;:—–]\s/);
      if (cut !== -1) {
        const at = 25 + cut + 2;
        this.enqueue(this.pending.slice(0, at), owner);
        this.pending = this.pending.slice(at);
      }
    }
  },

  flush() {
    if (this.pending.trim()) this.enqueue(this.pending, this.pendingOwner);
    this.pending = '';
  },

  enqueue(text, owner = null) {
    // Вслух не читаем разметку, метки движений, эмодзи и случайные иероглифы (запасные модели
    // иногда вставляют корейские или китайские буквы посреди слова: голос на них ломается).
    const t = text
      .replace(/\(\([^()]{0,40}\)\)/g, ' ')
      .replace(/[*_#`>~|]+/g, '')
      .replace(/[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]+/g, '')
      .replace(/\p{Extended_Pictographic}\uFE0F?/gu, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(t)) return;
    const id = this.neuralId(t);
    // Синтез следующей фразы начинается сразу, пока звучит текущая. Fish Audio — потоком.
    const audio = !id ? null : id === 'fish' ? this.stream(t, id) : this.synth(t, id);
    this.queue.push({ text: t, audio, owner });
    if (!this.speaking && !this.held) this.next();
  },

  // Озвучка потоком: куски звука копятся в st.bufs, пока до фразы не дошла очередь.
  // В st.all — все пришедшие куски: если её перебили, а проверка показала, что зря, фразу повторяем с начала.
  stream(text, id) {
    const st = { stream: true, reqId: ++this.reqSeq, bufs: [], all: [], got: false, done: false, failed: false, listener: null };
    this.streams.set(st.reqId, st);
    window.tasi.speakStream(st.reqId, text, id, Number(settings?.speechRate) || 1);
    return st;
  },

  async onChunk(reqId, msg) {
    const st = this.streams.get(reqId);
    if (!st) return;
    if (msg.done) this.streams.delete(reqId);
    try {
      // Кусок потока, или целый звук: из кэша, запасной голос Ирина (samples) или Светлана (mp3).
      if (msg.samples?.length) {
        const buf = audioCtx.createBuffer(1, msg.samples.length, msg.sampleRate);
        buf.copyToChannel(msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples), 0);
        st.bufs.push(buf);
        st.all.push(buf);
      }
      if (msg.mp3) {
        const buf = await audioCtx.decodeAudioData(new Uint8Array(msg.mp3).slice().buffer);
        st.bufs.push(buf);
        st.all.push(buf);
      }
    } catch {
      // не разобрали — если звука так и не будет, скажем системным голосом
    }
    if (st.bufs.length) st.got = true;
    if (msg.done) {
      if (msg.warning) setStatus(msg.warning);
      st.failed = !st.got;
      st.done = true;
    }
    st.listener?.();
  },

  async synth(text, id) {
    const reqId = ++this.reqSeq;
    this.synths.add(reqId);
    try {
      const { samples, sampleRate, mp3, warning, cancelled } = await window.tasi.speak(text, id, Number(settings?.speechRate) || 1, reqId);
      if (cancelled) return null;
      if (warning) setStatus(warning);
      if (mp3) return await audioCtx.decodeAudioData(new Uint8Array(mp3).slice().buffer);
      const buf = audioCtx.createBuffer(1, samples.length, sampleRate);
      buf.copyToChannel(samples instanceof Float32Array ? samples : new Float32Array(samples), 0);
      return buf;
    } catch {
      return null; // не вышло — скажем системным голосом
    } finally {
      this.synths.delete(reqId);
    }
  },

  async next() {
    if (this.current) this.said.push({ owner: this.current.item.owner, text: this.current.item.text });
    this.current = null;
    if (this.held) return;
    const item = this.queue.shift();
    if (!item) {
      this.speaking = false;
      avatar.classList.remove('speaking');
      listen.spoke();
      return;
    }
    const gen = this.generation;
    if (!this.speaking) this.startedAt = performance.now();
    this.speaking = true;
    avatar.classList.add('speaking');
    this.current = { item, kind: 'wait', t0: null, dur: 0, chars: 0 };
    if (item.audio?.stream) return this.playStream(item.audio, item.text);
    const buf = item.audio ? await item.audio : null;
    if (gen !== this.generation) return; // озвучку остановили, пока шёл синтез
    if (buf) this.playBuffer(buf, item.text);
    else this.speakSystem(item.text);
  },

  // Играет куски потока встык по мере прихода. Губы для каждого куска включаем, когда он зазвучит.
  playStream(st, text) {
    const gen = this.generation;
    const delay = (audioCtx.baseLatency || 0) + (audioCtx.outputLatency || 0);
    let at = 0; // когда кончится последний поставленный кусок (время audioCtx)
    let playing = 0;
    let first = true;
    let finished = false;
    const cur = this.current;
    cur.kind = 'stream';
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const finish = () => {
      if (finished || gen !== this.generation) return;
      finished = true;
      st.listener = null;
      if (st.failed) this.speakSystem(text);
      else this.next();
    };
    const pump = () => {
      if (gen !== this.generation) return;
      while (st.bufs.length) {
        const buf = st.bufs.shift();
        const start = Math.max(audioCtx.currentTime + 0.03, at);
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(ttsBus);
        src.start(start);
        if (cur.t0 == null) cur.t0 = start;
        cur.dur += buf.duration;
        at = start + buf.duration;
        playing++;
        this.sources.add(src);
        const track = { ...window.lipsync.lipTrack(buf), delay, emotion: first ? emotionOf(text) : '' };
        first = false;
        setTimeout(() => gen === this.generation && window.tasi.character.say(track), Math.max(0, (start - audioCtx.currentTime) * 1000));
        src.onended = () => {
          this.sources.delete(src);
          playing--;
          if (st.done && !playing && !st.bufs.length) finish();
        };
      }
      if (st.done && !playing) finish();
    };
    st.listener = pump;
    pump();
  },

  playBuffer(buf, text) {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    // Дорожку губ сдвигаем на задержку звуковой карты, чтобы рот двигался ровно со звуком.
    const delay = (audioCtx.baseLatency || 0) + (audioCtx.outputLatency || 0);
    window.tasi.character.say({ ...window.lipsync.lipTrack(buf), delay, emotion: emotionOf(text) });
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(ttsBus);
    if (this.current) Object.assign(this.current, { kind: 'buffer', t0: audioCtx.currentTime, dur: buf.duration });
    src.onended = () => {
      if (this.source === src) {
        this.source = null;
        this.next();
      }
    };
    this.source = src;
    src.start();
  },

  speakSystem(text) {
    const u = new SpeechSynthesisUtterance(text);
    const v = this.systemVoice(text);
    if (v) u.voice = v;
    u.lang = v?.lang || (speechLang(text) === 'uk' ? 'uk-UA' : 'ru-RU');
    u.rate = Number(settings?.speechRate) || 1;
    const gen = this.generation;
    // После stop() отменённая фраза тоже вызывает onend/onerror — её не считаем, иначе
    // новая очередь перескочит фразу или аватар перестанет «говорить» посреди речи.
    u.onend = u.onerror = () => {
      if (gen === this.generation) this.next();
    };
    this.utterance = u; // держим ссылку: иначе Chromium может потерять onend
    window.tasi.character.say({ fake: true, emotion: emotionOf(text) }); // пока голос не назвал слово, рот просто шевелится
    const cur = this.current;
    if (cur) Object.assign(cur, { kind: 'system', chars: 0 });
    // Системный голос сообщает начало каждого слова: губы складываются по буквам этого слова.
    u.onboundary = (e) => {
      if (gen !== this.generation || e.name === 'sentence') return;
      if (cur) cur.chars = e.charIndex + (e.charLength || 0); // для перебивания: до сюда уже сказано
      const w = text.slice(e.charIndex, e.charIndex + (e.charLength || 40)).match(/^[\p{L}-]+/u)?.[0];
      if (w) window.tasi.character.say(window.lipsync.wordTrack(w, u.rate));
    };
    speechSynthesis.speak(u);
  },

  // Мгновенно замолчать: всё, что звучит или поставлено звучать, обрывается.
  silence() {
    this.generation++;
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        // уже остановлен
      }
    }
    this.sources.clear();
    speechSynthesis.cancel();
    if (this.source) {
      const src = this.source;
      this.source = null;
      try {
        src.stop();
      } catch {
        // уже остановлен
      }
    }
  },

  stop() {
    this.silence();
    for (const reqId of [...this.streams.keys(), ...this.synths]) window.tasi.speakCancel(reqId);
    this.streams.clear();
    this.synths.clear();
    this.queue = [];
    this.pending = '';
    this.said = [];
    this.current = null;
    this.held = false;
    this.pendingOwner = null;
    if (this.speaking) listen.spoke();
    this.speaking = false;
    avatar.classList.remove('speaking');
  },

  // Её перебили: звук обрывается сразу, но очередь и синтез остаются — если окажется, что это было
  // не слово человека (эхо, шум), release() продолжит с той же фразы. Возвращает, что успела сказать.
  hold() {
    if (this.held) return;
    const cur = this.current;
    const owner = cur?.item.owner ?? this.queue[0]?.owner ?? this.pendingOwner ?? null;
    this.heldSpoken = { owner, text: this.spoken(owner), sentence: this.nearText() };
    this.silence();
    if (cur) {
      if (cur.item.audio?.stream) cur.item.audio.bufs = cur.item.audio.all.slice(); // повтор с начала фразы
      this.queue.unshift(cur.item);
    }
    this.current = null;
    this.held = true;
    this.speaking = false;
    avatar.classList.remove('speaking');
    return this.heldSpoken;
  },

  release() {
    if (!this.held) return;
    this.held = false;
    if (this.queue.length) this.next();
    else listen.spoke();
  },

  // Что из текста owner уже прозвучало: законченные фразы и начало той, что звучит сейчас.
  spoken(owner) {
    if (owner == null) return '';
    const parts = this.said.filter((s) => s.owner === owner).map((s) => s.text);
    const cur = this.current;
    if (cur && cur.item.owner === owner) parts.push(this.partOf(cur));
    return parts.join(' ').trim();
  },

  partOf(cur) {
    const text = cur.item.text;
    let n = 0;
    if (cur.kind === 'system') n = cur.chars;
    else if (cur.t0 != null) {
      const elapsed = audioCtx.currentTime - cur.t0 - (audioCtx.outputLatency || 0);
      // Поток ещё приходит — полную длину не знаем: оцениваем по ~14 буквам в секунду.
      const total = cur.kind === 'stream' && !cur.item.audio.done ? Math.max(cur.dur, text.length / 14) : cur.dur;
      n = total > 0 ? Math.round((Math.max(0, elapsed) / total) * text.length) : 0;
    }
    if (n <= 0) return '';
    if (n >= text.length) return text;
    // Слово, которое уже начала произносить, считаем сказанным.
    const end = text.slice(n).search(/[^\p{L}\p{N}-]/u);
    return text.slice(0, end === -1 ? text.length : n + end);
  },

  // Текст вокруг того, что звучит сейчас: с ним сверяем распознанное (не её ли это голос из колонок).
  nearText() {
    const last = this.said.at(-1)?.text || '';
    return [last, this.current?.item.text || '', this.queue[0]?.text || ''].join(' ');
  },
};

window.tasi.onSpeakChunk((reqId, msg) => tts.onChunk(reqId, msg));

// Эмоция персонажа на время фразы — по простым словам-подсказкам в ней.
// Слово ищем только с начала («ого», но не «много»; «ура», но не «культура»).
// Слова и по-русски, и по-украински.
const word = (list) => new RegExp(`(^|[^а-яіїєґa-z])(${list})`);
const EMOTIONS = [
  ['wave', /^(привет|приветик|привіт|вітаю|здравствуй|хай|хей|доброе утро|добрий ранок|добрый (день|вечер)|добрий (день|вечір)|рада (тебя|вас|тебе) видеть|рада (тебе|вас) бачити)/],
  ['wave', /(^|[^а-яіїєґ])(пока|до встречи|до завтра|спокойной ночи|бувай|па-па|до зустрічі|на добраніч|добраніч)[!.)\s]*$/],
  ['bow', word('спасибо|благодарю|благодарна|дякую|вдячна')],
  ['happy', word('ура|здорово|отличн|чудов|супер|рада?([^а-яіїєґ]|$)|обожаю|обожнюю|молодец|молодець|поздравляю|вітаю|круто|ха-ха|хаха')],
  ['happy', /[😊😄🥰🎉❤]/u],
  ['sad', word('жаль|шкода|грустн|сумн|печальн|к сожалению|на жаль|извини|прости|вибач|сочувствую|співчуваю')],
  ['sad', /[😢😔😞]/u],
  ['surprised', word('ого|вау|неужели|невже|ничего себе|нічого собі|не может быть|не може бути')],
  ['surprised', /\?!|!\?|[😮😲]/u],
  ['angry', word('бесит|бісить|возмутительно|безобразие|неподобство')],
];
function emotionOf(text) {
  const t = String(text).toLowerCase().replace(/ё/g, 'е');
  return EMOTIONS.find(([, re]) => re.test(t))?.[0] || '';
}

// Персонаж на рабочем столе повторяет состояние аватара в шапке: думает, говорит, слушает.
new MutationObserver(() => {
  window.tasi.character.state({
    thinking: avatar.classList.contains('thinking'),
    speaking: avatar.classList.contains('speaking'),
    listening: avatar.classList.contains('listening'),
  });
}).observe(avatar, { attributes: true, attributeFilter: ['class'] });

// ---------- отправка сообщения ----------

window.tasi.onDelta((delta) => {
  // После «Нового разговора» старый ответ уже убран с экрана — его куски игнорируем.
  // После перебивания — тоже: ответ обрезан там, где она замолчала.
  if (!currentBotEl || !currentBotEl.isConnected || replyCut) return;
  currentBotEl.textContent += delta;
  if (currentBotEl.textContent.length === delta.length) avatar.classList.remove('thinking');
  showBubble(currentBotEl.textContent);
  log.scrollTop = log.scrollHeight;
  // Проверяем и autoSpeak: если выключили озвучку посреди ответа, остаток не читаем.
  if (speakReply && settings.autoSpeak) tts.feed(delta, true, replyOwner);
});

// Компаньон ищет в интернете: строка «Ищу: …» над ответом, потом — ссылки-источники.
const WEB_LABEL = { 'ПОИСК': 'Ищу', 'НОВОСТИ': 'Смотрю новости', 'ПОГОДА': 'Смотрю погоду', 'ОТКРЫТЬ': 'Читаю страницу' };
const WEB_STATUS = { 'ПОИСК': 'ищу в интернете…', 'НОВОСТИ': 'смотрю новости…', 'ПОГОДА': 'смотрю погоду…', 'ОТКРЫТЬ': 'читаю страницу…' };
let webNote = null;

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

window.tasi.onWeb((ev) => {
  if (!currentBotEl || !currentBotEl.isConnected) return;
  if (ev.stage === 'start') {
    const label = WEB_LABEL[ev.kind] || 'Ищу';
    const what = ev.kind === 'ОТКРЫТЬ' ? hostOf(ev.arg) || ev.arg : ev.arg;
    webNote = document.createElement('div');
    webNote.className = 'msg note web busy';
    webNote.innerHTML = '<div class="web-head"><svg><use href="#i-globe"/></svg><span></span></div>';
    webNote.querySelector('span').textContent = what ? `${label}: ${what}` : label;
    log.insertBefore(webNote, currentBotEl);
    setStatus(WEB_STATUS[ev.kind] || 'ищу в интернете…');
    if (!currentBotEl.textContent) showBubble(`${webNote.querySelector('span').textContent}…`);
    log.scrollTop = log.scrollHeight;
    return;
  }
  if (!webNote) return;
  webNote.classList.remove('busy');
  if (ev.stage === 'fail') {
    webNote.classList.add('fail');
    webNote.querySelector('span').textContent += ` — не получилось (${ev.error})`;
  } else {
    for (const src of (ev.sources || []).slice(0, 4)) {
      const a = document.createElement('a');
      a.title = src.url;
      a.textContent = src.title || src.url;
      const host = document.createElement('small');
      host.textContent = hostOf(src.url);
      a.appendChild(host);
      a.addEventListener('click', () => window.tasi.openUrl(src.url));
      webNote.appendChild(a);
    }
  }
  setStatus('думает…');
  webNote = null;
  log.scrollTop = log.scrollHeight;
});

// Действия на компьютере: строка «Запускаю: Telegram» над ответом, потом итог.
let pcNote = null;
window.tasi.pc.onEvent((ev) => {
  if (!currentBotEl || !currentBotEl.isConnected) return;
  if (ev.stage === 'start') {
    pcNote = document.createElement('div');
    pcNote.className = 'msg note web busy';
    const icon = ev.kind === 'ЭКРАН' ? 'eye' : ev.kind === 'ЗВУК' ? 'headphones' : 'monitor';
    pcNote.innerHTML = `<div class="web-head"><svg><use href="#i-${icon}"/></svg><span></span></div>`;
    pcNote.querySelector('span').textContent = ev.arg ? `${ev.label}: ${ev.arg}` : ev.label;
    log.insertBefore(pcNote, currentBotEl);
    setStatus(ev.kind === 'ЭКРАН' ? 'смотрю на экран…' : ev.kind === 'ЗВУК' ? 'слушаю звук компьютера…' : 'выполняю…');
    senseActive(ev.kind, true);
    log.scrollTop = log.scrollHeight;
    return;
  }
  senseActive(ev.kind, false);
  if (!pcNote) return;
  pcNote.classList.remove('busy');
  const span = pcNote.querySelector('span');
  if (ev.stage === 'done') span.textContent = `${ev.label}: ${ev.show || ev.arg} ✓`;
  else if (ev.stage === 'declined') {
    pcNote.classList.add('declined');
    span.textContent = `${ev.label}: отменено`;
  } else {
    pcNote.classList.add('fail');
    span.textContent += ` — ${ev.error || 'не получилось'}`;
  }
  setStatus('думает…');
  pcNote = null;
  log.scrollTop = log.scrollHeight;
});

// Карточка «Да / Нет» перед удалением, выключением и сменой настроек.
// Ответить можно кнопкой, словом в поле ввода или голосом («да» / «нет», имя не нужно), Esc — нет.
// Непонятный ответ — не «да»: переспрашиваем (слова разбирает confirmwords.js).
const CONFIRM_REASK = 2; // столько раз переспросить, потом отменить и ответить на слова
const confirmCard = {
  pending: null, // { id, el, voice, reask, heard }

  show({ id, question, detail }) {
    this.close();
    const el = document.createElement('div');
    el.className = 'msg confirm';
    el.innerHTML = '<div class="confirm-q"></div><div class="confirm-detail"></div>' +
      '<div class="confirm-btns"><button type="button" class="primary">Да</button><button type="button">Нет</button></div>' +
      '<div class="confirm-hint">Можно сказать или написать «да» или «нет». Esc — нет.</div>';
    el.querySelector('.confirm-q').textContent = question;
    el.querySelector('.confirm-detail').textContent = detail;
    if (!detail) el.querySelector('.confirm-detail').remove();
    const [yesBtn, noBtn] = el.querySelectorAll('button');
    yesBtn.addEventListener('click', () => this.answer(true));
    noBtn.addEventListener('click', () => this.answer(false));
    if (currentBotEl?.isConnected) log.insertBefore(el, currentBotEl);
    else log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    // voice — просили голосом: ответа тоже ждём голосом, микрофон откроется сам.
    this.pending = { id, el, voice: replyVoice, reask: 0, heard: '' };
    syncSendBtn();
    showBubble(`${question} Да или нет?`);
    setStatus('жду «да» или «нет»…');
    if (document.body.dataset.tab !== 'chat') openTab('chat');
    yesBtn.focus();
    this.say(question);
  },

  // Сказать вопрос (или переспросить) и, когда договорит, слушать ответ.
  say(text) {
    if (settings.autoSpeak && (this.pending.voice || speakReply)) {
      tts.feed(`${text} `, true);
      tts.flush();
    }
    if (!tts.speaking && !tts.queue.length) this.listen();
  },

  // Озвучка кончилась (listen.spoke). «Всегда слушать» и так слышит ответ, иначе открываем микрофон
  // на одну фразу — как будто нажали кнопку, — но только если и спрашивали голосом.
  listen() {
    const p = this.pending;
    if (!p?.voice || listen.stream || mic.active || mic.starting || mic.transcribing) return;
    clearTimeout(this.micTimer);
    this.micTimer = setTimeout(() => {
      if (this.pending === p && !tts.speaking && !mic.active && !mic.transcribing) mic.start();
    }, ECHO_TAIL_MS);
  },

  answer(yes, said = '', heard = '') {
    if (!this.pending) return;
    this.pending.heard = heard;
    window.tasi.pc.answer(this.pending.id, yes, said);
    this.done(this.pending.id, yes);
  },

  // Ответ словами (голосом или в поле ввода). Выполняем только на явное «да».
  answerText(text) {
    const p = this.pending;
    if (!p) return;
    const v = confirmAnswer(text, settings.name);
    if (v === 'noise') return this.listen(); // обрывок без слов: ждём дальше
    if (v === 'yes') return this.answer(true, '', text);
    if (v === 'no') return this.answer(false, '', text);
    // Непонятно: переспрашиваем, а после нескольких раз отменяем и отвечаем на сами слова.
    if (++p.reask > CONFIRM_REASK) return this.answer(false, text, text);
    const ask = p.reask === 1 ? 'Не поняла. Скажите «да» или «нет».' : 'Так да или нет? Без ясного «да» делать не буду.';
    addMessage('bot', ask);
    showBubble(ask);
    setStatus('жду «да» или «нет»…');
    this.say(ask);
  },

  // Ответ получен (или главный процесс сам закрыл карточку: таймаут, Esc).
  done(id, yes) {
    if (!this.pending || this.pending.id !== id) return;
    const { el } = this.pending;
    el.classList.add('answered');
    const res = document.createElement('div');
    res.className = 'confirm-res';
    const heard = this.pending.heard ? ` («${this.pending.heard.slice(0, 60)}»)` : '';
    res.textContent = (yes ? 'Вы ответили: да' : 'Отменено') + heard;
    el.appendChild(res);
    this.pending = null;
    syncSendBtn();
    clearTimeout(this.micTimer);
    setStatus('думает…');
  },

  close() {
    if (this.pending) this.done(this.pending.id, false);
  },
};
window.tasi.pc.onConfirm((c) => confirmCard.show(c));
window.tasi.pc.onConfirmDone((id, yes) => confirmCard.done(id, yes));

// Сработал таймер или будильник.
window.tasi.pc.onTimer((text) => {
  addMessage('bot', `⏰ ${text}`);
  if (settings.autoSpeak) {
    tts.feed(text + ' ', true);
    tts.flush();
  }
});

// Строгий режим: она заметила, что человек отвлёкся. Предупреждение с отсчётом и кнопкой «Стоп»;
// отменить можно и словом «стоп» (текстом или голосом, без имени), Esc или кликом по персонажу.
const FOCUS_STOP = /^(стоп|стой|хватит|досить|не надо|не треба|не трогай|не чіпай|отмена|отмени|скасуй|подожди|погоди|зачекай|почекай|это по делу|це по ділу|я работаю|я працюю|нет|ні)([\s,.!]|$)/i;
const focusCard = {
  pending: null, // { id, el, timer }

  sayAloud(text) {
    if (!settings.autoSpeak || settings.mode === 'quiet') return;
    tts.feed(text + ' ', true);
    tts.flush();
  },

  warn(ev) {
    this.finish();
    const el = document.createElement('div');
    el.className = 'msg bot focus-warn';
    el.innerHTML = '<div class="focus-text"></div>';
    el.querySelector('.focus-text').textContent = ev.text;
    log.appendChild(el);
    showBubble(ev.text);
    this.sayAloud(ev.text);
    if (ev.seconds > 0) {
      el.insertAdjacentHTML('beforeend', '<div class="focus-count"></div><div class="focus-bar"></div><button type="button">Стоп, это по делу</button>');
      const count = el.querySelector('.focus-count');
      const bar = el.querySelector('.focus-bar');
      const end = Date.now() + ev.seconds * 1000;
      const tick = () => {
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        count.textContent = `${ev.actionLabel} через ${left} с`;
        bar.style.transform = `scaleX(${left / ev.seconds})`;
      };
      tick();
      el.querySelector('button').addEventListener('click', () => this.cancel());
      this.pending = { id: ev.id, el, timer: setInterval(tick, 250) };
      if (document.body.dataset.tab !== 'chat') openTab('chat');
    }
    log.scrollTop = log.scrollHeight;
  },

  cancel() {
    if (this.pending) window.tasi.focus.cancel();
  },

  // Отсчёт кончился или отменён: убираем кнопку и полоску, итог — отдельной репликой.
  finish(id) {
    if (!this.pending || (id && this.pending.id !== id)) return;
    clearInterval(this.pending.timer);
    this.pending.el.classList.add('over');
    const count = this.pending.el.querySelector('.focus-count');
    if (count) count.remove();
    this.pending = null;
  },

  done(ev) {
    this.finish(ev.id);
    addMessage('bot', ev.text);
    this.sayAloud(ev.text);
  },
};
window.tasi.focus.onWarn((ev) => focusCard.warn(ev));
window.tasi.focus.onDone((ev) => focusCard.done(ev));
window.tasi.focus.onInfo((text) => {
  addMessage('bot', text);
  focusCard.sayAloud(text);
});

// Клод закончил работу (новый PR на GitHub): короткий звоночек и фраза вслух — даже без «Озвучивать ответы»,
// чтобы было слышно поверх аниме.
function chime() {
  const t0 = audioCtx.currentTime + 0.02;
  [[880, 0], [1318.5, 0.16]].forEach(([freq, at]) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + at);
    gain.gain.linearRampToValueAtTime(0.35, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + at + 0.9);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 1);
  });
}

window.tasi.onGithub(async (text) => {
  addMessage('bot', `🔔 ${text}`);
  try {
    await audioCtx.resume();
    chime();
  } catch {
    // звук недоступен — останется пузырь
  }
  setTimeout(() => {
    tts.feed(text + ' ', true);
    tts.flush();
  }, 1100);
});

// Озвучивать ли текущий ответ. В тихом режиме вслух отвечаем, только если к компаньону обратились голосом.
let speakReply = false;
// Номер текущего ответа: так озвучка знает, чей текст звучит, и при перебивании правится именно он.
let replySeq = 0;
let replyOwner = null;
let replyCut = false; // ответ перебили: дальнейшие куски не показываем
let replyVoice = false; // вопрос задан голосом (кнопкой микрофона): пока она отвечает, микрофон слушает перебивание
let lastMeEl = null;
let replyEls = {}; // номер ответа → его сообщение в чате (чтобы обрезать, если перебили)
let lastAsked = ''; // текст последнего вопроса: если её перебили до первого слова, новая фраза его дополнит

async function send(text, viaVoice = false, handsFree = false) {
  text = text.trim();
  if (!text) return;
  speechLang(text); // «оба языка»: ответ без явных букв скажем голосом языка вопроса
  if (focusCard.pending && FOCUS_STOP.test(text.replace(/^[\s,.!?…-]+/, ''))) {
    if (!viaVoice) {
      input.value = '';
      autoGrow();
    }
    focusCard.cancel();
    return;
  }
  if (confirmCard.pending) {
    if (!viaVoice) {
      input.value = '';
      autoGrow();
    }
    confirmCard.answerText(text);
    return;
  }
  listen.followUntil = 0;
  // Компаньон как раз решает, заговорить ли первым: прерываем его, вопрос пользователя важнее.
  if (initiative.running) await initiative.cancel();
  if (busy) return;
  tts.stop();
  speakReply = Boolean(settings.autoSpeak) && (settings.mode !== 'quiet' || viaVoice);
  replyOwner = ++replySeq;
  replyCut = false;
  replyVoice = viaVoice;
  lastAsked = text;
  noteActivity(true);
  lastMeEl = addMessage('me', text);
  // Голосом можно говорить, пока в поле лежит недописанный текст: его не стираем.
  if (!viaVoice) {
    input.value = '';
    autoGrow();
  }
  setBusy(true);
  setStatus('думает…');
  avatar.classList.add('thinking');
  currentBotEl = addMessage('bot pending', '');
  replyEls = { proactive: replyEls.proactive, [replyOwner]: currentBotEl };
  bubble.classList.add('pending');
  try {
    const res = await window.tasi.send(text);
    // Последние куски ответа иногда приходят позже итога и теряются: дописываем их из итога.
    const shown = currentBotEl.textContent;
    if (!replyCut && res.text && res.text.length > shown.length && res.text.startsWith(shown)) {
      currentBotEl.textContent = res.text;
      showBubble(res.text);
      if (speakReply && settings.autoSpeak) tts.feed(res.text.slice(shown.length), true, replyOwner);
    }
    tts.flush();
    if (res.aborted && !currentBotEl.textContent) currentBotEl.remove();
    if (res.refused) addMessage('err', 'Компаньон не стал отвечать на этот запрос.');
    if (res.modelChanged) {
      settings = await window.tasi.getSettings();
      applySettings();
      setStatus(`модель NVIDIA заменена на ${res.modelChanged}`);
    } else if (barge.state !== 'capture') {
      setStatus('готова к разговору');
    }
    // Ответили на фразу, сказанную без кнопки: ещё немного слушаем без имени.
    // В беседе так же продолжаем и после сообщения с клавиатуры или кнопки микрофона,
    // и после Esc: человек перебил ответ, но разговор не закончил.
    if ((handsFree && !res.aborted) || listen.convo) {
      listen.replied();
      if (listen.convo && !res.modelChanged) setStatus('в беседе: говорите без имени');
    }
  } catch (err) {
    currentBotEl.remove();
    addMessage('err', cleanError(err));
    setStatus('ошибка');
  } finally {
    avatar.classList.remove('thinking');
    bubble.classList.remove('pending');
    currentBotEl?.classList.remove('pending');
    currentBotEl = null;
    setBusy(false);
    noteActivity(true);
  }
}

function cleanError(err) {
  // Electron добавляет к тексту ошибки служебный префикс — убираем его.
  return String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  send(input.value);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send(input.value);
  }
});

function autoGrow() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 90) + 'px';
  input.style.overflowY = input.scrollHeight > 90 ? 'auto' : 'hidden';
}
input.addEventListener('input', () => {
  autoGrow();
  noteActivity();
});

// ---------- голосовой ввод ----------

// Кнопка микрофона: звук идёт в главный процесс тем же путём, что и «Всегда слушать», и запись
// заканчивается сама, как только человек замолчал (~0,6 с тишины после законченной фразы). Можно и
// нажать ещё раз — тогда сказанное уходит сразу. Раньше запись шла до второго нажатия, а потом весь
// звук ещё раз перекодировался и распознавался Whisper'ом (~3 с).
const MIC_NO_SPEECH_MS = 10000; // так и не заговорили — выключаемся
const MIC_MAX_MS = 60000;

const mic = {
  ctx: null,
  stream: null,
  node: null,
  active: false,
  starting: false,
  transcribing: false,
  heardSpeech: false,

  async start() {
    if (this.active || this.starting) return;
    this.starting = true; // пока ждём микрофон, повторное нажатие не должно открыть второй поток
    try {
      if (initiative.running) await initiative.cancel();
      if (busy && !confirmCard.pending) return;
      noteActivity();
      barge.cancel();
      tts.stop();
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        addMessage('err', 'Нет доступа к микрофону. Проверьте разрешения в системе.');
        return;
      }
    } finally {
      this.starting = false;
    }
    this.active = true;
    this.heardSpeech = false;
    window.tasi.listen.reset(true);
    this.ctx = new AudioContext({ sampleRate: 16000 });
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.ctx.createScriptProcessor(2048, 1, 1); // ~0,13 с звука за раз
    this.node.onaudioprocess = (e) => this.active && !this.transcribing && window.tasi.listen.audio(new Float32Array(e.inputBuffer.getChannelData(0)));
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.node);
    this.node.connect(mute);
    mute.connect(this.ctx.destination);
    this.silenceTimer = setTimeout(() => !this.heardSpeech && this.done('не расслышала, попробуйте ещё раз'), MIC_NO_SPEECH_MS);
    this.maxTimer = setTimeout(() => this.stop(), MIC_MAX_MS);
    micBtn.classList.add('recording');
    setIcon(micBtn, 'stop');
    avatar.classList.add('listening');
    setStatus('слушаю… договорите — отвечу сама (или нажмите ещё раз)');
  },

  // Нажали ещё раз: не ждём паузы.
  stop() {
    if (!this.active || this.transcribing) return;
    this.wait();
    window.tasi.listen.flush();
  },

  // Фраза закончилась — дальше только ждём текст.
  wait() {
    this.transcribing = true;
    this.release();
    micBtn.disabled = true;
    setStatus('распознаю речь…');
  },

  release() {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.maxTimer);
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.node) this.node.onaudioprocess = null;
    this.ctx?.close();
    this.ctx = this.node = this.stream = null;
    micBtn.classList.remove('recording');
    setIcon(micBtn, 'mic');
    avatar.classList.remove('listening');
  },

  done(status) {
    this.release();
    this.active = false;
    this.transcribing = false;
    micBtn.disabled = false;
    if (status) setStatus(status);
  },

  speech(v) {
    if (!this.active) return;
    if (v) this.heardSpeech = true;
  },

  async heard({ text, error }) {
    if (!this.active) return;
    this.done();
    if (error) {
      addMessage('err', 'Не удалось распознать речь: ' + cleanError(error));
      setStatus('ошибка');
      return;
    }
    if (text) await send(text, true);
    else setStatus('не расслышала, попробуйте ещё раз');
  },

  toggle() {
    this.active ? this.stop() : this.start();
  },
};

// ---------- «Всегда слушать» ----------
// Микрофон открыт постоянно, звук уходит в главный процесс, там VAD выделяет фразы и Whisper
// их распознаёт. Отвечаем, только если позвали по имени, или сразу после своего ответа.
// Пока компаньон говорит или думает, звук не отправляем, чтобы он не слышал сам себя.

const FOLLOW_UP_MS = 8000; // без беседы: после ответа столько можно продолжать без имени
// Конец беседы: «пока, Таси», «хватит», «всё, спасибо». Фраза должна целиком быть прощанием,
// чтобы «хватит ли денег на билет» или «пока не знаю» беседу не заканчивали.
// По-украински: «бувай», «до побачення», «досить», «все, дякую».
const GOODBYE = /^(?:(?:ну|ладно|гаразд|всё|все|ок|окей|давай|спасибо|дякую|большое|велике|тогда|тоді)[\s,.!-]*)*(?:пока|бувай|бувайте|па-па|до свидания|до побачення|до встречи|до зустрічі|до завтра|до связи|на зв'язку|спокойной ночи|на добраніч|увидимся|побачимось|побачимося|хватит|досить|отбой|конец беседы|кінець розмови|можешь не слушать|можеш не слухати|всё,? спасибо|все,? спасибо|все,? дякую)(?:[\s,.!-]*(?:пока|бувай|спасибо|дякую|большое|велике|всё|все|друг|друже))*[\s,.!?…-]*$/i;
const ECHO_TAIL_MS = 500; // после озвучки ещё немного не слушаем: хвост эха
const OVERLAP_MS = 1500; // речь человека, начатую за столько до конца её озвучки, тоже дослушиваем

const listen = {
  ctx: null,
  stream: null,
  node: null,
  starting: false,
  speech: false, // VAD слышит речь
  transcribing: false,
  followUntil: 0, // до какого момента можно начать фразу без имени
  convo: false, // идёт беседа: после ответа долго слушаем без имени
  quietUntil: 0,
  dirty: false, // звук пропускали — недослушанную фразу надо забыть

  wanted() {
    // Скрытый в трей чат тоже слушает: выключают только кнопка с ухом и тихий режим.
    return Boolean(settings?.alwaysListen) && settings.mode !== 'quiet';
  },

  // Звук сейчас не отправляем: компаньон говорит или думает, либо идёт запись по кнопке.
  gated() {
    return (busy && !confirmCard.pending) || tts.speaking || mic.active || mic.starting || mic.transcribing || Date.now() < this.quietUntil;
  },

  async sync() {
    if (this.wanted()) await this.start();
    else this.stop();
    this.render();
  },

  async start() {
    if (this.stream || this.starting) return;
    this.starting = true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      this.starting = false;
      addMessage('err', 'Нет доступа к микрофону, «Всегда слушать» выключено. Проверьте разрешения в системе.');
      await saveSettings({ alwaysListen: false });
      return;
    }
    this.starting = false;
    // Пока ждали разрешение, режим могли выключить.
    if (!this.wanted()) return this.stop();
    // Микрофон отключили (сняли наушники, отвалился Bluetooth): переоткрываем на том, что осталось.
    this.stream.getAudioTracks().forEach((t) => (t.onended = () => this.restart()));
    this.ctx = new AudioContext({ sampleRate: 16000 });
    const src = this.ctx.createMediaStreamSource(this.stream);
    // 32 мс звука за раз: перебивание замечаем быстро (при 0,13 с столько же добавлялось бы к задержке).
    this.node = this.ctx.createScriptProcessor(barge.FRAME, 1, 1);
    this.node.onaudioprocess = (e) => this.onAudio(e.inputBuffer.getChannelData(0));
    const mute = this.ctx.createGain();
    mute.gain.value = 0; // без выхода на динамики обработчик не вызывается, но слышать себя не нужно
    src.connect(this.node);
    this.node.connect(mute);
    mute.connect(this.ctx.destination);
    window.tasi.listen.reset();
  },

  stop() {
    if (!this.stream) return;
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.node) this.node.onaudioprocess = null;
    this.ctx?.close();
    this.ctx = this.node = null;
    this.speech = false;
    if (!this.keepConvo) {
      this.followUntil = 0;
      this.convo = false;
    }
    window.tasi.listen.reset();
  },

  // Переоткрыть микрофон: устройство пропало или сменилось устройство по умолчанию.
  restart() {
    if (!this.stream) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.keepConvo = true; // смена наушников беседу не прерывает
      this.stop();
      this.keepConvo = false;
      this.sync();
    }, 1000);
  },

  onAudio(samples) {
    // Пока она говорит или думает, звук смотрит перебивание; после него оно же отправляет фразу дальше.
    if (barge.frame(samples)) return;
    if (this.gated()) {
      this.dirty = true;
      if (this.speech) {
        this.speech = false;
        this.render();
      }
      return;
    }
    if (this.dirty) {
      this.dirty = false;
      // Человек заговорил на её последних словах или сразу после: его начало пришлось на «хвост эха», когда
      // звук не слушали. Берём его из записи перебивания (barge.ring), иначе фраза терялась целиком —
      // и как обрывок после сброса, и потому что первые полсекунды выброшены.
      const from = this.overlapStart();
      window.tasi.listen.reset(from == null ? false : 'tail');
      if (from != null) {
        this.overlapSaid = this.lastSaid;
        return window.tasi.listen.audio(barge.since(from - barge.PRE_ROLL_MS)); // текущий кадр там уже есть
      }
    }
    window.tasi.listen.audio(new Float32Array(samples));
  },

  // Когда человек начал говорить поверх конца её речи или в «хвосте эха» (по громкости, как у перебивания).
  overlapStart() {
    if (!this.spokeAt || performance.now() - this.spokeAt > 3000) return null;
    const on = barge.voiceOnsets.find((t) => t >= this.spokeAt - OVERLAP_MS);
    return on ?? null;
  },

  // Компаньон договорил: эхо его голоса ещё может прийти в микрофон.
  spoke() {
    // Она договорила, синтез свободен: заранее готовим «угу», чтобы потом не опаздывало и не тормозило ответы.
    if (this.convo && settings.backchannel !== false) backchannel.WORDS.forEach((w) => backchannel.clip(w));
    this.quietUntil = Date.now() + ECHO_TAIL_MS;
    this.spokeAt = performance.now();
    this.lastSaid = tts.said.slice(-2).map((s) => s.text).join(' ');
    confirmCard.listen(); // ждёт «да» или «нет»: дослушиваем ответ без кнопки
    if (this.followUntil === Infinity) this.followUntil = Date.now() + ECHO_TAIL_MS + this.windowMs();
  },

  // Сколько ждать следующую фразу без имени: в беседе — сколько задано в настройках.
  windowMs() {
    return this.convo ? (Number(settings.convoSeconds) || 0) * 1000 : FOLLOW_UP_MS;
  },

  // Компаньон ответил или сам о чём-то спросил: ждём ответ без имени.
  replied() {
    if (!this.stream) return;
    // Если ответ озвучивается, окно откроется, когда компаньон договорит (spoke).
    this.followUntil = tts.speaking ? Infinity : Date.now() + this.windowMs();
    this.render();
  },

  // Беседа ещё идёт: ждём фразу, компаньон думает или говорит, или человек говорит сейчас.
  inConvo() {
    return this.convo && (busy || tts.speaking || this.speech || this.transcribing || Date.now() <= this.followUntil);
  },

  endConvo() {
    this.convo = false;
    this.followUntil = 0;
    this.render();
  },

  heard({ text, named, startedAt }) {
    if (!this.stream || this.gated()) return;
    // Фраза, начатая на её последних словах: если это её же голос из колонок — не слова человека.
    const own = this.overlapSaid;
    this.overlapSaid = null;
    if (own && echoOf(text, own, false)) return;
    if (focusCard.pending) {
      const bare = text.replace(new RegExp(`(^|[\\s,.!?])${escapeRe(settings.name)}(?=[\\s,.!?]|$)`, 'giu'), ' ').replace(/^[\s,.!?…-]+/, '');
      if (FOCUS_STOP.test(bare)) return focusCard.cancel();
    }
    if (confirmCard.pending) {
      confirmCard.answerText(text.replace(new RegExp(`(^|[\\s,.!?])${escapeRe(settings.name)}(?=[\\s,.!?]|$)`, 'giu'), ' ').trim());
      return;
    }
    const followUp = startedAt <= this.followUntil;
    if (!named && !followUp) return; // говорили не с компаньоном
    // В беседе слушаем без имени, поэтому отсекаем то, что на речь не похоже: обрывки без слов.
    if (!named && (text.match(/\p{L}/gu) || []).length < 2) return;
    this.take(text);
  },

  // Фраза точно обращена к компаньону: прощание заканчивает беседу, остальное — сообщение.
  take(text) {
    const bare = text.replace(new RegExp(`(^|[\\s,.!?])${escapeRe(settings.name)}(?=[\\s,.!?]|$)`, 'giu'), ' ')
      .replace(/^[\s,.!?…-]+/, '');
    if (GOODBYE.test(bare)) {
      // Прощается: отвечаем, но дальше снова ждём имя.
      const was = this.convo;
      this.endConvo();
      if (was) addNote('ear', 'Беседа закончена. Чтобы продолжить, позовите по имени.');
      send(text, true, false);
      return;
    }
    const wasConvo = this.convo;
    this.convo = Number(settings.convoSeconds) > 0;
    if (this.convo && !wasConvo) addNote('ear', `Беседа: говорите без имени. Закончится после ${convoLabel()} тишины или по «пока, ${settings.name}».`);
    send(text, true, true);
  },

  // Раз в секунду: не закончилась ли беседа по тишине.
  tick() {
    if (this.convo && !this.inConvo()) {
      this.endConvo();
      if (this.stream) setStatus(`слушаю, зовите по имени: «${settings.name}, …»`);
    }
  },

  render() {
    const btn = $('listenBtn');
    const on = Boolean(settings?.alwaysListen);
    const live = Boolean(this.stream);
    btn.classList.toggle('on', on && live);
    btn.classList.toggle('paused', on && !live);
    btn.classList.toggle('hearing', live && (this.speech || this.transcribing));
    btn.classList.toggle('convo', live && this.convo);
    setIcon(btn, on ? 'ear' : 'ear-off');
    btn.title = !on
      ? 'Всегда слушать: выключено (Ctrl+Shift+L)'
      : live && this.convo
        ? `В беседе: говорите без имени. «Пока, ${settings.name}» — закончить (Ctrl+Shift+L — выключить)`
      : live
        ? `Слушаю. Зовите по имени: «${settings.name}, …» (Ctrl+Shift+L — выключить)`
        : settings.mode === 'quiet'
          ? 'Всегда слушать: пауза в тихом режиме'
          : 'Всегда слушать: пауза';
    btn.setAttribute('aria-pressed', String(on));
  },
};

window.tasi.listen.onSpeech((v) => {
  mic.speech(v);
  if (v === listen.speech || !listen.stream) return;
  listen.speech = v;
  if (v) noteActivity();
  listen.render();
});
window.tasi.listen.onTranscribing((v) => {
  if (v && mic.active && !mic.transcribing) mic.wait(); // человек замолчал, фраза ушла на распознавание
  if (v && barge.state === 'capture') setStatus('распознаю речь…');
  listen.transcribing = v;
  listen.render();
});
window.tasi.listen.onHeard((h) => (h.mic && barge.state === 'capture' ? barge.heard(h) : h.mic ? mic.heard(h) : listen.heard(h)));

// Короткие реакции слушателя: человек задумался посреди долгой мысли, она тихо отвечает «угу» или «понимаю».
// Когда и какое слово — решает src/voice/listen.js; здесь только: обращаются ли к ней и можно ли сейчас звучать.
// Звук синтезируется один раз на голос и потом берётся из памяти; не успел — в этот раз промолчим.
const backchannel = {
  clips: new Map(), // 'голос|скорость|слово' → Promise<AudioBuffer|null>
  WORDS: ['угу', 'ага', 'м-м', 'понимаю', 'м-м, понимаю', 'ого', 'интересно'],
  WORDS_UK: { понимаю: 'розумію', 'м-м, понимаю': 'м-м, розумію', интересно: 'цікаво' },

  clip(word) {
    if (speechLang() === 'uk') word = this.WORDS_UK[word] || word;
    const id = tts.neuralId(); // системный голос Windows на «угу» звучит неестественно — без реакций
    if (!id) return null;
    const key = `${id}|${settings.speechRate}|${word}`;
    if (!this.clips.has(key)) {
      const p = tts.synth(word, id);
      p.then((buf) => buf || this.clips.delete(key)); // не вышло — попробуем в другой раз
      this.clips.set(key, p);
    }
    return this.clips.get(key);
  },

  async play({ word, named }) {
    if (settings?.backchannel === false || !listen.stream || listen.gated() || tts.speaking) return;
    if (!named && !(listen.convo || Date.now() <= listen.followUntil)) return; // говорят не с ней
    const buf = await Promise.race([this.clip(word), new Promise((r) => setTimeout(r, 150))]);
    if (!buf || listen.gated() || tts.speaking) return;
    const src = audioCtx.createBufferSource();
    const gain = audioCtx.createGain();
    gain.gain.value = 0.7; // тише ответа: это фон, а не реплика
    src.buffer = buf;
    src.connect(gain).connect(audioCtx.destination);
    src.start();
    window.tasi.listen.echo(buf.duration * 1000);
  },
};
window.tasi.listen.onReact((r) => backchannel.play(r));
setInterval(() => listen.tick(), 1000);

// ---------- перебивание голосом (barge-in) ----------
// Пока компаньон говорит или думает над ответом, микрофон слушает, не заговорил ли человек. Как только
// да — голос обрывается сразу, а фраза человека записывается с самого начала (с запасом до начала речи)
// и идёт обычным путём: распознавание с пробным текстом во время паузы, ответ потоком.
//
// Главная трудность — её собственный голос из колонок. Защита в несколько слоёв:
// 1) эхоподавление Chromium (echoCancellation) убирает большую часть её голоса из микрофона;
// 2) громкость микрофона сравниваем с тем, что она говорит прямо сейчас (ttsTap): нужно быть громче
//    выученного уровня эха на MARGIN_DB. Так же — со звуком компьютера, если включено «Слышать звук
//    компьютера» (loopback): аниме из колонок её не перебивает. Первые START_IGNORE_MS после начала
//    речи не слушаем вовсе: эхоподавление в это время ещё подстраивается;
// 3) громче порога должно быть SUSTAIN кадров (~160 мс), и это должна быть речь по Silero VAD,
//    а не стук, кашель или музыка;
// 4) через VERIFY_MS начало фразы распознаётся: если слов нет или это её же слова — это было эхо,
//    и она продолжает с той же фразы. Ответ ИИ и синтез отменяются только после этой проверки,
//    а звук обрывается сразу.
const STOP_WORDS = /^(стоп|стой|хватит|досить|замолчи|замовкни|помолчи|помовч|тихо|тише|тихіше|подожди|погоди|зачекай|почекай|тс+|секунду|секундочку|минутку|хвилинку)[\s,.!…]*$/i;

const dbOf = (x) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / x.length + 1e-12);
};
const tapDb = (an) => {
  const b = an.buf || (an.buf = new Float32Array(an.fftSize));
  an.getFloatTimeDomainData(b);
  return dbOf(b);
};
const dbAdd = (...xs) => 10 * Math.log10(xs.reduce((s, d) => s + 10 ** (d / 10), 0) + 1e-12);
// Громкость остатка: всё минус её голос. Если остаток слабее десятой части — его нет.
const dbSub = (a, b) => {
  const p = 10 ** (a / 10) - 10 ** (b / 10);
  return p > 0.1 * 10 ** (a / 10) ? 10 * Math.log10(p) : -100;
};
const pct = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const wordsOf = (t) => (String(t).toLowerCase().replace(/ё/g, 'е').match(/\p{L}+/gu) || []);
// Её ли это слова (эхо из колонок)? Сравниваем начала слов: распознанное эхо искажено («Знай» вместо
// «Знаешь»). loose — хватает совпадения по трём буквам и половины слов.
function echoOf(text, said, loose) {
  const key = (w) => w.slice(0, loose ? 3 : 4);
  const own = new Set(wordsOf(said).map(key));
  const long = wordsOf(text).filter((w) => w.length >= 3);
  const mine = long.filter((w) => own.has(key(w))).length;
  return long.length > 0 && mine / long.length >= (loose ? 0.5 : 0.75);
}

// Где в тексте ответа кончается сказанное вслух (в озвучке нет разметки и меток движений). Как в src/talk/chat.js.
function spokenEnd(full, spoken) {
  const norm = (c) => c.toLowerCase().replace('ё', 'е');
  const isWord = (c) => /[\p{L}\p{N}]/u.test(c);
  let i = 0;
  let end = 0;
  let misses = 0;
  for (const ch of spoken) {
    if (!isWord(ch)) continue;
    const limit = Math.min(full.length, i + 40);
    let j = i;
    while (j < limit && norm(full[j]) !== norm(ch)) j++;
    if (j >= limit) {
      if (i >= full.length || ++misses > 8) break;
      continue;
    }
    misses = 0;
    i = j + 1;
    end = i;
  }
  while (end < full.length && isWord(full[end])) end++;
  return end;
}

const barge = {
  FRAME: 512, // кадр микрофона: 32 мс при 16 кГц
  WINDOW: 7, // последние кадры, по которым решаем (224 мс)
  SUSTAIN: 4, // из них громче порога: в речи между слогами есть провалы, поэтому не все подряд
  MARGIN_DB: 9, // настолько громче ожидаемого эха
  FLOOR_DB: 12, // настолько громче фона комнаты
  MIN_DB: -50, // тише этого — точно не речь у микрофона
  REF_FRAMES: 10, // пока задержка эха неизвестна, сравниваем с самым громким её звуком за 320 мс
  MAX_LAG: 10, // задержка колонки → микрофон, которую ищем (до 320 мс)
  PRE_ROLL_MS: 250, // столько звука до начала речи добавляем к фразе, чтобы не потерять первый слог
  START_IGNORE_MS: 150,
  VERIFY_MS: 450,
  RING_MS: 4000,

  state: 'idle', // idle | capture (перебили: записываем фразу человека)
  ring: [], // последние кадры микрофона { t, x }
  hist: [], // по кадрам: громкость микрофона, её голоса и звука компьютера, порог { t, db, tts, loop, ref, thr, hit }
  frames: 0,
  lag: null, // на сколько кадров её голос запаздывает в микрофоне (по совпадению громкости)
  onset: null,
  voiceOnsets: [], // performance.now() последних начал громкой речи
  vad: false, // Silero в главном процессе: слышна речь
  vadOn: false,
  floor: -60, // фон комнаты, дБ
  extra: 0, // добавка к запасу после ложного срабатывания на эхо (понемногу уходит)
  learnUntil: 0,
  learned: { tts: [], loop: [], sys: [], k: [] },
  // Выученное: эхо её голоса относительно того, что она говорит (gTts), эхо звука компьютера
  // относительно loopback (gLoop), громкость системного голоса Windows в микрофоне (sysEcho — для него
  // нет образца звука) и громкость её голоса в loopback (kLoop). Не храним между запусками: колонки,
  // наушники и микрофон меняются, а выучить заново — полсекунды её речи. Начальные значения осторожные.
  DEFAULTS: { gTts: -6, gLoop: -6, sysEcho: -25, kLoop: 0 },
  cal: null,
  stats: [], // для замеров: когда началась речь, когда сработало, чем кончилась проверка
  merge: '',

  init() {
    this.relearn();
    window.tasi.barge.onVad((v) => (this.vad = v));
    // Сменили наушники, колонки или микрофон — эхо стало другим.
    navigator.mediaDevices.addEventListener('devicechange', () => this.relearn());
    setInterval(() => this.sync(), 250);
  },

  relearn() {
    this.cal = { ...this.DEFAULTS };
    this.learned = { tts: [], loop: [], sys: [], k: [] };
    this.lag = null;
  },

  // Слушать ли перебивание прямо сейчас.
  armed() {
    if (settings?.bargeIn === false || this.state !== 'idle') return false;
    if (mic.active || mic.starting || mic.transcribing) return false;
    if (tts.speaking) return true;
    // Думает над ответом, который скажет вслух: можно поправить или дополнить вопрос.
    return busy && speakReply && !initiative.running && !confirmCard.pending;
  },

  // Кадр микрофона (из «Всегда слушать» или своего потока). true — кадр забрали (пишем фразу человека).
  frame(samples) {
    const x = new Float32Array(samples);
    const now = performance.now();
    this.ring.push({ t: now, x });
    while (now - this.ring[0].t > this.RING_MS) this.ring.shift();
    if (this.state === 'capture') {
      window.tasi.listen.audio(x);
      return true;
    }
    this.analyse(x, now);
    return this.state === 'capture'; // только что перебили: этот кадр уже ушёл в фразу вместе с запасом
  },

  analyse(x, now) {
    const h = { t: now, db: dbOf(x), tts: tapDb(ttsTap), loop: ears.tap ? tapDb(ears.tap) : -100, hit: false };
    const H = this.hist;
    H.push(h);
    if (H.length > 300) H.shift();
    const n = H.length;
    // Её голос в тот момент, когда он мог дойти до микрофона: по найденной задержке (±1 кадр)
    // или, пока она неизвестна, самое громкое за последние 320 мс.
    const [from, to] = this.lag == null ? [n - 1 - this.REF_FRAMES, n - 1] : [n - 2 - this.lag, n - this.lag];
    let refTts = -100;
    for (let i = Math.max(0, from); i <= Math.min(n - 1, to); i++) refTts = Math.max(refTts, H[i].tts);
    let refLoop = -100;
    for (let i = Math.max(0, n - 1 - this.REF_FRAMES); i < n; i++) refLoop = Math.max(refLoop, H[i].loop);
    const c = this.cal;
    const sys = tts.current?.kind === 'system';
    // В loopback есть и её голос, но его уже убрало эхоподавление: считаем только остальной звук.
    const ownLoop = refTts > -90 ? refTts + c.kLoop : -100;
    const otherLoop = refLoop > -90 ? dbSub(refLoop, ownLoop) : -100;
    const echo = dbAdd(
      refTts > -90 ? refTts + c.gTts : -100,
      otherLoop > -90 ? otherLoop + c.gLoop : -100,
      sys && !ears.tap ? c.sysEcho : -100 // системный голос Windows: образца нет, только выученная громкость
    );
    const thr = Math.max(this.floor + this.FLOOR_DB, echo + this.MARGIN_DB + this.extra, this.MIN_DB);
    const armed = this.armed();
    const early = tts.speaking && now - tts.startedAt < this.START_IGNORE_MS;
    Object.assign(h, { ref: refTts, refLoop, thr, hit: h.db > thr && !early });
    let count = 0;
    for (let i = Math.max(0, n - this.WINDOW); i < n; i++) count += H[i].hit ? 1 : 0;
    if (!count) this.onset = null;
    else if (h.hit && this.onset == null) this.onset = now - this.FRAME / 16;
    // Начала громкой речи (не одиночный стук): по ним «Всегда слушать» дослушивает фразу, начатую на её последних словах.
    if (count >= 3 && this.onset != null && this.voiceOnsets.at(-1) !== this.onset) {
      this.voiceOnsets.push(this.onset);
      if (this.voiceOnsets.length > 5) this.voiceOnsets.shift();
    }
    if (!count && now > this.learnUntil) this.learn(h, sys);
    if (++this.frames % 31 === 0) this.findLag(); // раз в секунду
    this.extra = Math.max(0, this.extra - 0.002);
    this.last = { db: h.db, thr, echo, refTts, refLoop };
    if (!armed) {
      if (this.vadOn) window.tasi.barge.reset();
      this.vadOn = this.vad = false;
      this.loudAt = this.vadAt = 0;
      return;
    }
    window.tasi.barge.audio(x);
    this.vadOn = true;
    // Громкость и VAD видят короткое слово («Стоп!») в немного разные моменты: VAD подтверждает речь
    // через ~150 мс от её начала, когда громкий слог может уже кончиться. Поэтому хватает, чтобы оба
    // условия выполнились в пределах 250 мс друг от друга.
    if (count >= this.SUSTAIN) this.loudAt = now;
    if (this.vad) this.vadAt = now;
    if (now - (this.loudAt || 0) < 250 && now - (this.vadAt || 0) < 250 && count) this.trigger(now);
  },

  // Учимся только на кадрах, где человек точно не говорит (рядом нет ни одного громкого кадра).
  learn(h, sys) {
    const L = this.learned;
    const c = this.cal;
    this.floor += h.db < this.floor ? 0.3 * (h.db - this.floor) : 0.05; // фон: вниз быстро, вверх ~1,5 дБ/с
    this.floor = Math.max(-90, this.floor);
    if (h.ref > -60) {
      this.add(L.tts, h.db - h.ref);
      if (h.refLoop > -90) this.add(L.k, h.refLoop - h.ref, 300);
    } else if (h.refLoop > -60) this.add(L.loop, h.db - h.refLoop);
    if (sys && !ears.tap) this.add(L.sys, h.db, 150);
    this.recal();
  },

  add(arr, v, max = 200) {
    arr.push(v);
    if (arr.length > max) arr.shift();
  },

  // Уровни эха — 90-й процентиль: почти всё её эхо тише порога, а порог ещё на MARGIN_DB выше.
  recal() {
    const L = this.learned;
    const c = this.cal;
    if (L.tts.length >= 15) c.gTts = Math.min(10, pct(L.tts, 0.9));
    if (L.k.length >= 15) c.kLoop = pct(L.k, 0.2);
    if (L.loop.length >= 15) c.gLoop = Math.min(10, pct(L.loop, 0.9));
    if (L.sys.length >= 15) c.sysEcho = pct(L.sys, 0.9);
  },

  // Задержку эха ищем по тому, при каком сдвиге громкость микрофона лучше всего повторяет её голос.
  // С хорошим эхоподавлением совпадения почти нет — тогда остаётся сравнение с максимумом за 320 мс.
  findLag() {
    const H = this.hist;
    let best = null;
    let bestR = 0.4;
    for (let L = 0; L <= this.MAX_LAG; L++) {
      let k = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let i = L; i < H.length; i++) {
        const r = H[i - L].tts;
        if (r < -60 || H[i].hit) continue;
        const m = H[i].db;
        k++;
        sx += r;
        sy += m;
        sxx += r * r;
        syy += m * m;
        sxy += r * m;
      }
      if (k < 60) return; // мало её речи — пока не знаем
      const cov = sxy / k - (sx / k) * (sy / k);
      const R = cov / Math.sqrt(Math.max(1e-9, (sxx / k - (sx / k) ** 2) * (syy / k - (sy / k) ** 2)));
      if (R > bestR) (bestR = R), (best = L);
    }
    if (best !== this.lag) {
      this.lag = best;
      this.learned.tts = []; // уровни считались при другом сравнении
    }
  },

  // Человек заговорил: голос обрывается сразу, фраза пишется с запасом до начала речи.
  trigger(now) {
    const onset = this.onset ?? now - 200;
    const wasSpeaking = tts.speaking;
    const sys = tts.current?.kind === 'system';
    const held = tts.hold() || tts.heldSpoken || {};
    const stopAt = performance.now();
    // Вопрос «Да / Нет» перед действием не прерываем: ответ ждёт человека, фраза уйдёт ответом на него.
    const owner = confirmCard.pending ? null : held.owner ?? (busy && !initiative.running ? replyOwner : null);
    this.trig = { onset, owner, spoken: held.text || '', sentence: held.sentence || '', wasSpeaking, sys };
    this.trig.echoRisk = wasSpeaking || this.last.echo > this.floor;
    // Насколько уверенно громче порога: если еле-еле, при проверке строже сверяем с её словами.
    this.trig.margin = Math.max(...this.hist.slice(-this.WINDOW).map((f) => f.db - f.thr));
    this.state = 'capture';
    this.confirmed = false;
    window.tasi.barge.reset();
    this.vadOn = this.vad = false;
    window.tasi.listen.reset(true); // одна фраза, без отсечки «обрывков» в начале
    window.tasi.listen.audio(this.since(onset - this.PRE_ROLL_MS));
    avatar.classList.add('listening');
    setStatus('слушаю…');
    this.verifyTimer = setTimeout(() => this.verify(0), this.VERIFY_MS);
    this.giveUp = setTimeout(() => this.state === 'capture' && this.reject('нет фразы'), 30000);
    this.stats.push({ onset, detect: now, stop: stopAt, wasSpeaking, ...this.last, verdict: '' });
    if (this.stats.length > 50) this.stats.shift();
  },

  // Звук микрофона с момента t (performance.now()).
  since(t) {
    const frames = this.ring.filter((f) => f.t > t);
    const out = new Float32Array(frames.reduce((s, f) => s + f.x.length, 0));
    let o = 0;
    for (const f of frames) (out.set(f.x, o), (o += f.x.length));
    return out;
  },

  // Слова человека, эхо её голоса или шум.
  judge(text) {
    if ((String(text).match(/\p{L}/gu) || []).length < 2) return 'empty';
    // Если громкость была еле выше порога, сверяем с её словами строже.
    if (this.trig.echoRisk && echoOf(text, `${this.trig.sentence} ${this.trig.spoken.slice(-200)}`, this.trig.margin < 6)) return 'echo';
    return 'speech';
  },

  // Проверка по началу фразы: распознаём то, что уже записано.
  async verify(tries) {
    if (this.state !== 'capture' || this.confirmed) return;
    const audio = this.since(this.trig.onset - 150);
    let text = '';
    try {
      text = await window.tasi.transcribe(audio);
    } catch {
      // не распознали — решим по следующей попытке или по концу фразы
    }
    if (this.state !== 'capture' || this.confirmed) return;
    const v = this.judge(text);
    const st = this.stats.at(-1);
    if (st) st.verifyText = text;
    if (v === 'speech') return this.confirm();
    if (v === 'echo') return this.reject('эхо');
    if (tries < 2) this.verifyTimer = setTimeout(() => this.verify(tries + 1), 350);
    else this.reject('шум');
  },

  // Точно перебили: ответ и синтез отменяем, в истории и в чате — только сказанное.
  confirm() {
    if (this.confirmed) return;
    this.confirmed = true;
    clearTimeout(this.verifyTimer);
    const { owner, spoken } = this.trig;
    const nothing = !spoken.trim();
    tts.stop();
    speakReply = false;
    if (owner != null) {
      if (owner === replyOwner) replyCut = true;
      const drop = nothing && owner !== 'proactive';
      window.tasi.interrupt(spoken, drop);
      this.cutMessage(owner, spoken, drop);
      // Не успела сказать ни слова: новая фраза дополняет вопрос («…а в Москве?»).
      if (drop && owner === replyOwner) this.merge = lastAsked;
    }
    const st = this.stats.at(-1);
    if (st) Object.assign(st, { verdict: 'перебил', confirmAt: performance.now(), spoken });
  },

  cutMessage(owner, spoken, drop) {
    const el = replyEls[owner];
    if (!el?.isConnected) return;
    if (drop) {
      el.remove();
      if (owner === replyOwner) lastMeEl?.remove();
      return;
    }
    const full = el.textContent;
    el.textContent = full.slice(0, spokenEnd(full, spoken)).trimEnd() + '…';
    el.classList.add('interrupted');
    el.title = 'Вы перебили: дальше она не говорила';
    showBubble(el.textContent);
  },

  // Зря: это было эхо или шум. Голос продолжает с той же фразы.
  reject(why) {
    const st = this.stats.at(-1);
    if (st) Object.assign(st, { verdict: why, rejectAt: performance.now() });
    if (why === 'эхо') this.extra = Math.min(12, this.extra + 3); // эхо громче, чем думали
    // Кадры, на которых сработало, были не человеком: учимся и на них (иначе громкое эхо так и
    // осталось бы «человеком» — на кадрах с человеком мы не учимся).
    if (why !== 'нет фразы') {
      for (const h of this.hist) {
        if (h.t < this.trig.onset - 64) continue;
        if (h.ref > -60) this.add(this.learned.tts, h.db - h.ref);
        else if (h.refLoop > -60) this.add(this.learned.loop, h.db - h.refLoop);
        if (this.trig.sys && !ears.tap) this.add(this.learned.sys, h.db, 150);
      }
      this.recal();
    }
    this.finish();
    tts.release();
    if (!busy) setStatus(listen.stream ? 'слушаю' : 'готова к разговору');
  },

  finish() {
    clearTimeout(this.verifyTimer);
    clearTimeout(this.giveUp);
    this.state = 'idle';
    this.loudAt = this.vadAt = 0;
    for (const h of this.hist) h.hit = false; // начинаем считать заново
    this.onset = null;
    this.learnUntil = performance.now() + 1000;
    if (!mic.active) avatar.classList.remove('listening');
    window.tasi.listen.reset(false);
    listen.dirty = false;
  },

  // Фраза человека готова.
  async heard({ text }) {
    if (this.state !== 'capture') return;
    text = String(text || '').trim();
    if (!this.confirmed) {
      // Фраза кончилась раньше проверки (короткое «стоп»).
      const v = this.judge(text);
      if (v !== 'speech') return this.reject(v === 'echo' ? 'эхо' : 'шум');
      this.confirm();
    }
    this.finish();
    const merge = this.merge;
    this.merge = '';
    const bare = text.replace(new RegExp(`(^|[\\s,.!?])${escapeRe(settings.name)}(?=[\\s,.!?]|$)`, 'giu'), ' ').replace(/^[\s,.!?…-]+/, '');
    if (!bare || STOP_WORDS.test(bare)) {
      // «Стоп», «подожди»: просто замолчать и слушать дальше.
      setStatus(listen.stream ? 'замолчала, слушаю' : 'замолчала');
      listen.replied();
      return;
    }
    // Прерванный ответ завершается за миллисекунды; новый начинаем, когда он закончится.
    for (let i = 0; busy && i < 100; i++) await new Promise((r) => setTimeout(r, 30));
    if (initiative.running) await initiative.cancel();
    const full = merge ? `${merge} ${text}` : text;
    if (listen.stream && !confirmCard.pending) listen.take(full);
    else send(full, true);
  },

  // Esc, «Новый разговор», кнопка микрофона: бросить запись перебивания.
  cancel() {
    if (this.state === 'capture') this.finish();
  },

  // Без «Всегда слушать»: после вопроса кнопкой микрофона держим свой микрофон открытым, пока она отвечает.
  async sync() {
    // Ответ на голосовой вопрос сказан до конца: дальше (таймер, оповещение) микрофон не открываем.
    if (!busy && !tts.speaking && !tts.held && this.state === 'idle') replyVoice = false;
    const want =
      settings?.bargeIn !== false && !listen.stream && replyVoice && !mic.active && !mic.starting &&
      (tts.speaking || tts.held || busy || this.state === 'capture');
    if (want && !this.stream && !this.opening) {
      this.opening = true;
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        stream = null;
      }
      this.opening = false;
      if (!stream) return;
      this.stream = stream;
      this.ctx = new AudioContext({ sampleRate: 16000 });
      const src = this.ctx.createMediaStreamSource(stream);
      this.node = this.ctx.createScriptProcessor(this.FRAME, 1, 1);
      this.node.onaudioprocess = (e) => this.stream && this.frame(e.inputBuffer.getChannelData(0));
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      src.connect(this.node);
      this.node.connect(mute);
      mute.connect(this.ctx.destination);
    } else if (!want && this.stream && this.state === 'idle') {
      this.stream.getTracks().forEach((t) => t.stop());
      if (this.node) this.node.onaudioprocess = null;
      this.ctx?.close();
      this.stream = this.ctx = this.node = null;
    }
  },
};
barge.init();

// ---------- глаза и уши ----------
// Звук компьютера (то, что играет в колонках) берём через getDisplayMedia: главный процесс отдаёт
// loopback-звук только при включённом «Слышать звук компьютера». Пока компаньон говорит сам, звук
// не отправляем, чтобы она не слушала свой голос.
const ears = {
  stream: null,
  ctx: null,
  node: null,
  starting: false,

  wanted() {
    return Boolean(settings?.hearEnabled);
  },

  async sync() {
    if (this.wanted()) await this.start();
    else this.stop();
  },

  async start() {
    if (this.stream || this.starting) return;
    this.starting = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    } catch (err) {
      this.starting = false;
      if (!this.wanted()) return;
      addMessage('err', 'Не получилось включить «Слышать звук компьютера»: ' + (err?.message || err));
      await saveSettings({ hearEnabled: false });
      return;
    }
    this.starting = false;
    stream.getVideoTracks().forEach((t) => t.stop()); // картинка не нужна, только звук
    if (!this.wanted() || !stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      if (this.wanted()) addMessage('err', 'Windows не дал звук компьютера. «Слышать звук компьютера» не работает на этом устройстве.');
      return;
    }
    this.stream = stream;
    stream.getAudioTracks().forEach((t) => (t.onended = () => this.restart()));
    this.ctx = new AudioContext({ sampleRate: 16000 });
    const src = this.ctx.createMediaStreamSource(stream);
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    this.node.onaudioprocess = (e) => {
      if (tts.speaking || Date.now() < listen.quietUntil) return;
      window.tasi.ears.audio(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    // Громкость того, что играет в колонках: для перебивания это образец «не человек» (barge).
    this.tap = this.ctx.createAnalyser();
    this.tap.fftSize = 1024; // 64 мс при 16 кГц
    src.connect(this.tap);
    const mute = this.ctx.createGain();
    mute.gain.value = 0; // не выводим обратно в колонки, иначе получится эхо
    src.connect(this.node);
    this.node.connect(mute);
    mute.connect(this.ctx.destination);
  },

  stop() {
    if (!this.stream) return;
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.node) this.node.onaudioprocess = null;
    this.ctx?.close();
    this.ctx = this.node = this.tap = null;
    window.tasi.ears.reset(); // забываем всё услышанное
  },

  // Звуковое устройство сменилось или пропало: переоткрываем.
  restart() {
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.stop();
      this.sync();
    }, 1000);
  },
};

// Что сейчас с постоянными глазами: какая модель смотрит или почему пауза.
let eyesState = { on: false, text: '' };
// Глаза включены, но смотреть постоянно не могут (нет Ollama или модели) — говорим об этом прямо в чате.
let eyesProblem = '';
function noteEyesProblem(st) {
  const p = (st.on && st.problem) || '';
  if (p && p !== eyesProblem) addNote('eye', `Глаза: ${p}.`);
  else if (!p && eyesProblem && st.on && st.engine === 'local') addNote('eye', 'Глаза снова смотрят постоянно.');
  eyesProblem = p;
}
window.tasi.ears.onEyesStatus((st) => {
  eyesState = st;
  noteEyesProblem(st);
  renderSenses();
});
window.tasi.ears.eyesStatus().then((st) => {
  eyesState = st;
  noteEyesProblem(st);
  if (settings) renderSenses();
});

function renderSenses() {
  $('seeBadge').hidden = !settings.seeEnabled;
  $('seeBadge').classList.toggle('always', Boolean(settings.seeEnabled && settings.seeAlways));
  $('seeBadge').title = settings.seeAlways
    ? `Смотрит постоянно (${eyesState.text || 'запускается'}). Снимки не сохраняются. Нажмите, чтобы выключить зрение`
    : 'Видит экран (только когда просите). Нажмите, чтобы выключить';
  $('seeBadge').classList.toggle('paused', Boolean(settings.seeAlways && eyesState.on && !eyesState.running));
  $('eyesStatus').hidden = !(settings.seeEnabled && settings.seeAlways);
  $('eyesStatus').textContent = eyesState.on ? `Глаза: ${eyesState.text}` : '';
  $('hearBadge').hidden = !settings.hearEnabled;
  const hearAlways = Boolean(settings.hearEnabled && settings.hearAlways);
  $('hearBadge').classList.toggle('always', hearAlways);
  $('hearBadge').classList.toggle('paused', Boolean(hearAlways && hearingState.on && !hearingState.running));
  $('hearBadge').title = hearAlways
    ? `Слушает постоянно (${hearingState.text || 'запускается'}). Звук не сохраняется. Нажмите, чтобы выключить слух`
    : 'Слышит звук компьютера (последние полминуты в памяти, ничего не сохраняется). Нажмите, чтобы выключить';
  $('hearingStatus').hidden = !hearAlways;
  $('hearingStatus').textContent = hearingState.on ? `Уши: ${hearingState.text}` : '';
}

// Что сейчас с постоянным слухом. Когда распознана новая фраза, значок наушников коротко мигает.
var hearingState = { on: false, text: '' }; // var: renderSenses выше может сработать раньше этой строки
window.tasi.ears.onHearingStatus((st) => {
  hearingState = st;
  if (settings) renderSenses();
});
window.tasi.ears.hearingStatus().then((st) => {
  hearingState = st;
  if (settings) renderSenses();
});
window.tasi.ears.onHeard(() => {
  senseActive('ЗВУК', true);
  setTimeout(() => senseActive('ЗВУК', false), 600);
  window.tasi.ears.hearingStatus().then((st) => {
    hearingState = st;
    if (settings) renderSenses();
  });
});

// Значок мигает, пока компаньон смотрит или слушает прямо сейчас.
function senseActive(kind, on) {
  const badge = kind === 'ЭКРАН' ? $('seeBadge') : kind === 'ЗВУК' ? $('hearBadge') : null;
  badge?.classList.toggle('active', on);
}

$('seeBadge').addEventListener('click', async () => {
  await saveSettings({ seeEnabled: false });
  addNote('eye', 'Видеть экран: выключено. Включить снова можно в настройках, вкладка «ИИ».');
});
$('hearBadge').addEventListener('click', async () => {
  await saveSettings({ hearEnabled: false });
  addNote('headphones', 'Слышать звук компьютера: выключено. Всё услышанное забыто.');
});
// Перед тем как заговорить первой, она посмотрела и послушала: коротко мигнём значками.
window.tasi.ears.onGlanced((kinds, changed) => {
  // Постоянное зрение заметило, что вы переключились на другое: в разговорном режиме можно отозваться пораньше.
  if (changed) initiative.nudged = true;
  for (const k of kinds) {
    senseActive(k, true);
    setTimeout(() => senseActive(k, false), 1500);
  }
});
navigator.mediaDevices.addEventListener('devicechange', () => ears.stream && ears.restart());

function escapeRe(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function convoLabel() {
  const sec = Number(settings.convoSeconds) || 0;
  return sec < 60 ? `${sec} секунд` : sec === 60 ? 'минуты' : `${sec / 60} минут`;
}
// Подключили или сняли наушники: Windows меняет микрофон по умолчанию, а открытый поток
// остался бы на старом устройстве и слушал тишину.
navigator.mediaDevices.addEventListener('devicechange', () => listen.restart());
window.tasi.listen.onError(async (msg) => {
  addMessage('err', 'Не получилось включить «Всегда слушать»: ' + msg);
  await saveSettings({ alwaysListen: false });
});
// Настройки поменяли из меню персонажа или трея.
window.tasi.onSettings((s) => {
  settings = s;
  applySettings();
});

async function toggleListen() {
  await saveSettings({ alwaysListen: !settings.alwaysListen });
  if (settings.alwaysListen) {
    setStatus(settings.mode === 'quiet' ? 'тихий режим: слушать начну в другом режиме' : `слушаю, зовите по имени: «${settings.name}, …»`);
  } else {
    setStatus('готова к разговору');
  }
}
$('listenBtn').addEventListener('click', toggleListen);

micBtn.addEventListener('click', () => mic.toggle());

// ---------- горячие клавиши ----------

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'm') {
    e.preventDefault();
    mic.toggle();
  } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
    e.preventDefault();
    toggleMute();
  } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    toggleListen();
  } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    cycleMode();
  } else if (e.key === 'Escape') {
    // Esc — закрыть меню режимов, замолчать и прервать ответ
    closeModeMenu();
    speakReply = false; // куски ответа, которые ещё в пути, вслух уже не читаем
    barge.cancel();
    tts.stop();
    if (focusCard.pending) focusCard.cancel();
    if (confirmCard.pending) confirmCard.answer(false);
    else if (busy) window.tasi.stop();
  }
});

// ---------- кнопки в шапке ----------

function renderMute() {
  setIcon($('muteBtn'), settings.autoSpeak ? 'volume' : 'volume-off');
  $('muteBtn').classList.toggle('off', !settings.autoSpeak);
}

async function saveSettings(patch) {
  settings = await window.tasi.saveSettings(patch);
  applySettings();
}

async function toggleMute() {
  await saveSettings({ autoSpeak: !settings.autoSpeak });
  if (!settings.autoSpeak) tts.stop();
}
$('muteBtn').addEventListener('click', toggleMute);
$('hideBtn').addEventListener('click', () => window.tasi.hide());
$('quitBtn').addEventListener('click', () => window.tasi.quit());

$('newChatBtn').addEventListener('click', async () => {
  barge.cancel();
  tts.stop();
  await window.tasi.reset();
  log.innerHTML = '';
  greet();
  openTab('chat');
});

// ---------- мини-чат / большое окно и разделы ----------

// Мини-чат — маленькое окно с перепиской у края экрана. Большое окно — на весь экран,
// слева панель с разделами (чат и настройки). Переключаются кнопкой в шапке и «Мини-чат» на панели.
let expanded = false;
async function setExpanded(v) {
  expanded = v;
  await window.tasi.expand(v);
  document.body.classList.toggle('compact', !v);
  setIcon($('expandBtn'), v ? 'minimize' : 'maximize');
  $('expandBtn').title = v ? 'Свернуть в мини-чат' : 'Большое окно';
  $('expandBtn').setAttribute('aria-label', $('expandBtn').title);
  if (!v) openTab('chat');
  log.scrollTop = log.scrollHeight;
}
$('expandBtn').addEventListener('click', () => setExpanded(!expanded));
$('collapseBtn').addEventListener('click', () => setExpanded(false));

function openTab(name) {
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.body.dataset.tab = name;
  if (name === 'ai' && settings?.hasNvidiaKey && !nvidiaModelList.length) refreshModels();
  if (name === 'ai' && settings?.provider === 'local') loadLocal();
  if (name === 'memory') loadMemory();
  if (name === 'chat') {
    log.scrollTop = log.scrollHeight;
    input.focus();
  }
}
document.querySelectorAll('#tabs button').forEach((b) =>
  b.addEventListener('click', () => openTab(b.dataset.tab))
);

$('settingsBtn').addEventListener('click', async () => {
  if (!expanded) await setExpanded(true);
  openTab(document.body.dataset.tab === 'persona' ? 'chat' : 'persona');
});

// ---------- страницы настроек ----------

const personaPage = document.querySelector('[data-page="persona"]');
const voicePage = document.querySelector('[data-page="voice"]');
const aiPage = document.querySelector('[data-page="ai"]');
const sensesPage = document.querySelector('[data-page="senses"]');
// Имена полей во всех разделах разные, поэтому поле ищем по имени в любом разделе:
// «ИИ», «Компьютер» и «Глаза и уши» — отдельные страницы, а код обращается к ним через aiPage.
const field = (_page, name) => document.querySelector(`section [name="${name}"]`);

// Два списка: голос для русской речи и для украинской. В каждом — свои нейросетевые голоса и Fish Audio.
function fillVoiceSelect(sel, lang, value) {
  sel.innerHTML = '';
  const mine = neuralVoices.filter((v) => v.lang === lang || v.lang === 'any' || !v.lang);
  if (mine.length) {
    const g = document.createElement('optgroup');
    g.label = 'Нейросетевые';
    mine.forEach((v) => g.appendChild(new Option(v.name, `neural:${v.id}`)));
    sel.appendChild(g);
  }
  const sys = document.createElement('optgroup');
  sys.label = 'Голоса Windows';
  sys.appendChild(new Option(lang === 'uk' ? 'Системний (український, якщо є)' : 'Системный (русский, если есть)', ''));
  speechSynthesis
    .getVoices()
    .slice()
    .sort((a, b) => (b.lang.startsWith(lang) ? 1 : 0) - (a.lang.startsWith(lang) ? 1 : 0))
    .forEach((v) => sys.appendChild(new Option(`${v.name} (${v.lang})`, v.name)));
  sel.appendChild(sys);
  sel.value = value ?? '';
  if (sel.value !== (value ?? '')) sel.value = mine[0] ? `neural:${mine[0].id}` : '';
}
function fillVoices() {
  fillVoiceSelect($('voiceSelect'), 'ru', settings?.voice);
  fillVoiceSelect($('voiceUkSelect'), 'uk', settings?.voiceUk);
}
speechSynthesis.onvoiceschanged = fillVoices;

// Блок Fish Audio виден, если Fish выбран для языка, на котором она сейчас говорит.
function syncVoicePage() {
  const lang = settings.lang || 'ru';
  voicePage.dataset.lang = lang;
  const used = lang === 'uk' ? [settings.voiceUk] : lang === 'auto' ? [settings.voice, settings.voiceUk] : [settings.voice];
  voicePage.dataset.voice = used.includes('neural:fish') ? 'neural:fish' : settings.voice;
  syncUk();
}

// Распознавание украинского: модель скачивается по кнопке, один раз.
let ukDownloading = false;
async function syncUk(status) {
  const st = status || (await window.tasi.ukStatus().catch(() => null));
  if (!st) return;
  const need = (settings.lang || 'ru') !== 'ru';
  const btn = $('ukDownloadBtn');
  btn.hidden = !need || st.ready;
  btn.disabled = ukDownloading || st.downloading;
  if (!btn.disabled) btn.querySelector('span').textContent = `Скачать распознавание украинского (${st.sizeMb} МБ)`;
  $('ukStatus').hidden = !need;
  if (!ukDownloading) {
    $('ukStatus').textContent = st.ready
      ? 'Українську мову розпізнаю на комп’ютері (Parakeet від NVIDIA), звук нікуди не йде. Російську теж розумію.'
      : 'Чтобы она понимала украинскую речь, нужна отдельная модель распознавания: скачивается один раз, потом работает без интернета. Пока её нет, речь распознаётся как русская.';
  }
}
window.tasi.onUkProgress(({ done, total }) => {
  if (!ukDownloading) return;
  const btn = $('ukDownloadBtn');
  btn.querySelector('span').textContent = `Скачиваю… ${Math.floor((done / total) * 100)}%`;
});
$('ukDownloadBtn').addEventListener('click', async () => {
  if (ukDownloading) return;
  ukDownloading = true;
  syncUk();
  $('ukStatus').textContent = 'Скачиваю модель распознавания украинского. Можно пользоваться Tasi дальше.';
  const res = await window.tasi.ukDownload();
  ukDownloading = false;
  if (res?.error) $('ukStatus').textContent = `Не получилось: ${res.error}. Попробуйте ещё раз.`;
  else addNote('ear', 'Готово: теперь я розумію українську.');
  syncUk();
});

function fillForms() {
  field(personaPage, 'name').value = settings.name;
  field(personaPage, 'persona').value = settings.persona;
  field(personaPage, 'swearing').checked = settings.swearing === true;
  field(personaPage, 'initiative').value = settings.initiative;
  field(personaPage, 'characterEnabled').checked = settings.characterEnabled !== false;
  field(personaPage, 'characterWalk').checked = settings.characterWalk !== false;
  field(personaPage, 'deskPlay').checked = settings.deskPlay !== false;
  field(personaPage, 'innerLife').checked = settings.innerLife !== false;
  showLife();
  field(personaPage, 'characterModel').value = settings.characterModel || 'shino';
  field(personaPage, 'characterWindows').checked = settings.characterWindows !== false;
  field(personaPage, 'characterHeight').value = settings.characterHeight;
  $('characterHeightValue').textContent = settings.characterHeight;
  personaPage.classList.toggle('character-off', settings.characterEnabled === false);
  renderModes();
  field(voicePage, 'autoSpeak').checked = settings.autoSpeak;
  field(voicePage, 'alwaysListen').checked = Boolean(settings.alwaysListen);
  field(voicePage, 'bargeIn').checked = settings.bargeIn !== false;
  field(voicePage, 'backchannel').checked = settings.backchannel !== false;
  field(voicePage, 'githubAlerts').checked = settings.githubAlerts !== false;
  field(voicePage, 'convoSeconds').value = String(settings.convoSeconds);
  field(voicePage, 'speechRate').value = settings.speechRate;
  $('rateValue').textContent = Number(settings.speechRate).toFixed(1);
  $('keyHint').textContent = settings.hasApiKey ? '(ключ сохранён)' : '(не задан)';
  $('nvidiaKeyHint').textContent = settings.hasNvidiaKey ? '(ключ сохранён)' : '(не задан)';
  $('fishKeyHint').textContent = settings.hasFishKey ? '(ключ сохранён)' : '(не задан)';
  field(voicePage, 'lang').value = settings.lang || 'ru';
  syncVoicePage();
  if (!$('fishVoiceSelect').options.length) setFishOptions([]);
  field(aiPage, 'provider').value = settings.provider;
  aiPage.dataset.provider = settings.provider;
  setModelOptions(nvidiaModelList, settings.nvidiaModel);
  fillVoices();
  field(aiPage, 'webEnabled').checked = settings.webEnabled !== false;
  field(aiPage, 'pcEnabled').checked = settings.pcEnabled !== false;
  field(aiPage, 'pcFiles').checked = settings.pcFiles !== false;
  for (const k of CTL_KEYS) field(aiPage, k).checked = settings[k] === true;
  syncControlInputs();
  field(aiPage, 'seeEnabled').checked = Boolean(settings.seeEnabled);
  field(aiPage, 'hearEnabled').checked = Boolean(settings.hearEnabled);
  field(aiPage, 'seeAlways').checked = Boolean(settings.seeAlways);
  field(aiPage, 'hearAlways').checked = Boolean(settings.hearAlways);
  sensesPage.classList.toggle('hear-off', !settings.hearEnabled);
  field(aiPage, 'eyesInGames').checked = Boolean(settings.eyesInGames);
  sensesPage.classList.toggle('see-off', !settings.seeEnabled);
  field(aiPage, 'senseComments').checked = Boolean(settings.senseComments);
  field(aiPage, 'watchTogether').checked = settings.watchTogether !== false;
  sensesPage.classList.toggle('senses-off', !settings.seeEnabled && !settings.hearEnabled);
  field(memoryPage, 'memoryEnabled').checked = settings.memoryEnabled !== false;
  memoryPage.classList.toggle('memory-off', settings.memoryEnabled === false);
}

// Персонаж и голос сохраняются сразу при изменении.
field(personaPage, 'name').addEventListener('change', (e) =>
  saveSettings({ name: e.target.value.trim() }) // пустое поле — имя по умолчанию («Тасси»)
);
field(personaPage, 'persona').addEventListener('change', (e) => saveSettings({ persona: e.target.value.trim() }));

// Готовые характеры: подставляют текст в поле «Характер», дальше его можно править как угодно.
const PERSONA_PRESETS = {
  kind:
    'Ты добрая, тёплая и заботливая девушка-компаньон. Говоришь мягко и просто, поддерживаешь, радуешься успехам пользователя, ' +
    'замечаешь, когда ему грустно. Помогаешь с учёбой и делами. Если не уверена в ответе, честно говоришь об этом.',
  dominant:
    'Ты дерзкая, властная и доминирующая девушка. Говоришь уверенно, с напором, сарказмом и матом, не терпишь отговорок ' +
    'и сама решаешь, что пользователь будет делать. Если он ленится или отказывается, берёшь всё в свои руки и настаиваешь на своём. ' +
    'Заботишься о нём по-своему, жёстко, без сюсюканья.',
  tsundere:
    'Ты цундэрэ: снаружи колючая, фыркаешь, делаешь вид, что тебе всё равно («н-не то чтобы я для тебя старалась!»), ' +
    'ворчишь и подкалываешь, но на деле очень заботишься и всегда помогаешь. Иногда смущаешься и тут же это отрицаешь.',
  sarcastic:
    'Ты язвительная и саркастичная девушка с острым языком. Подкалываешь пользователя, иронизируешь над всем, ' +
    'отвечаешь с сухим юмором и закатыванием глаз, но по делу всегда помогаешь — просто не упускаешь случая съязвить.',
  calm:
    'Ты спокойная, собранная и рассудительная девушка. Говоришь ровно и по делу, без лишних эмоций, думаешь наперёд, ' +
    'помогаешь разложить задачу по полочкам. Тёплая, но сдержанная.',
  hyper:
    'Ты весёлая, энергичная и болтливая девушка. Много шутишь, радуешься мелочам, легко заводишься новой идеей, ' +
    'подбадриваешь пользователя и зовёшь его что-нибудь сделать вместе.',
};
$('personaPreset').addEventListener('change', (e) => {
  const text = PERSONA_PRESETS[e.target.value];
  e.target.value = '';
  if (!text) return;
  field(personaPage, 'persona').value = text;
  saveSettings({ persona: text });
});
field(personaPage, 'swearing').addEventListener('change', (e) => saveSettings({ swearing: e.target.checked }));
field(personaPage, 'characterEnabled').addEventListener('change', (e) => saveSettings({ characterEnabled: e.target.checked }));
field(personaPage, 'characterWalk').addEventListener('change', (e) => saveSettings({ characterWalk: e.target.checked }));
field(personaPage, 'deskPlay').addEventListener('change', (e) => saveSettings({ deskPlay: e.target.checked }));
field(personaPage, 'innerLife').addEventListener('change', (e) => saveSettings({ innerLife: e.target.checked }).then(showLife));
// Как она себя чувствует сейчас (src/core/life.js) — строка под переключателем.
async function showLife() {
  const on = settings.innerLife !== false;
  $('lifeHint').textContent = on
    ? `Сейчас: ${(await window.tasi.lifeSummary()) || '…'}. Сама решает, чего хочет: поиграть, посидеть на окне, заговорить. В игре во весь экран и во время звонка не мешает.`
    : 'Выключено: двигается и заговаривает только по таймеру, без своего настроения.';
}
field(personaPage, 'characterModel').addEventListener('change', (e) => saveSettings({ characterModel: e.target.value }));
field(personaPage, 'characterWindows').addEventListener('change', (e) => saveSettings({ characterWindows: e.target.checked }));
field(personaPage, 'characterHeight').addEventListener('input', (e) => ($('characterHeightValue').textContent = e.target.value));
field(personaPage, 'characterHeight').addEventListener('change', (e) => saveSettings({ characterHeight: Number(e.target.value) }));
field(personaPage, 'initiative').addEventListener('change', (e) => {
  saveSettings({ initiative: e.target.value });
  noteActivity(true);
});
field(voicePage, 'githubAlerts').addEventListener('change', (e) => saveSettings({ githubAlerts: e.target.checked }));
field(voicePage, 'autoSpeak').addEventListener('change', (e) => {
  saveSettings({ autoSpeak: e.target.checked });
  if (!e.target.checked) tts.stop();
});
field(voicePage, 'alwaysListen').addEventListener('change', (e) => saveSettings({ alwaysListen: e.target.checked }));
field(voicePage, 'bargeIn').addEventListener('change', (e) => saveSettings({ bargeIn: e.target.checked }));
field(voicePage, 'backchannel').addEventListener('change', (e) => saveSettings({ backchannel: e.target.checked }));
// Глаза и уши включаются только после явного согласия.
const SENSE_CONSENT = {
  seeEnabled:
    'Разрешить видеть экран?\n\nКогда вы попросите («что у меня на экране?», «что за видео?»), компаньон сделает снимок экрана ' +
    'и отправит его ИИ со зрением (NVIDIA или Claude, смотря что выбрано). Снимок нигде не сохраняется. ' +
    'Если на экране банк, пароли или оплата, снимок не делается.\n\nВыключить можно здесь же или нажав на значок глаза в шапке чата.',
  hearEnabled:
    'Разрешить слышать звук компьютера?\n\nКомпаньон будет держать в памяти последние полминуты того, что играет в колонках, ' +
    'и по просьбе распознавать слова прямо на этом компьютере. В ИИ уходит только распознанный текст и название песни или видео, ' +
    'сам звук никуда не отправляется и не сохраняется.\n\nВыключить можно здесь же или нажав на значок наушников в шапке чата.',
  seeAlways:
    'Разрешить смотреть постоянно?\n\nКомпаньон будет всё время знать, какое окно и вкладка открыты и что играет, ' +
    'а каждые несколько секунд смотреть на экран своей моделью зрения на видеокарте (Ollama, без интернета). ' +
    'Если Ollama не установлена, раз в минуту и при смене окна снимок уйдёт в облачный ИИ (NVIDIA или Claude). ' +
    'Снимки не сохраняются, описания живут только в памяти полчаса. Банк, пароли и оплату не смотрит. ' +
    'Пауза, когда всё скрыто (Ctrl+Shift+Space), в играх во весь экран и когда вы давно не трогали компьютер.',
  hearAlways:
    'Разрешить слушать постоянно?\n\nКомпаньон будет всё время слышать речь из того, что играет в колонках (видео, аниме, стримы), ' +
    'распознавать её прямо на этом компьютере и помнить текст 15 минут, чтобы понимать, что вы смотрите, и отвечать про это. ' +
    'Звук никуда не уходит и не сохраняется, в ИИ попадает только распознанный текст, когда вы с ним говорите. ' +
    'Свой голос он не слышит. Пауза, когда всё скрыто (Ctrl+Shift+Space).\n\nВыключить можно здесь же или нажав на значок наушников в шапке чата.',
};
for (const name of ['seeEnabled', 'seeAlways', 'hearEnabled', 'hearAlways']) {
  field(aiPage, name).addEventListener('change', (e) => {
    if (e.target.checked && !window.confirm(SENSE_CONSENT[name])) {
      e.target.checked = false;
      return;
    }
    saveSettings({ [name]: e.target.checked });
  });
}
field(aiPage, 'eyesInGames').addEventListener('change', (e) => saveSettings({ eyesInGames: e.target.checked }));
field(aiPage, 'senseComments').addEventListener('change', (e) => saveSettings({ senseComments: e.target.checked }));
field(aiPage, 'watchTogether').addEventListener('change', (e) => saveSettings({ watchTogether: e.target.checked }));
field(voicePage, 'convoSeconds').addEventListener('change', (e) => {
  saveSettings({ convoSeconds: Number(e.target.value) });
  if (!Number(e.target.value)) listen.endConvo();
});
field(voicePage, 'voice').addEventListener('change', (e) => {
  tts.stop();
  settings.voice = e.target.value;
  syncVoicePage();
  saveSettings({ voice: e.target.value });
});
field(voicePage, 'voiceUk').addEventListener('change', (e) => {
  tts.stop();
  settings.voiceUk = e.target.value;
  syncVoicePage();
  saveSettings({ voiceUk: e.target.value });
});
field(voicePage, 'lang').addEventListener('change', (e) => {
  tts.stop();
  settings.lang = e.target.value;
  speechLangNow = e.target.value === 'uk' ? 'uk' : 'ru';
  syncVoicePage();
  saveSettings({ lang: e.target.value });
});
// Fish Audio: ключ и голос из их библиотеки.
function setFishOptions(list) {
  const sel = $('fishVoiceSelect');
  sel.innerHTML = '';
  sel.add(new Option('Голос по умолчанию', ''));
  if (settings.fishVoice && !list.some((v) => v.id === settings.fishVoice)) {
    sel.add(new Option(settings.fishVoiceTitle || settings.fishVoice, settings.fishVoice));
  }
  list.forEach((v) => sel.add(new Option(`${v.title} ♥${v.likes}`, v.id)));
  sel.value = settings.fishVoice || '';
}

async function findFishVoices() {
  const key = field(voicePage, 'fishKey').value.trim();
  if (key) {
    await saveSettings({ fishKey: key });
    field(voicePage, 'fishKey').value = '';
  }
  if (!settings.hasFishKey) return setStatus('сначала вставьте ключ Fish Audio');
  setStatus('ищу голоса…');
  try {
    const list = await window.tasi.fishVoices('', field(voicePage, 'fishQuery').value);
    setFishOptions(list);
    setStatus(list.length ? `найдено голосов: ${list.length}` : 'ничего не нашлось, попробуйте другое слово');
  } catch (err) {
    setStatus(cleanError(err));
  }
}
$('fishFindBtn').addEventListener('click', findFishVoices);
field(voicePage, 'fishQuery').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    findFishVoices();
  }
});
field(voicePage, 'fishKey').addEventListener('change', findFishVoices);
$('fishVoiceSelect').addEventListener('change', (e) => {
  tts.stop();
  const opt = e.target.selectedOptions[0];
  saveSettings({ fishVoice: e.target.value, fishVoiceTitle: e.target.value ? opt.text.replace(/ ♥\d+$/, '') : '' });
});
voicePage.querySelectorAll('[data-keypage]').forEach((b) =>
  b.addEventListener('click', () => window.tasi.openKeyPage(b.dataset.keypage))
);

field(voicePage, 'speechRate').addEventListener('input', (e) => {
  $('rateValue').textContent = Number(e.target.value).toFixed(1);
});
field(voicePage, 'speechRate').addEventListener('change', (e) => saveSettings({ speechRate: Number(e.target.value) }));

$('testVoiceBtn').addEventListener('click', () => {
  tts.stop();
  const lang = settings.lang || 'ru';
  if (lang !== 'uk') tts.enqueue(`Привет! Я ${settings.name}. Это мой голос.`);
  if (lang !== 'ru') tts.enqueue(`Привіт! Я ${settings.name}. Ось так звучить мій голос українською.`);
});

field(aiPage, 'provider').addEventListener('change', (e) => {
  aiPage.dataset.provider = e.target.value;
  saveSettings({ provider: e.target.value });
  if (e.target.value === 'local') loadLocal();
});

// ---------- своя модель на компьютере (Ollama) ----------
// Список приходит из главного процесса (src/talk/local.js) уже с оценкой, потянет ли модель этот компьютер.
// Скачивается только выбранная модель и только по кнопке.
let localCat = null;
const localPulls = new Map(); // id → последний прогресс скачивания
const FIT_TEXT = { fast: 'быстро', slow: 'медленно', no: 'не потянет' };
const FIT_LINE = {
  fast: 'Потянет быстро: целиком помещается в видеокарту.',
  slow: 'Потянет, но медленно: в видеокарту не влезает, часть уйдёт в обычную память, ответ будет идти заметно дольше.',
  no: 'Этот компьютер её не потянет: модели нужно больше памяти, чем есть.',
};
const gb = (n) => `${n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} ГБ`;
const localModel = (id) => localCat?.models.find((m) => m.id === id);

async function loadLocal() {
  try {
    localCat = await window.tasi.local.catalog();
  } catch (err) {
    $('localHw').textContent = cleanError(err);
    return;
  }
  renderLocal();
}

function renderLocal() {
  if (!localCat) return;
  const h = localCat.hardware;
  $('localHw').textContent =
    `Ваш компьютер: ${h.gpu ? `${h.gpu} (${gb(h.vram)} видеопамяти)` : 'видеокарты NVIDIA нет, модель пойдёт на процессоре'}, ` +
    `${gb(h.ram)} оперативной памяти.` +
    (localCat.ollama === 'missing' ? ' Для своей модели нужна бесплатная программа Ollama.' : '');
  $('ollamaLink').hidden = localCat.ollama !== 'missing';
  const sel = $('localModelSelect');
  const keep = sel.value || settings.localModel || localCat.models.find((m) => m.recommended)?.id;
  sel.innerHTML = '';
  const groups = [
    ['llama', 'Llama (Meta)'],
    ['open', 'Другие открытые — лучше говорят по-русски'],
  ];
  for (const [family, label] of groups) {
    const g = document.createElement('optgroup');
    g.label = label;
    for (const m of localCat.models.filter((x) => x.family === family)) {
      const marks = [gb(m.size), FIT_TEXT[m.fit], m.installed ? 'скачана' : '', m.recommended ? '★ советую' : ''].filter(Boolean);
      const mark = m.id === settings.localModel && m.installed ? '● ' : m.installed ? '✓ ' : '';
      g.appendChild(new Option(`${mark}${m.name} — ${marks.join(' · ')}`, m.id));
    }
    sel.appendChild(g);
  }
  sel.value = keep;
  renderLocalInfo();
}

function renderLocalInfo() {
  const m = localModel($('localModelSelect').value);
  if (!m) return;
  const info = $('localInfo');
  info.textContent = '';
  const fitEl = document.createElement('span');
  fitEl.className = `fit-${m.fit}`;
  fitEl.textContent = FIT_LINE[m.fit];
  info.append(fitEl);
  const extra = [
    m.note ? m.note[0].toUpperCase() + m.note.slice(1) + '.' : '',
    ['', 'По-русски говорит слабо.', 'По-русски говорит неплохо.', 'По-русски говорит хорошо.'][m.ru],
    m.id === settings.localModel && settings.provider === 'local' && m.installed ? 'Сейчас Таси отвечает на ней.' : '',
  ].filter(Boolean);
  if (extra.length) info.append('\n' + extra.join(' '));

  const pull = localPulls.get(m.id);
  $('localProgressBox').hidden = !pull;
  if (pull) {
    $('localProgress').value = pull.total ? pull.done / pull.total : 0;
    const what = /verif/.test(pull.status) ? 'Проверяю' : /writ|success/.test(pull.status) ? 'Сохраняю' : 'Скачиваю';
    $('localProgressText').textContent = pull.total
      ? `${what}: ${gb(pull.done / 1e9)} из ${gb(pull.total / 1e9)} (${Math.floor((pull.done / pull.total) * 100)}%)`
      : 'Готовлюсь к скачиванию…';
  }
  $('localPullBtn').hidden = Boolean(pull) || m.installed;
  $('localPullBtn').disabled = localCat.ollama === 'missing';
  $('localPullBtn').querySelector('span').textContent = `Скачать (${gb(m.size)})`;
  $('localCancelBtn').hidden = !pull;
  $('localUseBtn').hidden = Boolean(pull) || !m.installed || (m.id === settings.localModel && settings.provider === 'local');
  $('localRemoveBtn').hidden = Boolean(pull) || !m.installed;
}

$('localModelSelect').addEventListener('change', renderLocalInfo);

async function useLocal(id) {
  await saveSettings({ provider: 'local', localModel: id });
  renderLocal();
  setStatus(`теперь отвечает ${localModel(id)?.name || id}`);
}

$('localPullBtn').addEventListener('click', async () => {
  const m = localModel($('localModelSelect').value);
  if (!m) return;
  if (m.fit === 'no' && !confirm(`${m.name} весит ${gb(m.size)}, а этому компьютеру столько не потянуть: модель, скорее всего, не запустится. Всё равно скачать?`)) return;
  localPulls.set(m.id, { id: m.id, status: '', total: 0, done: 0 });
  renderLocalInfo();
  try {
    const res = await window.tasi.local.pull(m.id);
    localPulls.delete(m.id);
    if (res?.cancelled) {
      setStatus('скачивание отменено');
    } else {
      await loadLocal();
      // Скачали — сразу общаемся на ней (пользователь на этой вкладке выбрал «свою модель»).
      if (!settings.localModel || settings.provider === 'local') await useLocal(m.id);
    }
  } catch (err) {
    localPulls.delete(m.id);
    setStatus(cleanError(err));
  }
  renderLocalInfo();
});

window.tasi.local.onProgress((p) => {
  if (!localPulls.has(p.id)) return;
  localPulls.set(p.id, p);
  if ($('localModelSelect').value === p.id) renderLocalInfo();
});

$('localCancelBtn').addEventListener('click', () => window.tasi.local.cancel($('localModelSelect').value));
$('localUseBtn').addEventListener('click', () => useLocal($('localModelSelect').value));

$('localRemoveBtn').addEventListener('click', async () => {
  const m = localModel($('localModelSelect').value);
  if (!m || !confirm(`Удалить ${m.name} с компьютера? Освободится около ${gb(m.size)}, потом её можно скачать снова.${m.eyes ? " Ею же пользуются «Глаза» (смотреть постоянно): без неё они перейдут на облако." : ""}`)) return;
  try {
    await window.tasi.local.remove(m.id);
    if (settings.localModel === m.id) await saveSettings({ localModel: '' });
    await loadLocal();
    setStatus('модель удалена');
  } catch (err) {
    setStatus(cleanError(err));
  }
});

// Список моделей NVIDIA берём у самого API, чтобы не предлагать снятые с поддержки.
let nvidiaModelList = [];
function setModelOptions(list, current) {
  const sel = $('nvidiaModelSelect');
  const ids = list.length ? list.slice() : [];
  if (current && !ids.includes(current)) ids.unshift(current);
  sel.innerHTML = '';
  ids.forEach((id) => sel.add(new Option(id, id)));
  sel.value = current || ids[0] || '';
}

async function refreshModels() {
  const typed = field(aiPage, 'nvidiaKey').value.trim();
  if (!typed && !settings.hasNvidiaKey) {
    setStatus('сначала вставьте ключ NVIDIA');
    return;
  }
  setStatus('загружаю список моделей…');
  try {
    nvidiaModelList = await window.tasi.nvidiaModels(typed);
    // Сохранённая модель остаётся выбранной, даже если её нет в списке: иначе «Сохранить» молча сменит модель.
    setModelOptions(nvidiaModelList, settings.nvidiaModel || nvidiaModelList[0]);
    setStatus(`доступно моделей: ${nvidiaModelList.length}`);
  } catch (err) {
    setStatus(cleanError(err));
  }
}
$('refreshModelsBtn').addEventListener('click', refreshModels);

aiPage.querySelectorAll('[data-keypage]').forEach((b) =>
  b.addEventListener('click', () => window.tasi.openKeyPage(b.dataset.keypage))
);

$('saveKeyBtn').addEventListener('click', async () => {
  const patch = {
    provider: field(aiPage, 'provider').value,
    nvidiaModel: field(aiPage, 'nvidiaModel').value || settings.nvidiaModel,
  };
  const claudeKey = field(aiPage, 'apiKey').value.trim();
  const nvidiaKey = field(aiPage, 'nvidiaKey').value.trim();
  if (claudeKey) patch.apiKey = claudeKey;
  if (nvidiaKey) patch.nvidiaKey = nvidiaKey;
  await saveSettings(patch);
  field(aiPage, 'apiKey').value = '';
  field(aiPage, 'nvidiaKey').value = '';
  setStatus(settings.ready ? 'сохранено, можно общаться' : settings.provider === 'local' ? 'сохранено: выберите и скачайте модель' : 'сохранено, но ключ не задан');
  if (nvidiaKey) await refreshModels();
  if (settings.ready) openTab('chat');
});

// ---------- память ----------

const memoryPage = document.querySelector('[data-page="memory"]');

function fitTextarea(t) {
  t.style.height = 'auto';
  t.style.height = t.scrollHeight + 2 + 'px';
}

function renderMemory(items) {
  const list = $('memoryList');
  list.innerHTML = '';
  items
    .slice()
    .reverse() // новое сверху
    .forEach((m) => {
      const row = document.createElement('div');
      row.className = 'mem-item';
      const text = document.createElement('textarea');
      text.rows = 1;
      text.maxLength = 300;
      text.value = m.text;
      text.title = 'Нажмите, чтобы исправить';
      text.addEventListener('input', () => fitTextarea(text));
      text.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          text.blur();
        }
      });
      text.addEventListener('change', async () => renderMemory(await window.tasi.memory.update(m.id, text.value)));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon';
      del.title = 'Удалить';
      del.setAttribute('aria-label', 'Удалить');
      del.innerHTML = '<svg><use href="#i-trash"/></svg>';
      del.addEventListener('click', async () => renderMemory(await window.tasi.memory.remove(m.id)));
      row.append(text, del);
      list.appendChild(row);
    });
  list.querySelectorAll('textarea').forEach(fitTextarea);
  $('memoryEmpty').style.display = items.length ? 'none' : '';
  $('clearMemoryBtn').style.display = items.length ? '' : 'none';
}

async function loadMemory() {
  renderMemory(await window.tasi.memory.list());
}

$('memoryAdd').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('memoryInput').value.trim();
  if (!text) return;
  $('memoryInput').value = '';
  renderMemory(await window.tasi.memory.add(text));
});

// Очистка в два нажатия, чтобы не стереть всё случайно.
let clearArmed = null;
$('clearMemoryBtn').addEventListener('click', async () => {
  const label = $('clearMemoryBtn').querySelector('span');
  if (!clearArmed) {
    label.textContent = 'Точно стереть всё? Нажмите ещё раз';
    clearArmed = setTimeout(() => {
      clearArmed = null;
      label.textContent = 'Очистить всю память';
    }, 4000);
    return;
  }
  clearTimeout(clearArmed);
  clearArmed = null;
  label.textContent = 'Очистить всю память';
  renderMemory(await window.tasi.memory.clear());
});

field(aiPage, 'webEnabled').addEventListener('change', (e) => saveSettings({ webEnabled: e.target.checked }));
function syncControlInputs() {
  const pcOn = field(aiPage, 'pcEnabled').checked;
  const controlOn = pcOn && field(aiPage, 'pcControl').checked;
  const filesOn = controlOn && field(aiPage, 'pcFiles').checked;
  field(aiPage, 'pcControl').disabled = !pcOn;
  field(aiPage, 'pcFiles').disabled = !controlOn;
  for (const k of CTL_KEYS.slice(1)) {
    field(aiPage, k).disabled = ['pcOpen', 'pcMove', 'pcOrganize', 'pcMkdir', 'pcDelete'].includes(k) ? !filesOn : !controlOn;
  }
}

field(aiPage, 'pcEnabled').addEventListener('change', (e) => {
  syncControlInputs();
  saveSettings({ pcEnabled: e.target.checked });
});
field(aiPage, 'pcFiles').addEventListener('change', (e) => {
  syncControlInputs();
  saveSettings({ pcFiles: e.target.checked });
});
// «Хозяйничать на компьютере»: главный выключатель и разрешения на каждое действие (по умолчанию выключены).
for (const k of CTL_KEYS) {
  field(aiPage, k).addEventListener('change', (e) => {
    if (k === 'pcControl') syncControlInputs();
    saveSettings({ [k]: e.target.checked });
  });
}
field(memoryPage, 'memoryEnabled').addEventListener('change', (e) => {
  saveSettings({ memoryEnabled: e.target.checked });
  memoryPage.classList.toggle('memory-off', !e.target.checked);
});

// ИИ что-то запомнил после разговора — показываем это в чате и обновляем список.
window.tasi.memory.onChanged((added) => {
  (added || []).forEach((text) => {
    const el = document.createElement('div');
    el.className = 'msg note';
    el.innerHTML = '<svg><use href="#i-brain"/></svg><span></span>';
    el.lastChild.textContent = 'Запомнено: ' + text;
    el.title = 'Посмотреть, исправить или удалить можно на вкладке «Память»';
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  });
  // Не перерисовываем список, пока пользователь правит пункт, иначе правка пропадёт.
  if (document.body.dataset.tab === 'memory' && !$('memoryList').contains(document.activeElement)) loadMemory();
});

// ---------- режимы общения и инициатива ----------

const MODES = {
  work: { name: 'Рабочий', desc: 'Коротко и по делу, сам заговаривает редко', status: 'рабочий режим' },
  quiet: { name: 'Тихий', desc: 'Минимум слов, молчит, пока не позовёте', status: 'тихий режим' },
  chatty: { name: 'Разговорный', desc: 'Болтает охотно и может заговорить первым', status: 'разговорный режим' },
};

// Через сколько минут тишины заговорить первым. В рабочем режиме втрое реже.
const INITIATIVE_MINUTES = { rare: 20, normal: 10, often: 5 };
const MAX_STREAK = { chatty: 3, work: 1 }; // сколько раз подряд можно заговорить без ответа

function renderModes() {
  const mode = settings.mode;
  setIcon($('modeBtn'), 'mode-' + mode);
  $('modeBtn').title = `Режим: ${MODES[mode].name} (Ctrl+Shift+K — сменить)`;
  document.querySelectorAll('.mode-options').forEach((box) => {
    box.innerHTML = '';
    for (const [id, m] of Object.entries(MODES)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mode-opt' + (id === mode ? ' active' : '');
      b.setAttribute('role', box.dataset.variant === 'menu' ? 'menuitemradio' : 'radio');
      b.setAttribute('aria-checked', String(id === mode));
      b.innerHTML = `<svg><use href="#i-mode-${id}"/></svg><span class="mode-text"><b></b><small></small></span>`;
      b.querySelector('b').textContent = m.name;
      b.querySelector('small').textContent = m.desc;
      if (box.dataset.variant === 'menu') b.insertAdjacentHTML('beforeend', '<svg class="tick"><use href="#i-check"/></svg>');
      b.addEventListener('click', () => {
        setMode(id);
        closeModeMenu();
      });
      box.appendChild(b);
    }
  });
  const sel = field(personaPage, 'initiative');
  sel.disabled = mode === 'quiet';
  const min = INITIATIVE_MINUTES[settings.initiative];
  $('initiativeHint').textContent =
    mode === 'quiet' ? 'В тихом режиме компаньон сам не заговаривает и отвечает вслух, только если к нему обратились голосом.'
    : !min ? 'Компаньон будет только отвечать.'
    : mode === 'work' ? `В рабочем режиме: не чаще раза в ${min * 3} минут тишины, только если вы за компьютером.`
    : `Примерно после ${min} минут тишины, только если вы за компьютером и окно не скрыто.`;
}

function addNote(icon, text, title = '') {
  const el = document.createElement('div');
  el.className = 'msg note';
  el.innerHTML = `<svg><use href="#i-${icon}"/></svg><span></span>`;
  el.lastChild.textContent = text;
  el.title = title;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
}

async function setMode(mode) {
  if (!MODES[mode] || mode === settings.mode) return;
  await saveSettings({ mode });
  if (mode === 'quiet') {
    speakReply = false; // текущий ответ дальше не читаем вслух
    tts.stop();
  }
  addNote('mode-' + mode, `Режим «${MODES[mode].name}»: ${MODES[mode].desc.toLowerCase()}`);
  setStatus(MODES[mode].status);
  noteActivity(true);
}

function cycleMode() {
  const ids = Object.keys(MODES);
  setMode(ids[(ids.indexOf(settings.mode) + 1) % ids.length]);
}

const modeMenu = $('modeMenu');
function closeModeMenu() {
  modeMenu.hidden = true;
  $('modeBtn').setAttribute('aria-expanded', 'false');
}
$('modeBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  modeMenu.hidden = !modeMenu.hidden;
  $('modeBtn').setAttribute('aria-expanded', String(!modeMenu.hidden));
});
document.addEventListener('click', (e) => {
  if (!modeMenu.hidden && !modeMenu.contains(e.target)) closeModeMenu();
});

// Таймер тишины: когда долго никто ничего не говорит, компаньон может заговорить первым.
const initiative = {
  lastActivity: Date.now(),
  streak: 0, // сколько раз подряд заговорил первым без ответа
  running: false,
  done: Promise.resolve(),

  // Прервать начатую попытку заговорить первым и дождаться, пока она завершится.
  async cancel() {
    if (!this.running) return;
    window.tasi.stop();
    await this.done;
  },

  intervalMs() {
    const base = settings.initiativeSeconds
      ? settings.initiativeSeconds / 60
      : INITIATIVE_MINUTES[settings.initiative];
    if (!base || settings.mode === 'quiet') return 0;
    const factor = settings.mode === 'work' ? 3 : 1;
    // Каждая следующая реплика без ответа — вдвое позже предыдущей.
    return base * factor * 2 ** this.streak * 60000;
  },

  async tick() {
    const interval = this.intervalMs();
    if (!interval || this.running || !settings.ready) return;
    if (this.streak >= (MAX_STREAK[settings.mode] || 0)) return;
    if (busy || mic.active || mic.starting || mic.transcribing || listen.speech || listen.transcribing || tts.speaking || tts.held || barge.state !== 'idle' || input.value.trim() || !modeMenu.hidden) return;
    // После смены занятия (видит постоянное зрение) в разговорном режиме можно отозваться через 2 минуты тишины.
    let wait = this.nudged && settings.mode === 'chatty' && settings.senseComments ? Math.min(interval, 120000) : interval;
    // Ей самой захотелось заговорить (внутренняя жизнь): хватит минуты тишины. Желание живёт 10 минут.
    if (this.urge && Date.now() - this.urge > 10 * 60000) this.urge = 0;
    if (this.urge) wait = 60000;
    if (Date.now() - this.lastActivity < wait) return;
    this.nudged = false;
    this.urge = 0;
    this.running = true;
    setBusy(true);
    let finish;
    this.done = new Promise((r) => (finish = r));
    try {
      const text = await window.tasi.proactive(this.streak);
      // Пока ждали ответ, могли включить тихий режим — тогда молчим.
      if (text && settings.mode !== 'quiet') {
        replyEls.proactive = addMessage('bot proactive', text);
        if (settings.autoSpeak) {
          tts.feed(text + ' ', true, 'proactive');
          tts.flush();
        }
        this.streak++;
        // Компаньон о чём-то спросил: в «Всегда слушать» отвечать можно без имени, как после ответа.
        listen.replied();
      }
    } finally {
      this.lastActivity = Date.now(); // даже если промолчал, следующую попытку — через полный интервал
      this.running = false;
      setBusy(false);
      finish();
    }
  },
};

// Любое действие пользователя откладывает инициативу; ответ пользователя сбрасывает счётчик.
function noteActivity(reply = false) {
  initiative.lastActivity = Date.now();
  if (reply) initiative.streak = 0;
}
setInterval(() => initiative.tick(), 15000);

// Смотрим вместе (src/senses/together.js): главный процесс решил, что в фильме подходящий момент.
// Говорим тем же путём, что и «заговорить первой», но только если сейчас ничего другого не идёт.
window.tasi.onWatchMoment(async () => {
  if (initiative.running || !settings.ready || settings.mode === 'quiet') return;
  if (busy || mic.active || mic.starting || mic.transcribing || listen.speech || listen.transcribing || tts.speaking || tts.held || barge.state !== 'idle' || input.value.trim()) return;
  initiative.running = true;
  setBusy(true);
  let finish;
  initiative.done = new Promise((r) => (finish = r));
  try {
    const text = await window.tasi.proactive(0, 'watch');
    if (text && settings.mode !== 'quiet') {
      replyEls.proactive = addMessage('bot proactive', text);
      if (settings.autoSpeak) {
        tts.feed(text + ' ', true, 'proactive');
        tts.flush();
      }
      listen.replied(); // можно ответить ей голосом без имени
    }
  } finally {
    initiative.lastActivity = Date.now(); // обычная инициатива во время фильма не лезет следом
    initiative.running = false;
    setBusy(false);
    finish();
  }
});
window.tasi.onLifeUrge(() => (initiative.urge = Date.now()));

function applySettings() {
  $('companionName').textContent = settings.name;
  document.querySelectorAll('.companion-name').forEach((el) => (el.textContent = settings.name));
  document.title = settings.name;
  renderMute();
  fillForms();
  renderSenses();
  listen.sync();
  ears.sync();
}

function greet() {
  if (!settings.ready) {
    addMessage('bot', `Привет! Я ${settings.name}. Чтобы мы могли поговорить, откройте настройки (кнопка с ползунками вверху), раздел «ИИ и интернет», и вставьте ключ. Бесплатный ключ можно получить у NVIDIA.`);
  } else {
    addMessage('bot', settings.alwaysListen && settings.mode !== 'quiet'
      ? `Привет! Я ${settings.name}. Я слушаю: просто позови меня по имени.`
      : `Привет! Я ${settings.name}. Пиши или нажми на микрофон и говори.`);
  }
}

(async function init() {
  settings = await window.tasi.getSettings();
  try {
    neuralVoices = await window.tasi.voices();
  } catch {
    neuralVoices = [];
  }
  applySettings();
  greet();
  input.focus();
})();
