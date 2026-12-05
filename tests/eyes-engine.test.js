'use strict';
// Постоянные глаза без запущенной Ollama: сами её запускают, а если не вышло — честно говорят почему.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), on() {} }, ipcMain: { on() {}, handle() {} }, screen: { on() {} } };
  return load.call(this, req, ...rest);
};
const local = require('../src/talk/local');
const senses = require('../src/senses/senses');
const eyes = require('../src/senses/eyes');

function fakeOllama(up) {
  global.fetch = async (url) => {
    if (!up.on) throw new Error('ECONNREFUSED');
    if (String(url).endsWith('/api/tags')) return { ok: true, json: async () => ({ models: up.models.map((name) => ({ name })) }) };
    throw new Error('не ждали ' + url);
  };
}

test('Ollama не запущена — глаза запускают её сами и берут свою модель', async () => {
  const up = { on: false, models: ['gemma3:4b'] };
  fakeOllama(up);
  let started = 0;
  local.ensureRunning = async () => {
    started++;
    up.on = true;
    return true;
  };
  const eng = await eyes.checkEngine({});
  assert.equal(started, 1);
  assert.equal(eng.kind, 'local');
  assert.equal(eng.model, 'gemma3:4b');
});

test('Ollama не запускается и облака нет — движок none, перезапуск не чаще раза в минуту', async (t) => {
  const up = { on: false, models: [] };
  fakeOllama(up);
  let started = 0;
  local.ensureRunning = async () => (started++, false);
  local.ollamaExe = () => 'C:\\ollama.exe';
  senses.cloudReady = () => false;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * 60 * 1000 });
  const eng = await eyes.checkEngine({});
  assert.equal(eng.kind, 'none');
  await eyes.checkEngine({}); // следующий шаг через 2,5 с — снова запускать не пытаемся
  assert.equal(started, 1);
});

test('вопрос про экран узнаётся в разных формулировках, обычная болтовня — нет', () => {
  const yes = [
    'что ты видишь на экране?',
    'что я сейчас делаю?',
    'чем я занят?',
    'что у меня открыто?',
    'прочитай, что написано',
    'что тут написано',
    'какая это вкладка?',
    'что за сайт',
    'подскажи по этому окну',
    'глянь сюда',
    'що ти бачиш на екрані?',
    'що я зараз роблю?',
    'подивись',
  ];
  const no = ['привет, как дела?', 'расскажи анекдот', 'поставь таймер на 5 минут', 'спасибо', 'я пошёл спать'];
  for (const q of yes) assert.ok(eyes.ABOUT_SCREEN.test(q), q);
  for (const q of no) assert.ok(!eyes.ABOUT_SCREEN.test(q), q);
});
