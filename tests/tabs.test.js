// Выбор вкладки браузера по просьбе (src/pc/tabs.js): npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { match, cleanTitle } = require('../src/pc/tabs');

const TABS = [
  { title: 'Новый чат - Claude - Brave', active: false },
  { title: 'Lo-fi beats to study - YouTube - Brave', active: false },
  { title: 'Входящие (3) - user@gmail.com - Gmail - Brave', active: false },
  { title: 'Магическая битва 2 сезон 5 серия смотреть онлайн — AnimeGO - Brave', active: true },
  { title: 'Курсовая работа - Google Документы - Brave', active: false },
  { title: 'Обзор ноутбука - YouTube - Brave - Использование памяти: 210 МБ', active: false },
];
const pick = (q, tabs = TABS) => match(q, tabs)?.tab.title || null;

test('назначение вкладки: YouTube, Claude («Cloud»), почта, аниме', () => {
  assert.match(pick('ютуб'), /YouTube/);
  assert.match(pick('переключись на YouTube'), /YouTube/);
  for (const q of ['Claude', 'клод', 'клауд', 'Cloud', 'вкладку с клодом']) assert.match(pick(q), /Claude/, q);
  for (const q of ['Gmail', 'почту', 'джимейл']) assert.match(pick(q), /Gmail/, q);
  for (const q of ['вкладку с аниме', 'где серия', 'аниме']) assert.match(pick(q), /AnimeGO/, q);
});

test('по словам из заголовка', () => {
  assert.match(pick('курсовую'), /Курсовая/);
  assert.match(pick('обзор ноутбука'), /Обзор ноутбука/);
});

test('нет подходящей — null, а не первая попавшаяся', () => {
  assert.equal(pick('твиттер'), null);
  assert.equal(pick('вкладку'), null);
  assert.equal(pick(''), null);
});

test('номер из списка', () => {
  assert.match(pick('2'), /Lo-fi/);
  assert.match(pick('вкладка 3'), /Gmail/);
  assert.equal(pick('42'), null);
});

test('при равенстве — уже активная вкладка', () => {
  const tabs = [{ title: 'A - YouTube', active: false }, { title: 'B - YouTube', active: true }];
  const m = match('ютуб', tabs);
  assert.equal(m.tab.title, 'B - YouTube');
  assert.equal(m.ties, 2);
});

test('хвосты браузера убираются из заголовка', () => {
  assert.equal(cleanTitle('Обзор ноутбука - YouTube - Brave - Использование памяти: 210 МБ'), 'Обзор ноутбука - YouTube');
  assert.equal(cleanTitle('Claude - Google Chrome'), 'Claude');
});

test('имена вкладок Brave по-русски: обёртка «Вкладка "…"», закреплённые, память, звук', () => {
  assert.equal(cleanTitle('Вкладка "Вкладка "Покращення плану - Claude" закреплена" использует 271 МБ памяти'), 'Покращення плану - Claude');
  assert.equal(cleanTitle('Вкладка "(28) Топ 10 - YouTube" воспроизводится аудио" использует 679 МБ памяти'), '(28) Топ 10 - YouTube');
  assert.equal(cleanTitle('Tab "Inbox - Gmail" pinned" uses 12 MB of memory'), 'Inbox - Gmail');
});

const ROW = [
  { hwnd: 1, title: 'Вкладка "Вкладка "Покращення плану - Claude" закреплена"', active: false },
  { hwnd: 1, title: 'Вкладка "Вкладка "(28) СОТРУДНИК ВЫГНАЛ - YouTube" закреплена"', active: false },
  { hwnd: 1, title: 'Вкладка "Вкладка "Шкільні дні - дивитись аніме онлайн | AnimeON" закреплена"', active: false },
  { hwnd: 1, title: 'Вкладка "Вкладка "Входящие (5 652) - Gmail" закреплена"', active: false },
  { hwnd: 1, title: 'Вкладка "(28) Топ 10 лучших видео - YouTube"', active: true },
];

test('следующая, предыдущая, первая, последняя — по порядку в окне', () => {
  assert.match(pick('следующую вкладку', ROW), /Claude/); // после последней — первая
  assert.match(pick('предыдущая', ROW), /Gmail/);
  assert.match(pick('первая вкладка', ROW), /Claude/);
  assert.match(pick('последняя', ROW), /Топ 10/);
  assert.match(pick('на другую вкладку', ROW), /Claude/);
});

test('другая вкладка YouTube — не та, что открыта сейчас', () => {
  assert.match(pick('YouTube', ROW), /Топ 10/);
  assert.match(pick('другая YouTube', ROW), /СОТРУДНИК/);
});

test('закреплённые вкладки находятся по назначению', () => {
  assert.match(pick('аниме', ROW), /AnimeON/);
  assert.match(pick('клауд', ROW), /Claude/);
  assert.match(pick('джимейл', ROW), /Gmail/);
});
