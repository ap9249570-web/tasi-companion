'use strict';
// «Давай другое видео»: команда выполнилась, а модель после результата промолчала — ответ не должен быть пустым.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), on() {} }, ipcMain: { on() {}, handle() {} } };
  return load.call(this, req, ...rest);
};
const local = require('../src/talk/local');
const { ChatSession } = require('../src/talk/chat');
const { DEFAULTS } = require('../src/core/settings');

test('после выполненной команды пустой ответ модели заменяется коротким «Готово»', async () => {
  const replies = ['[[ВИДЕО: другое]]', ''];
  local.stream = async (session, settings, system, messages, tokens, onDelta) => {
    const text = replies.shift() ?? '';
    if (text) onDelta(text);
    return { text };
  };
  const s = { ...DEFAULTS, provider: 'local', pcEnabled: true, webEnabled: true, memoryEnabled: false };
  const chat = new ChatSession();
  const res = await chat.send(s, 'давай другое видео', () => {}, () => {}, () => {}, async () => ({ ok: true, show: '«Новый ролик»', text: 'открыто.' }));
  assert.match(res.text, /Готово: «Новый ролик»/);
});
