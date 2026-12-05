const test = require('node:test');
const assert = require('node:assert');
const { createTogether, isVideoWindow } = require('../src/senses/together');

const yt = { proc: 'chrome', title: 'Фрирен — 5 серия - YouTube — Google Chrome', full: true };
const base = { mode: 'chatty', initiative: 'normal', seeEnabled: true, seeAlways: true };

function make() {
  let t = 1e9;
  const tg = createTogether({ now: () => t });
  return { tg, go: (sec) => (t += sec * 1000), at: () => t };
}

test('видео узнаёт по плееру и заголовку вкладки', () => {
  assert.ok(isVideoWindow(yt));
  assert.ok(isVideoWindow({ proc: 'vlc', title: 'film.mkv' }));
  assert.ok(!isVideoWindow({ proc: 'chrome', title: 'Почта — Gmail' }));
  assert.ok(!isVideoWindow({ proc: 'code', title: 'youtube.js' }));
});

test('начало, первая реплика по новому кадру, потом пауза', () => {
  const { tg, go, at } = make();
  const i = { settings: base, fg: yt, idleSec: 600, eyesAt: 0, heardAt: 0, quietMs: null };
  assert.equal(tg.tick(i), 'start');
  go(30);
  assert.equal(tg.tick(i), ''); // фильм только начался
  go(70);
  assert.equal(tg.tick(i), ''); // нового ничего не видела
  i.eyesAt = at();
  assert.equal(tg.tick(i), 'moment');
  tg.said(true, i);
  go(60);
  i.eyesAt = at();
  assert.equal(tg.tick(i), ''); // рано: 3 минуты, а без ответа в полтора раза дольше
  go(220);
  assert.equal(tg.tick(i), 'moment');
});

test('не перебивает героев и молчит в тихом режиме', () => {
  const { tg, go, at } = make();
  const i = { settings: base, fg: yt, idleSec: 0, eyesAt: 0, heardAt: 0, quietMs: 300 };
  tg.tick(i);
  go(120);
  i.heardAt = at();
  assert.equal(tg.tick(i), ''); // в видео говорят
  i.quietMs = 2500;
  assert.equal(tg.tick(i), 'moment');
  const q = make();
  assert.equal(q.tg.tick({ ...i, settings: { ...base, mode: 'quiet' } }), '');
  assert.equal(q.tg.tick({ ...i, settings: { ...base, watchTogether: false } }), '');
  assert.equal(q.tg.tick({ ...i, settings: { ...base, seeAlways: false } }), ''); // ни глаз, ни слуха
});

test('без ответа отзывается реже', () => {
  const { tg, go, at } = make();
  const i = { settings: base, fg: yt, idleSec: 0, eyesAt: 0, heardAt: 0, quietMs: null };
  tg.tick(i);
  go(100);
  i.eyesAt = at();
  assert.equal(tg.tick(i), 'moment');
  tg.said(true, i);
  tg.said(true, i);
  go(200);
  i.eyesAt = at();
  assert.equal(tg.tick(i), ''); // 2 без ответа: ждёт 6 минут
  tg.replied();
  assert.equal(tg.tick(i), 'moment');
});
