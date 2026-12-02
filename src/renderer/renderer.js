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
  sendBtn.disabled = v;
}

// ---------- озвучка (TTS) ----------

// Озвучка: нейросетевые голоса (синтез в главном процессе) или системный голос Windows.
// Голос выбирается в настройках: "neural:<id>" — нейросетевой, иначе — имя системного голоса.
let neuralVoices = [];
const audioCtx = new AudioContext();

const tts = {
  queue: [], // фразы в порядке произнесения: { text, audio: Promise<AudioBuffer|null> }
  pending: '',
  speaking: false,
  generation: 0,
  source: null,
  sources: new Set(), // куски потоковой озвучки, которые звучат или ждут своей очереди
  streams: new Map(), // номер запроса → поток, который ещё приходит
  reqSeq: 0,

  neuralId() {
    const v = settings?.voice || '';
    if (!v.startsWith('neural:')) return null;
    const id = v.slice(7);
    return neuralVoices.some((n) => n.id === id) ? id : null;
  },

  systemVoice() {
    const voices = speechSynthesis.getVoices();
    return (
      voices.find((v) => v.name === settings?.voice) ||
      voices.find((v) => v.lang?.toLowerCase().startsWith('ru')) ||
      null
    );
  },

  // Принимает текст по кускам и озвучивает целыми предложениями, не дожидаясь конца ответа.
  feed(delta, force = false) {
    if (!settings?.autoSpeak && !force) return;
    this.pending += delta;
    const re = /[^.!?…\n]*[.!?…\n]+["»)]?\s+/g;
    let m;
    let last = 0;
    while ((m = re.exec(this.pending))) {
      this.enqueue(m[0]);
      last = re.lastIndex;
    }
    this.pending = this.pending.slice(last);
    // Самое начало ответа, а первое предложение длинное: не ждём его конца, озвучиваем часть до запятой.
    // Так первый звук раньше, а интонация на запятой почти не страдает.
    if (!this.speaking && !this.queue.length && this.pending.length > 70) {
      const cut = this.pending.slice(25).search(/[,;:—–]\s/);
      if (cut !== -1) {
        const at = 25 + cut + 2;
        this.enqueue(this.pending.slice(0, at));
        this.pending = this.pending.slice(at);
      }
    }
  },

  flush() {
    if (this.pending.trim()) this.enqueue(this.pending);
    this.pending = '';
  },

  enqueue(text) {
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
    const id = this.neuralId();
    // Синтез следующей фразы начинается сразу, пока звучит текущая. Fish Audio — потоком.
    const audio = !id ? null : id === 'fish' ? this.stream(t, id) : this.synth(t, id);
    this.queue.push({ text: t, audio });
    if (!this.speaking) this.next();
  },

  // Озвучка потоком: куски звука копятся в st.bufs, пока до фразы не дошла очередь.
  stream(text, id) {
    const st = { stream: true, reqId: ++this.reqSeq, bufs: [], got: false, done: false, failed: false, listener: null };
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
      }
      if (msg.mp3) st.bufs.push(await audioCtx.decodeAudioData(new Uint8Array(msg.mp3).slice().buffer));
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
    try {
      const { samples, sampleRate, mp3, warning } = await window.tasi.speak(text, id, Number(settings?.speechRate) || 1);
      if (warning) setStatus(warning);
      if (mp3) return await audioCtx.decodeAudioData(new Uint8Array(mp3).slice().buffer);
      const buf = audioCtx.createBuffer(1, samples.length, sampleRate);
      buf.copyToChannel(samples instanceof Float32Array ? samples : new Float32Array(samples), 0);
      return buf;
    } catch {
      return null; // не вышло — скажем системным голосом
    }
  },

  async next() {
    const item = this.queue.shift();
    if (!item) {
      this.speaking = false;
      avatar.classList.remove('speaking');
      listen.spoke();
      return;
    }
    const gen = this.generation;
    this.speaking = true;
    avatar.classList.add('speaking');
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
        src.connect(audioCtx.destination);
        src.start(start);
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
    src.connect(audioCtx.destination);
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
    const v = this.systemVoice();
    if (v) u.voice = v;
    u.lang = v?.lang || 'ru-RU';
    u.rate = Number(settings?.speechRate) || 1;
    const gen = this.generation;
    // После stop() отменённая фраза тоже вызывает onend/onerror — её не считаем, иначе
    // новая очередь перескочит фразу или аватар перестанет «говорить» посреди речи.
    u.onend = u.onerror = () => {
      if (gen === this.generation) this.next();
    };
    this.utterance = u; // держим ссылку: иначе Chromium может потерять onend
    window.tasi.character.say({ fake: true, emotion: emotionOf(text) }); // пока голос не назвал слово, рот просто шевелится
    // Системный голос сообщает начало каждого слова: губы складываются по буквам этого слова.
    u.onboundary = (e) => {
      if (gen !== this.generation || e.name === 'sentence') return;
      const w = text.slice(e.charIndex, e.charIndex + (e.charLength || 40)).match(/^[\p{L}-]+/u)?.[0];
      if (w) window.tasi.character.say(window.lipsync.wordTrack(w, u.rate));
    };
    speechSynthesis.speak(u);
  },

  stop() {
    this.generation++;
    for (const reqId of this.streams.keys()) window.tasi.speakCancel(reqId);
    this.streams.clear();
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        // уже остановлен
      }
    }
    this.sources.clear();
    this.queue = [];
    this.pending = '';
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
    if (this.speaking) listen.spoke();
    this.speaking = false;
    avatar.classList.remove('speaking');
  },
};

window.tasi.onSpeakChunk((reqId, msg) => tts.onChunk(reqId, msg));

// Эмоция персонажа на время фразы — по простым словам-подсказкам в ней.
// Слово ищем только с начала («ого», но не «много»; «ура», но не «культура»).
const word = (list) => new RegExp(`(^|[^а-яa-z])(${list})`);
const EMOTIONS = [
  ['wave', /^(привет|приветик|здравствуй|хай|хей|доброе утро|добрый (день|вечер)|рада (тебя|вас) видеть)/],
  ['wave', /(^|[^а-я])(пока|до встречи|до завтра|спокойной ночи)[!.)\s]*$/],
  ['bow', word('спасибо|благодарю|благодарна')],
  ['happy', word('ура|здорово|отличн|супер|рада?([^а-я]|$)|обожаю|молодец|поздравляю|круто|ха-ха|хаха')],
  ['happy', /[😊😄🥰🎉❤]/u],
  ['sad', word('жаль|грустн|печальн|к сожалению|извини|прости|сочувствую')],
  ['sad', /[😢😔😞]/u],
  ['surprised', word('ого|вау|неужели|ничего себе|не может быть')],
  ['surprised', /\?!|!\?|[😮😲]/u],
  ['angry', word('бесит|возмутительно|безобразие')],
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
  if (!currentBotEl || !currentBotEl.isConnected) return;
  currentBotEl.textContent += delta;
  if (currentBotEl.textContent.length === delta.length) avatar.classList.remove('thinking');
  showBubble(currentBotEl.textContent);
  log.scrollTop = log.scrollHeight;
  // Проверяем и autoSpeak: если выключили озвучку посреди ответа, остаток не читаем.
  if (speakReply && settings.autoSpeak) tts.feed(delta, true);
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
const YES = /^(да|ага|угу|давай|конечно|подтверждаю|подтвердить|удаляй|удали|выключай|можно|ок|окей|okay|ok|yes|верно|точно|разрешаю)([\s,.!]|$)/i;
const NO = /^(нет|не|неа|отмена|отмени|стоп|стой|no|не надо|передумал|передумала)([\s,.!]|$)/i;
const confirmCard = {
  pending: null, // { id, el }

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
    this.pending = { id, el };
    showBubble(`${question} Да или нет?`);
    setStatus('жду «да» или «нет»…');
    if (speakReply && settings.autoSpeak) {
      tts.feed(`${question} `, true);
      tts.flush();
    }
    if (!expanded) setExpanded(true);
    yesBtn.focus();
  },

  answer(yes, said = '') {
    if (!this.pending) return;
    window.tasi.pc.answer(this.pending.id, yes, said);
    this.done(this.pending.id, yes);
  },

  answerText(text) {
    const t = text.replace(/^[\s,.!?…-]+/, '');
    if (YES.test(t) && !/^не\s/i.test(t)) this.answer(true);
    else if (NO.test(t)) this.answer(false);
    else this.answer(false, text); // сказали что-то другое — не выполняем, компаньон ответит на слова
  },

  // Ответ получен (или главный процесс сам закрыл карточку: таймаут, Esc).
  done(id, yes) {
    if (!this.pending || this.pending.id !== id) return;
    const { el } = this.pending;
    el.classList.add('answered');
    const res = document.createElement('div');
    res.className = 'confirm-res';
    res.textContent = yes ? 'Вы ответили: да' : 'Отменено';
    el.appendChild(res);
    this.pending = null;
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

async function send(text, viaVoice = false, handsFree = false) {
  text = text.trim();
  if (!text) return;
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
  noteActivity(true);
  addMessage('me', text);
  // Голосом можно говорить, пока в поле лежит недописанный текст: его не стираем.
  if (!viaVoice) {
    input.value = '';
    autoGrow();
  }
  setBusy(true);
  setStatus('думает…');
  avatar.classList.add('thinking');
  currentBotEl = addMessage('bot pending', '');
  bubble.classList.add('pending');
  try {
    const res = await window.tasi.send(text);
    // Последние куски ответа иногда приходят позже итога и теряются: дописываем их из итога.
    const shown = currentBotEl.textContent;
    if (res.text && res.text.length > shown.length && res.text.startsWith(shown)) {
      currentBotEl.textContent = res.text;
      showBubble(res.text);
      if (speakReply && settings.autoSpeak) tts.feed(res.text.slice(shown.length), true);
    }
    tts.flush();
    if (res.aborted && !currentBotEl.textContent) currentBotEl.remove();
    if (res.refused) addMessage('err', 'Компаньон не стал отвечать на этот запрос.');
    if (res.modelChanged) {
      settings = await window.tasi.getSettings();
      applySettings();
      setStatus(`модель NVIDIA заменена на ${res.modelChanged}`);
    } else {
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
const GOODBYE = /^(?:(?:ну|ладно|всё|все|ок|окей|давай|спасибо|большое|тогда)[\s,.!-]*)*(?:пока|до свидания|до встречи|до завтра|до связи|спокойной ночи|увидимся|хватит|отбой|конец беседы|можешь не слушать|всё,? спасибо|все,? спасибо)(?:[\s,.!-]*(?:пока|спасибо|большое|всё|все|друг))*[\s,.!?…-]*$/i;
const ECHO_TAIL_MS = 500; // после озвучки ещё немного не слушаем: хвост эха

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
    this.node = this.ctx.createScriptProcessor(2048, 1, 1); // ~0,13 с звука за раз: конец фразы замечаем быстрее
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
    if (this.gated()) {
      this.dirty = true;
      if (this.speech) {
        this.speech = false;
        this.render();
      }
      return;
    }
    if (this.dirty) {
      window.tasi.listen.reset();
      this.dirty = false;
    }
    window.tasi.listen.audio(new Float32Array(samples));
  },

  // Компаньон договорил: эхо его голоса ещё может прийти в микрофон.
  spoke() {
    this.quietUntil = Date.now() + ECHO_TAIL_MS;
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
    if (confirmCard.pending) {
      confirmCard.answerText(text.replace(new RegExp(`(^|[\\s,.!?])${escapeRe(settings.name)}(?=[\\s,.!?]|$)`, 'giu'), ' ').trim());
      return;
    }
    const followUp = startedAt <= this.followUntil;
    if (!named && !followUp) return; // говорили не с компаньоном
    // В беседе слушаем без имени, поэтому отсекаем то, что на речь не похоже: обрывки без слов.
    if (!named && (text.match(/\p{L}/gu) || []).length < 2) return;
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
  listen.transcribing = v;
  listen.render();
});
window.tasi.listen.onHeard((h) => (h.mic ? mic.heard(h) : listen.heard(h)));
setInterval(() => listen.tick(), 1000);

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
    this.ctx = this.node = null;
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
window.tasi.ears.onEyesStatus((st) => {
  eyesState = st;
  renderSenses();
});
window.tasi.ears.eyesStatus().then((st) => {
  eyesState = st;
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
    tts.stop();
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
  tts.stop();
  await window.tasi.reset();
  log.innerHTML = '';
  greet();
  openTab('chat');
});

// ---------- компактный / развёрнутый вид и вкладки меню ----------

let expanded = false;
async function setExpanded(v) {
  expanded = v;
  await window.tasi.expand(v);
  document.body.classList.toggle('compact', !v);
  setIcon($('expandBtn'), v ? 'chevron-down' : 'chevron-up');
  $('expandBtn').title = v ? 'Свернуть' : 'Развернуть меню';
  if (!v) openTab('chat');
  log.scrollTop = log.scrollHeight;
}
$('expandBtn').addEventListener('click', () => setExpanded(!expanded));

function openTab(name) {
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.body.dataset.tab = name;
  if (name === 'ai' && settings?.hasNvidiaKey && !nvidiaModelList.length) refreshModels();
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
const field = (page, name) => page.querySelector(`[name="${name}"]`);

function fillVoices() {
  const sel = $('voiceSelect');
  sel.innerHTML = '';
  if (neuralVoices.length) {
    const g = document.createElement('optgroup');
    g.label = 'Нейросетевые (без интернета)';
    neuralVoices.forEach((v) => g.appendChild(new Option(v.name, `neural:${v.id}`)));
    sel.appendChild(g);
  }
  const sys = document.createElement('optgroup');
  sys.label = 'Голоса Windows';
  sys.appendChild(new Option('Системный (русский, если есть)', ''));
  speechSynthesis
    .getVoices()
    .slice()
    .sort((a, b) => (b.lang.startsWith('ru') ? 1 : 0) - (a.lang.startsWith('ru') ? 1 : 0))
    .forEach((v) => sys.appendChild(new Option(`${v.name} (${v.lang})`, v.name)));
  sel.appendChild(sys);
  sel.value = settings?.voice ?? '';
  if (sel.value !== (settings?.voice ?? '')) sel.value = neuralVoices[0] ? `neural:${neuralVoices[0].id}` : '';
}
speechSynthesis.onvoiceschanged = fillVoices;

function fillForms() {
  field(personaPage, 'name').value = settings.name;
  field(personaPage, 'persona').value = settings.persona;
  field(personaPage, 'swearing').checked = settings.swearing === true;
  field(personaPage, 'initiative').value = settings.initiative;
  field(personaPage, 'characterEnabled').checked = settings.characterEnabled !== false;
  field(personaPage, 'characterWalk').checked = settings.characterWalk !== false;
  field(personaPage, 'characterModel').value = settings.characterModel || 'shino';
  field(personaPage, 'characterWindows').checked = settings.characterWindows !== false;
  field(personaPage, 'characterHeight').value = settings.characterHeight;
  $('characterHeightValue').textContent = settings.characterHeight;
  personaPage.classList.toggle('character-off', settings.characterEnabled === false);
  renderModes();
  field(voicePage, 'autoSpeak').checked = settings.autoSpeak;
  field(voicePage, 'alwaysListen').checked = Boolean(settings.alwaysListen);
  field(voicePage, 'githubAlerts').checked = settings.githubAlerts !== false;
  field(voicePage, 'convoSeconds').value = String(settings.convoSeconds);
  field(voicePage, 'speechRate').value = settings.speechRate;
  $('rateValue').textContent = Number(settings.speechRate).toFixed(1);
  $('keyHint').textContent = settings.hasApiKey ? '(ключ сохранён)' : '(не задан)';
  $('nvidiaKeyHint').textContent = settings.hasNvidiaKey ? '(ключ сохранён)' : '(не задан)';
  $('fishKeyHint').textContent = settings.hasFishKey ? '(ключ сохранён)' : '(не задан)';
  voicePage.dataset.voice = settings.voice;
  if (!$('fishVoiceSelect').options.length) setFishOptions([]);
  field(aiPage, 'provider').value = settings.provider;
  aiPage.dataset.provider = settings.provider;
  setModelOptions(nvidiaModelList, settings.nvidiaModel);
  fillVoices();
  field(aiPage, 'webEnabled').checked = settings.webEnabled !== false;
  field(aiPage, 'pcEnabled').checked = settings.pcEnabled !== false;
  field(aiPage, 'pcFiles').checked = settings.pcFiles !== false;
  aiPage.classList.toggle('pc-off', settings.pcEnabled === false);
  field(aiPage, 'seeEnabled').checked = Boolean(settings.seeEnabled);
  field(aiPage, 'hearEnabled').checked = Boolean(settings.hearEnabled);
  field(aiPage, 'seeAlways').checked = Boolean(settings.seeAlways);
  field(aiPage, 'hearAlways').checked = Boolean(settings.hearAlways);
  aiPage.classList.toggle('hear-off', !settings.hearEnabled);
  field(aiPage, 'eyesInGames').checked = Boolean(settings.eyesInGames);
  aiPage.classList.toggle('see-off', !settings.seeEnabled);
  field(aiPage, 'senseComments').checked = Boolean(settings.senseComments);
  aiPage.classList.toggle('senses-off', !settings.seeEnabled && !settings.hearEnabled);
  field(memoryPage, 'memoryEnabled').checked = settings.memoryEnabled !== false;
  memoryPage.classList.toggle('memory-off', settings.memoryEnabled === false);
}

// Персонаж и голос сохраняются сразу при изменении.
field(personaPage, 'name').addEventListener('change', (e) =>
  saveSettings({ name: e.target.value.trim() || 'Таси' })
);
field(personaPage, 'persona').addEventListener('change', (e) => saveSettings({ persona: e.target.value.trim() }));
field(personaPage, 'swearing').addEventListener('change', (e) => saveSettings({ swearing: e.target.checked }));
field(personaPage, 'characterEnabled').addEventListener('change', (e) => saveSettings({ characterEnabled: e.target.checked }));
field(personaPage, 'characterWalk').addEventListener('change', (e) => saveSettings({ characterWalk: e.target.checked }));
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
field(voicePage, 'convoSeconds').addEventListener('change', (e) => {
  saveSettings({ convoSeconds: Number(e.target.value) });
  if (!Number(e.target.value)) listen.endConvo();
});
field(voicePage, 'voice').addEventListener('change', (e) => {
  tts.stop();
  voicePage.dataset.voice = e.target.value;
  saveSettings({ voice: e.target.value });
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
  tts.enqueue(`Привет! Я ${settings.name}. Так звучит мой голос.`);
});

field(aiPage, 'provider').addEventListener('change', (e) => {
  aiPage.dataset.provider = e.target.value;
  saveSettings({ provider: e.target.value });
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
    const keep = nvidiaModelList.includes(settings.nvidiaModel) ? settings.nvidiaModel : nvidiaModelList[0];
    setModelOptions(nvidiaModelList, keep);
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
  setStatus(settings.ready ? 'сохранено, можно общаться' : 'сохранено, но ключ не задан');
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
field(aiPage, 'pcEnabled').addEventListener('change', (e) => {
  aiPage.classList.toggle('pc-off', !e.target.checked);
  saveSettings({ pcEnabled: e.target.checked });
});
field(aiPage, 'pcFiles').addEventListener('change', (e) => saveSettings({ pcFiles: e.target.checked }));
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
    if (busy || mic.active || mic.starting || mic.transcribing || listen.speech || listen.transcribing || tts.speaking || input.value.trim() || !modeMenu.hidden) return;
    // После смены занятия (видит постоянное зрение) в разговорном режиме можно отозваться через 2 минуты тишины.
    const wait = this.nudged && settings.mode === 'chatty' && settings.senseComments ? Math.min(interval, 120000) : interval;
    if (Date.now() - this.lastActivity < wait) return;
    this.nudged = false;
    this.running = true;
    setBusy(true);
    let finish;
    this.done = new Promise((r) => (finish = r));
    try {
      const text = await window.tasi.proactive(this.streak);
      // Пока ждали ответ, могли включить тихий режим — тогда молчим.
      if (text && settings.mode !== 'quiet') {
        addMessage('bot proactive', text);
        if (settings.autoSpeak) {
          tts.feed(text + ' ', true);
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
    addMessage('bot', `Привет! Я ${settings.name}. Чтобы мы могли поговорить, откройте настройки (кнопка с ползунками вверху), вкладку «ИИ», и вставьте ключ. Бесплатный ключ можно получить у NVIDIA.`);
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
