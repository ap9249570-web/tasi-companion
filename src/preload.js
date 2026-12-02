const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tasi', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  send: (text) => ipcRenderer.invoke('chat:send', text),
  stop: () => ipcRenderer.invoke('chat:stop'),
  proactive: (streak) => ipcRenderer.invoke('chat:proactive', streak),
  reset: () => ipcRenderer.invoke('chat:reset'),
  transcribe: (samples) => ipcRenderer.invoke('stt:transcribe', samples),
  voices: () => ipcRenderer.invoke('tts:voices'),
  speak: (text, voice, rate) => ipcRenderer.invoke('tts:speak', text, voice, rate),
  fishVoices: (key, query) => ipcRenderer.invoke('fish:voices', key, query),
  expand: (v) => ipcRenderer.invoke('win:expand', v),
  hide: () => ipcRenderer.invoke('win:hide'),
  quit: () => ipcRenderer.invoke('win:quit'),
  nvidiaModels: (key) => ipcRenderer.invoke('nvidia:models', key),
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
    reset: () => ipcRenderer.send('listen:reset'),
    onSpeech: (cb) => ipcRenderer.on('listen:speech', (_e, v) => cb(v)),
    onTranscribing: (cb) => ipcRenderer.on('listen:transcribing', (_e, v) => cb(v)),
    onHeard: (cb) => ipcRenderer.on('listen:heard', (_e, h) => cb(h)),
    onError: (cb) => ipcRenderer.on('listen:error', (_e, msg) => cb(msg)),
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
