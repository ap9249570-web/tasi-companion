'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Meow, isNeko } = require('../src/talk/meow');

// Прогоняет текст кусками заданного размера (как приходит поток от модели).
function run(text, size = 3, word = 'мяу') {
  let out = '';
  const m = new Meow((t) => (out += t), () => (word === 'ня' ? 0 : 0.9));
  for (let i = 0; i < text.length; i += size) m.push(text.slice(i, i + size));
  m.end();
  return out;
}

test('мяу в конце каждого предложения, при любой нарезке потока', () => {
  for (const size of [1, 2, 5, 100]) {
    assert.strictEqual(run('Привет! Как дела? Я тут.', size), 'Привет, мяу! Как дела, мяу? Я тут, мяу.');
  }
});

test('иногда ня', () => {
  assert.strictEqual(run('Ладно.', 4, 'ня'), 'Ладно, ня.');
});

test('конец ответа без точки тоже мяукает', () => {
  assert.strictEqual(run('Хорошо'), 'Хорошо, мяу');
  assert.strictEqual(run('Хорошо, '), 'Хорошо, ');
});

test('не трогает числа, списки, ссылки, многоточие и сокращения', () => {
  assert.strictEqual(run('Версия 3.5 вышла.'), 'Версия 3.5 вышла, мяу.');
  assert.strictEqual(run('Список:\n1. Хлеб\n2. Молоко'), 'Список:\n1. Хлеб\n2. Молоко, мяу');
  assert.strictEqual(run('Ну... ладно.'), 'Ну... ладно, мяу.');
  assert.strictEqual(run('Это т. е. пример.'), 'Это т. е. пример, мяу.');
  assert.strictEqual(run('Смотри https://ya.ru/a.b тут.'), 'Смотри https://ya.ru/a.b тут, мяу.');
});

test('не мяукает дважды и не мяукает в коде', () => {
  assert.strictEqual(run('Мур-мяу! Ага.'), 'Мур-мяу! Ага, мяу.');
  assert.strictEqual(run('```\nx = 1. y\n```'), '```\nx = 1. y\n```');
});

test('выбор модели включает стиль', () => {
  assert.ok(isNeko({ characterModel: 'neko' }));
  assert.ok(isNeko({ characterModel: 'neko2' }));
  assert.ok(!isNeko({ characterModel: 'shino' }));
});

test('перед командой: точка и мяу выдаются сразу (flush), без лишнего пробела', () => {
  let out = '';
  const m = new Meow((t) => (out += t), () => 0.9);
  m.push('Открываю.');
  assert.strictEqual(out, 'Открываю');
  m.flush();
  assert.strictEqual(out, 'Открываю, мяу.');
  m.push(' Готово.');
  m.end();
  assert.strictEqual(out, 'Открываю, мяу. Готово, мяу.');
});
