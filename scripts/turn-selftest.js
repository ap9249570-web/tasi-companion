// Самопроверка определения конца реплики и коротких реакций (src/voice/listen.js), без микрофона: node scripts/turn-selftest.js
const assert = require('assert');
const { finished, asksToWait, drawl, reaction } = require('../src/voice/listen');

const RATE = 16000;
// Синтетический «голос»: тон f0 (Гц, функция времени) с гармониками, громкость amp(t).
function voice(sec, f0, amp = () => 0.3) {
  const out = new Float32Array(Math.round(sec * RATE));
  let ph = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    ph += (2 * Math.PI * f0(t)) / RATE;
    out[i] = amp(t) * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph));
  }
  return out;
}
const withSilence = (s) => {
  const out = new Float32Array(s.length + RATE / 2);
  out.set(s);
  return out;
};

// Текст
assert.strictEqual(finished('Какая завтра погода'), true);
assert.strictEqual(finished('Слушай, а что'), false);
assert.strictEqual(finished('Я хотел сказать ээээ'), false);
assert.strictEqual(finished('Ну вот, хм'), false);
assert.strictEqual(finished('Тасси, слушай'), false);
assert.strictEqual(asksToWait('Так, подожди'), true);
assert.strictEqual(asksToWait('Сейчас вспомню…'), true);
assert.strictEqual(asksToWait('Дай подумать'), true);
assert.strictEqual(asksToWait('Сколько секунд в минуте'), false);
assert.strictEqual(asksToWait('Включи музыку'), false);

// Интонация: тянет звук на ровной ноте — ждём; тон падает к концу или слоги — нет.
assert.strictEqual(drawl(withSilence(voice(1.2, () => 160))), true, 'протяжный ровный звук');
assert.strictEqual(drawl(withSilence(voice(1.2, (t) => 200 - 70 * t))), false, 'тон падает');
const syllables = voice(1.2, () => 160, (t) => ((t * 1000) % 180 < 110 ? 0.3 : 0.01));
assert.strictEqual(drawl(withSilence(syllables)), false, 'слоги с провалами');
assert.strictEqual(drawl(new Float32Array(RATE)), false, 'тишина');

// Реакции по смыслу, без повтора подряд
assert.ok(['понимаю', 'м-м, понимаю'].includes(reaction('у меня опять ничего не работает и')));
assert.ok(['ого', 'интересно'].includes(reaction('и представляешь, оказывается')));
let prev = '';
for (let i = 0; i < 20; i++) {
  const w = reaction('ну я пошёл в магазин и');
  assert.ok(['угу', 'ага', 'м-м'].includes(w) && w !== prev);
  prev = w;
}
console.log('turn-selftest: ok');
