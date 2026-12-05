'use strict';
// Пока висит карточка «Да / Нет», кнопка ↑ должна отправлять набранный ответ, как Enter.
const test = require('node:test');
const assert = require('node:assert');
const { sendLocked } = require('../src/renderer/confirmwords');

test('↑ выключена, пока Тася отвечает', () => {
  assert.strictEqual(sendLocked(true, false), true);
});

test('↑ работает, когда ждём «да» или «нет», даже если Тася занята', () => {
  assert.strictEqual(sendLocked(true, true), false);
});

test('↑ работает в обычном состоянии', () => {
  assert.strictEqual(sendLocked(false, false), false);
  assert.strictEqual(sendLocked(false, true), false);
});
