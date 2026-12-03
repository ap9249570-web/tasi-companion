// Разбор команд модели (src/talk/commands.js) на настоящих ошибках, которые делают модели: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { CommandCutter, fixKind, nearestKind } = require('../src/talk/commands');

const ALL = ['ПОИСК', 'НОВОСТИ', 'ПОГОДА', 'ОТКРЫТЬ', 'ПРИЛОЖЕНИЕ', 'САЙТ', 'ВИДЕО', 'SPOTIFY', 'НАЙТИ ФАЙЛ', 'ОТКРЫТЬ ФАЙЛ',
  'УДАЛИТЬ ФАЙЛ', 'ТАЙМЕР', 'БУДИЛЬНИК', 'ТАЙМЕРЫ', 'ОТМЕНИТЬ ТАЙМЕР', 'ГРОМКОСТЬ', 'МЕДИА', 'ОКНА', 'ПИТАНИЕ', 'ТЕМА',
  'НАЙТИ КОНТАКТ', 'НАПИСАТЬ', 'ПРОЧИТАТЬ ЧАТ', 'ЗАКРЫТЬ ВКЛАДКУ', 'ЗАКРЫТЬ ОКНО', 'ПОКАЗАТЬ В ПАПКЕ', 'ПЕРЕМЕСТИТЬ',
  'ПЕРЕИМЕНОВАТЬ', 'ЗНАЧОК', 'СОЗДАТЬ ПАПКУ', 'РАЗОБРАТЬ ПАПКУ', 'ВЕРНУТЬ', 'ФОКУС', 'ЭКРАН', 'ЗВУК', 'ИМЯ'];

// Прогоняет ответ модели кусками (как он приходит из сети) и возвращает показанный текст и команду.
function run(reply, { allowed = ALL, chunk = 3 } = {}) {
  let shown = '';
  let stopped = 0;
  const c = new CommandCutter((t) => (shown += t), () => stopped++, allowed, ALL);
  for (let i = 0; i < reply.length; i += chunk) c.push(reply.slice(i, i + chunk));
  c.end();
  return { shown, cmd: c.command, stopped };
}

for (const chunk of [1, 3, 50]) {
  test(`обычная команда, куски по ${chunk}`, () => {
    const r = run('Сейчас гляну. [[ПОГОДА: Москва]]', { chunk });
    assert.deepStrictEqual(r.cmd, { kind: 'ПОГОДА', arg: 'Москва', raw: '[[ПОГОДА: Москва]]' });
    assert.strictEqual(r.shown.trim(), 'Сейчас гляну.');
    assert.strictEqual(r.stopped, 1);
  });
}

test('длинный вид не путается с коротким: ОТКРЫТЬ ФАЙЛ, а не ОТКРЫТЬ', () => {
  assert.strictEqual(run('[[ОТКРЫТЬ ФАЙЛ: курсовая.docx]]').cmd.kind, 'ОТКРЫТЬ ФАЙЛ');
});

test('опечатка в названии: [[ПРИЛОЖИЕ: Telegram]]', () => {
  const r = run('Открываю. [[ПРИЛОЖИЕ: Telegram]]');
  assert.strictEqual(r.cmd.kind, 'ПРИЛОЖЕНИЕ');
  assert.strictEqual(r.cmd.arg, 'Telegram');
});

test('команда в круглых скобках и строчными: ((значок: папка | в угол))', () => {
  const r = run('Ладно. ((значок: Игры | в правый нижний угол))');
  assert.strictEqual(r.cmd.kind, 'ЗНАЧОК');
  assert.strictEqual(r.cmd.arg, 'Игры | в правый нижний угол');
  assert.strictEqual(r.shown.trim(), 'Ладно.');
});

test('латинские буквы-двойники в названии: знaчок с латинской a', () => {
  assert.strictEqual(fixKind('знaчок: Игры'), 'ЗНАЧОК: Игры');
  assert.strictEqual(run('((знaчок: Игры | влево))').cmd.kind, 'ЗНАЧОК');
});

test('метка движения ((помахать)) — не команда, текст остаётся', () => {
  const r = run('Привет ((помахать)) как дела?');
  assert.strictEqual(r.cmd, null);
  assert.ok(r.shown.includes('((помахать))'), r.shown);
});

test('команда без аргумента: [[ЭКРАН]]', () => {
  assert.strictEqual(run('Посмотрю. [[ЭКРАН]]').cmd.kind, 'ЭКРАН');
});

test('команда, которой нужен аргумент, без него не выполняется', () => {
  assert.strictEqual(run('[[ПОИСК]]').cmd, null);
});

test('выключенная в настройках команда не выполняется и не показывается', () => {
  const r = run('Удаляю [[УДАЛИТЬ ФАЙЛ: a.txt]] вот.', { allowed: ['ПОИСК'] });
  assert.strictEqual(r.cmd, null);
  assert.ok(!r.shown.includes('[['), r.shown);
});

test('выдуманная команда не читается вслух', () => {
  const r = run('Сделаю! [[ДОМАШНЕЕ ЗАДАНИЕ: алгебра]] Готово.');
  assert.strictEqual(r.cmd, null);
  assert.ok(!r.shown.includes('ДОМАШНЕЕ'), r.shown);
});

test('обычные двойные скобки в тексте не трогаем', () => {
  const r = run('Массив [[1, 2], [3, 4]] готов.');
  assert.strictEqual(r.cmd, null);
  assert.strictEqual(r.shown, 'Массив [[1, 2], [3, 4]] готов.');
});

test('недописанная команда в самом конце ответа тоже считается', () => {
  const r = run('Ищу. [[ПОИСК: курс доллара');
  assert.strictEqual(r.cmd.kind, 'ПОИСК');
  assert.strictEqual(r.cmd.arg, 'курс доллара');
});

test('после команды текст модели больше не берётся', () => {
  const r = run('[[ПОИСК: кошки]] А вот и результаты, которые я выдумала.');
  assert.strictEqual(r.cmd.arg, 'кошки');
  assert.ok(!r.shown.includes('выдумала'), r.shown);
});

test('nearestKind: не больше двух опечаток, короткие только точно', () => {
  assert.strictEqual(nearestKind('ГРОМКСТЬ', ALL), 'ГРОМКОСТЬ');
  assert.strictEqual(nearestKind('КОТ', ALL), null);
  assert.strictEqual(nearestKind('ХОЛОДИЛЬНИК', ALL), null);
});
