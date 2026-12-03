const test = require('node:test');
const assert = require('node:assert');
const { Life, energyAt } = require('../src/core/life');
const { openers } = require('../src/senses/incall');

const at = (h, m = 0) => new Date(2026, 11, 3, h, m).getTime();
function make(hour, rnd = () => 0) {
  let now = at(hour);
  const life = new Life({ now: () => now, rnd });
  return { life, go: (min) => (now += min * 60000), set: (h, m) => (now = at(h, m)) };
}
const base = { mode: 'chatty', initiative: 'normal', userIdleSec: 20, senseComments: false };

test('ночью сонная, днём бодрая', () => {
  assert.ok(energyAt(3) < 0.3);
  assert.ok(energyAt(14) > 0.8);
});

test('похвала радует, ругань обижает, обида проходит', () => {
  const { life, go } = make(14);
  const m0 = life.state.mood;
  life.heard('ты умница, спасибо');
  assert.ok(life.state.mood > m0);
  life.heard('заткнись, дура');
  assert.ok(life.state.hurt >= 0.5);
  assert.match(life.promptLine(), /обижена/);
  go(180);
  life.tick();
  assert.ok(life.state.hurt < 0.1);
});

test('без разговора растёт скука и желание поболтать, потом она хочет заговорить', () => {
  const { life, go } = make(14);
  life.heard('привет');
  for (let i = 0; i < 60; i++) {
    go(1);
    life.tick({ userIdleSec: 20 });
  }
  assert.ok(life.state.needs.social > 0.6);
  const want = life.decide(base);
  assert.ok(want, 'чего-то хочет');
  if (want.talk) assert.match(life.takeUrge(), /\S/);
});

test('в игре во весь экран, в звонке и при выключенной инициативе ничего не хочет', () => {
  const { life } = make(14);
  life.state.needs = { bored: 1, curious: 1, social: 1, alone: 0 };
  assert.equal(life.decide({ ...base, fullscreen: true }), null);
  assert.equal(life.decide({ ...base, inCall: true }), null);
  assert.equal(life.decide({ ...base, initiative: 'off' }), null);
});

test('в тихом и рабочем режиме не заговаривает сама', () => {
  for (const mode of ['quiet', 'work']) {
    const { life } = make(14);
    life.state.needs = { bored: 0, curious: 0, social: 1, alone: 0 };
    const want = life.decide({ ...base, mode });
    assert.ok(!want || !want.talk, mode);
  }
});

test('после «курсы в 13:00» днём один раз спросит, как прошло', () => {
  const { life, set } = make(15);
  const memory = [{ id: 'a', text: 'По будням у пользователя курсы в 13:00' }, { id: 'b', text: 'Любит Доту' }];
  life.state.needs.social = 0.5;
  const want = life.decide({ ...base, memory });
  assert.equal(want.kind, 'followup');
  assert.match(life.takeUrge(), /курсы в 13:00/);
  assert.equal(life.followup(memory), null, 'второй раз за день не спрашивает');
  set(12, 30);
  life.state.asked = {};
  assert.equal(life.followup(memory), null, 'до курсов не спрашивает');
});

test('время в факте: «в 9 классе» — не время', () => {
  const { life } = make(20);
  assert.equal(life.followup([{ id: 'x', text: 'Учится в 9 классе' }]), null);
  assert.ok(life.followup([{ id: 'y', text: 'Тренировка в 18 часов' }]));
});

test('звонок: кто держит микрофон, кроме неё самой', () => {
  const out = [
    'HKEY_CURRENT_USER\\...\\microphone\\NonPackaged\\C:#Users#A#Discord#Discord.exe',
    '    LastUsedTimeStop    REG_QWORD    0x0',
    'HKEY_CURRENT_USER\\...\\microphone\\NonPackaged\\C:#Apps#Tasi.exe',
    '    LastUsedTimeStop    REG_QWORD    0x0',
    'HKEY_CURRENT_USER\\...\\microphone\\NonPackaged\\C:#x#brave.exe',
    '    LastUsedTimeStop    REG_QWORD    0x1dd8317387b7baa',
  ].join('\r\n');
  assert.deepEqual(openers(out, ['Tasi.exe']), ['Discord.exe']);
});
