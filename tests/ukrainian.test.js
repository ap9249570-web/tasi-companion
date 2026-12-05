'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalize, numberWords } = require('../src/voice/uktext');
const { confirmAnswer } = require('../src/renderer/confirmwords');
const { addressed, fixName } = require('../src/talk/namefix');

test('числа словами по-украински', () => {
  assert.strictEqual(numberWords(0), 'нуль');
  assert.strictEqual(numberWords(25), "двадцять п'ять");
  assert.strictEqual(numberWords(2024), 'дві тисячі двадцять чотири');
  assert.strictEqual(numberWords(1000000), 'один мільйон');
  assert.strictEqual(numberWords(11000), 'одинадцять тисяч');
});

test('текст для украинского голоса: цифры, время, латиница, русские буквы', () => {
  assert.strictEqual(normalize('О 7:30 відкрию YouTube'), 'о сім тридцять відкрию ютуб');
  assert.strictEqual(normalize('Гучність 25%'), "гучність двадцять п'ять відсотків");
  assert.strictEqual(normalize('Ну это'), 'ну ето');
  assert.strictEqual(normalize('Дев’ять'), "дев'ять");
});

test('«да / нет» по-украински', () => {
  assert.strictEqual(confirmAnswer('Так'), 'yes');
  assert.strictEqual(confirmAnswer('так, надсилай'), 'yes');
  assert.strictEqual(confirmAnswer('Добре, видаляй, будь ласка'), 'yes');
  assert.strictEqual(confirmAnswer('ні'), 'no');
  assert.strictEqual(confirmAnswer('так ні'), 'no');
  assert.strictEqual(confirmAnswer('не надсилай'), 'no');
  assert.strictEqual(confirmAnswer('скасуй'), 'no');
  assert.strictEqual(confirmAnswer('так, але спочатку покажи'), 'unclear');
  // русские ответы работают как раньше
  assert.strictEqual(confirmAnswer('да, отправляй'), 'yes');
  assert.strictEqual(confirmAnswer('да нет'), 'no');
});

test('имя по-украински: «Тасі» и звательный «Тасю»', () => {
  assert.ok(addressed('Тасі, відкрий телеграм', 'Тасси'));
  assert.ok(addressed('Слухай, Тасі, яка погода?', 'Тасси'));
  assert.strictEqual(fixName('Привіт, Тасю, як справи', 'Тасси'), 'Привіт, Тасси, як справи');
  assert.strictEqual(addressed('Викличи таксі до вокзалу', 'Тасси'), null);
});
