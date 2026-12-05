'use strict';
// Лог 5 декабря 2026: до действия «Сейчас поставлю на паузу», после — то же самое ещё раз и вопрос следом.
// Нужен один короткий ответ после действия: без «сейчас сделаю», без повтора и без вопроса.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), on() {} }, ipcMain: { on() {}, handle() {} } };
  return load.call(this, req, ...rest);
};
const local = require('../src/talk/local');
const { ChatSession, RepeatGate } = require('../src/talk/chat');
const { DEFAULTS } = require('../src/core/settings');

const settings = { ...DEFAULTS, provider: 'local', pcEnabled: true, pcControl: true, pcMinimize: true, webEnabled: true, memoryEnabled: false };

async function talk(replies, said, result = { ok: true, show: 'пауза — Brave', text: 'команда «пауза» выполнена.' }) {
  local.stream = async (session, s, system, messages, tokens, onDelta) => {
    const text = replies.shift() ?? '';
    // Модель шлёт текст кусками, как в жизни.
    for (const piece of text.match(/.{1,7}/gsu) || []) onDelta(piece);
    return { text };
  };
  const chat = new ChatSession();
  const res = await chat.send(settings, said, () => {}, () => {}, () => {}, async () => result);
  return res.text.trim();
}

test('«сейчас сделаю» до действия и повтор после него не показываются', async () => {
  const text = await talk(
    ['Сейчас поставлю на паузу. [[МЕДИА: пауза]]', 'Поставила на паузу. Если захочешь продолжить — скажи, запущу снова?'],
    'Останови видео, пожалуйста.'
  );
  assert.strictEqual(text, 'Поставила на паузу.');
});

test('после действия то же самое другими словами не повторяется', async () => {
  const text = await talk(
    ['Развернула. А какое видео? [[ОКНА: вернуть все]]', 'Окей, сейчас разверну. Развернула, окна на месте. А какое видео включить-то?'],
    'Разверни, пожалуйста, и какое-то видео включи.',
    { ok: true, show: 'свёрнутые окна возвращены', text: 'свёрнутые окна возвращены.' }
  );
  // «А какое видео?» — эхо его же слов, тоже выброшено.
  assert.strictEqual(text, 'Развернула.');
});

test('вопрос-эхо и «хорошо, поищу» перед видео выброшены', async () => {
  const text = await talk(
    ['Снежный человек? Хорошо, поищу. [[ВИДЕО: снежный человек]]', 'Включила новогодний фильм про снежного человека.'],
    'Давай снежный человек.',
    { ok: true, show: '«Снежный человек»', text: 'открыто и запущено видео.' }
  );
  assert.strictEqual(text, 'Включила новогодний фильм про снежного человека.');
});

test('за ответ не больше одного вопроса', () => {
  let out = '';
  const gate = new RepeatGate((t) => (out += t), { phrases: [], openers: [], sentences: [] }, { asked: { n: 0 } });
  gate.push('Понятно, отдохнул. Ты вроде в Чехии, там уже морозно? Или в комнате тепло? ');
  gate.end();
  assert.strictEqual(out.trim(), 'Понятно, отдохнул. Ты вроде в Чехии, там уже морозно?');
});

test('обычная фраза с «посмотрю» без обещания остаётся', () => {
  let out = '';
  const gate = new RepeatGate((t) => (out += t), { phrases: [], openers: [], sentences: [] }, { announce: true });
  gate.push('Я вчера весь вечер думала, что потом посмотрю этот фильм с тобой вместе. ');
  gate.end();
  assert.match(out, /посмотрю этот фильм/);
});

test('«Окей, щас» без команды: модель просят дать команду, обещание не показывается', async () => {
  const text = await talk(
    ['Окей, щас.', '[[ВИДЕО: любое]]', 'Включила смешной ролик про котов.'],
    'Включи какое-то видео.',
    { ok: true, show: '«Коты»', text: 'открыто и запущено видео.' }
  );
  assert.strictEqual(text, 'Включила смешной ролик про котов.');
});
