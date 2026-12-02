// Мост между окном 3D-персонажа и главным процессом.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, v) => cb(v));

contextBridge.exposeInMainWorld('tasiChar', {
  config: () => ipcRenderer.invoke('char:config'),
  area: (x, y) => ipcRenderer.invoke('char:area', x, y),
  activeWindow: () => ipcRenderer.invoke('char:window'),
  move: (x, y) => ipcRenderer.send('char:move', x, y),
  resize: (height) => ipcRenderer.send('char:resize', height),
  ignoreMouse: (v) => ipcRenderer.send('char:ignore', v),
  openChat: () => ipcRenderer.send('char:open'),
  menu: () => ipcRenderer.send('char:menu'),
  body: (m) => ipcRenderer.send('char:body', m),
  onConfig: on('char:config'),
  onCursor: on('char:cursor'),
  onClick: on('char:click'),
  onState: on('char:state'),
  onSay: on('char:say'),
  onWindow: on('char:window'),
  onAct: on('char:act'),
});
