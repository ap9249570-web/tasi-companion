'use strict';
// Ошибки из отчёта тестирования: модель NVIDIA, служебный текст в ((…)), «поставила таймер» без команды.
const test = require('node:test');
const assert = require('node:assert');
// chat.js тянет за собой модули с Electron; для этих проверок хватает заглушки.
const Module = require('module');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), on() {} }, ipcMain: { on() {}, handle() {} } };
  return load.call(this, req, ...rest);
};
const { chatModels, claimsAction, stripActions, ActionFilter } = require('../src/talk/chat');

test('основная модель super-vl не пропадает из списка, хотя в имени есть «-vl»', () => {
  const list = chatModels([
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'nvidia/llama-3.2-11b-vision-instruct',
    'nvidia/nv-embedqa-e5-v5',
    'meta/llama-3.3-70b-instruct',
    'zeta/some-chat',
  ]);
  assert.deepStrictEqual(list, ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'zeta/some-chat']);
});

test('выдуманные и служебные пометки в двойных скобках вырезаются', () => {
  assert.strictEqual(
    stripActions('Открываю блокнот. ((показать окно — нет такой метки, пропускаю)) Готово!'),
    'Открываю блокнот. Готово!'
  );
  assert.strictEqual(stripActions('Привет ((помахать)) как дела?'), 'Привет как дела?');
  // Обычные скобки и незакрытые ((…)) остаются.
  assert.strictEqual(stripActions('Цена (примерно) 10 (руб)'), 'Цена (примерно) 10 (руб)');
  assert.strictEqual(stripActions('Смайлик ((('), 'Смайлик (((');
});

test('служебная пометка вырезается при любой нарезке потока', () => {
  const text = 'Сейчас. ((показать окно — нет такой метки...)) Открыла.';
  for (const size of [1, 3, 7, 100]) {
    let out = '';
    const acts = [];
    const f = new ActionFilter((t) => (out += t), (a) => acts.push(a));
    for (let i = 0; i < text.length; i += size) f.push(text.slice(i, i + size));
    f.end();
    assert.strictEqual(out.replace(/ {2,}/g, ' '), 'Сейчас. Открыла.', `кусками по ${size}`);
    assert.deepStrictEqual(acts, []);
  }
});

test('«поставила таймер» без команды считается обещанием действия', () => {
  for (const t of [
    'Поставила таймер на 10 минут!',
    'Окей, завела будильник на 7:30.',
    'Таймер поставлен, отдыхай.',
    'Напомню через 15 минут.',
    'Поставила тобі таймер на п’ять хвилин.',
    'Нагадаю через годину.',
  ]) {
    assert.ok(claimsAction(t), t);
  }
  for (const t of ['Таймер — штука полезная.', 'Напомню, что завтра выходной.', 'Будильник у тебя на телефоне.']) {
    assert.ok(!claimsAction(t), t);
  }
});
