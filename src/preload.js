const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tasi', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  send: (text) => ipcRenderer.invoke('chat:send', text),
  stop: () => ipcRenderer.invoke('chat:stop'),
  interrupt: (spoken, drop) => ipcRenderer.invoke('chat:interrupt', spoken, drop),
  proactive: (streak) => ipcRenderer.invoke('chat:proactive', streak),
  lifeSummary: () => ipcRenderer.invoke('life:summary'),
  onLifeUrge: (cb) => ipcRenderer.on('life:urge', (_e, kind) => cb(kind)),
  reset: () => ipcRenderer.invoke('chat:reset'),
  transcribe: (samples) => ipcRenderer.invoke('stt:transcribe', samples),
  voices: () => ipcRenderer.invoke('tts:voices'),
  speak: (text, voice, rate, id) => ipcRenderer.invoke('tts:speak', text, voice, rate, id),
  speakStream: (id, text, voice, rate) => ipcRenderer.send('tts:stream', id, text, voice, rate),
  speakCancel: (id) => ipcRenderer.send('tts:cancel', id),
  onSpeakChunk: (cb) => ipcRenderer.on('tts:chunk', (_e, id, msg) => cb(id, msg)),
  fishVoices: (key, query) => ipcRenderer.invoke('fish:voices', key, query),
  expand: (v) => ipcRenderer.invoke('win:expand', v),
  hide: () => ipcRenderer.invoke('win:hide'),
  quit: () => ipcRenderer.invoke('win:quit'),
  nvidiaModels: (key) => ipcRenderer.invoke('nvidia:models', key),
  // Своя модель на компьютере (Ollama): список с оценкой «потянет ли», скачивание по кнопке.
  local: {
    catalog: () => ipcRenderer.invoke('local:catalog'),
    pull: (id) => ipcRenderer.invoke('local:pull', id),
    cancel: (id) => ipcRenderer.invoke('local:cancel', id),
    remove: (id) => ipcRenderer.invoke('local:remove', id),
    onProgress: (cb) => ipcRenderer.on('local:progress', (_e, p) => cb(p)),
  },
  openKeyPage: (which) => ipcRenderer.invoke('open:keyPage', which),
  onDelta: (cb) => ipcRenderer.on('chat:delta', (_e, d) => cb(d)),
  onGithub: (cb) => ipcRenderer.on('gh:update', (_e, text) => cb(text)),
  onWeb: (cb) => ipcRenderer.on('chat:web', (_e, ev) => cb(ev)),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  // Управление компьютером: ход действия, карточка «Да / Нет», сработавший таймер.
  pc: {
    onEvent: (cb) => ipcRenderer.on('chat:pc', (_e, ev) => cb(ev)),
    onConfirm: (cb) => ipcRenderer.on('pc:confirm', (_e, c) => cb(c)),
    onConfirmDone: (cb) => ipcRenderer.on('pc:confirmDone', (_e, id, yes) => cb(id, yes)),
    answer: (id, yes, said) => ipcRenderer.invoke('pc:answer', id, yes, said),
    onTimer: (cb) => ipcRenderer.on('pc:timer', (_e, text) => cb(text)),
  },
  // Строгий режим: «сейчас закрою вкладку» с отсчётом, итог, отмена «стоп».
  focus: {
    onWarn: (cb) => ipcRenderer.on('focus:warn', (_e, ev) => cb(ev)),
    onDone: (cb) => ipcRenderer.on('focus:done', (_e, ev) => cb(ev)),
    onInfo: (cb) => ipcRenderer.on('focus:info', (_e, text) => cb(text)),
    cancel: () => ipcRenderer.invoke('focus:cancel'),
  },
  // Звук компьютера (loopback) для «Слышать звук компьютера».
  ears: {
    audio: (samples) => ipcRenderer.send('ears:audio', samples),
    reset: () => ipcRenderer.send('ears:reset'),
    eyesStatus: () => ipcRenderer.invoke('eyes:status'),
    onEyesStatus: (cb) => ipcRenderer.on('eyes:status', (_e, st) => cb(st)),
    hearingStatus: () => ipcRenderer.invoke('hearing:status'),
    onHearingStatus: (cb) => ipcRenderer.on('hearing:status', (_e, st) => cb(st)),
    onHeard: (cb) => ipcRenderer.on('hearing:heard', () => cb()),
    onGlanced: (cb) => ipcRenderer.on('senses:glanced', (_e, kinds, changed) => cb(kinds || [], Boolean(changed))),
  },
  listen: {
    audio: (samples) => ipcRenderer.send('listen:audio', samples),
    reset: (mic = false) => ipcRenderer.send('listen:reset', mic),
    flush: () => ipcRenderer.send('listen:flush'),
    onSpeech: (cb) => ipcRenderer.on('listen:speech', (_e, v) => cb(v)),
    onTranscribing: (cb) => ipcRenderer.on('listen:transcribing', (_e, v) => cb(v)),
    onHeard: (cb) => ipcRenderer.on('listen:heard', (_e, h) => cb(h)),
    onError: (cb) => ipcRenderer.on('listen:error', (_e, msg) => cb(msg)),
    onReact: (cb) => ipcRenderer.on('listen:react', (_e, r) => cb(r)),
    echo: (ms) => ipcRenderer.send('listen:echo', ms),
  },
  // Перебивание: звук микрофона, пока компаньон говорит или думает, и ответ «слышна ли речь».
  barge: {
    audio: (samples) => ipcRenderer.send('barge:audio', samples),
    reset: () => ipcRenderer.send('barge:reset'),
    onVad: (cb) => ipcRenderer.on('barge:vad', (_e, v) => cb(v)),
  },
  onSettings: (cb) => ipcRenderer.on('settings:changed', (_e, s) => cb(s)),
  // 3D-персонаж на рабочем столе: что сейчас делает компаньон и громкость его речи.
  character: {
    state: (s) => ipcRenderer.send('char:state', s),
    say: (s) => ipcRenderer.send('char:say', s),
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    add: (text) => ipcRenderer.invoke('memory:add', text),
    update: (id, text) => ipcRenderer.invoke('memory:update', id, text),
    remove: (id) => ipcRenderer.invoke('memory:remove', id),
    clear: () => ipcRenderer.invoke('memory:clear'),
    onChanged: (cb) => ipcRenderer.on('memory:changed', (_e, added) => cb(added)),
  },
});
