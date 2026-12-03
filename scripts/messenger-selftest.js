// Проверка сообщений в Telegram и Discord без запуска Tasi.
//   npx electron scripts/messenger-selftest.js telegram "Макс"   — только поиск: кто нашёлся (ничего не отправляет)
//   npx electron scripts/messenger-selftest.js discord "vlad"    — быстрый переход Ctrl+K: какой чат открылся
//   npx electron scripts/messenger-selftest.js open "Макс"     — открыть первый найденный чат и проверить его, ничего не вписывая и не отправляя
//   npx electron scripts/messenger-selftest.js read discord     — прочитать последние сообщения открытого чата (ничего не отправляет)
//   npx electron scripts/messenger-selftest.js saved             — отправить проверочное сообщение себе в «Избранное» Telegram
const { app } = require('electron');

app.whenReady().then(async () => {
  const m = require('../src/pc/messenger');
  const [what, query] = process.argv.slice(2).filter((a) => !a.startsWith('--') && !/selftest|^\.$/.test(a));
  try {
    if (what === 'saved') {
      const names = ['Saved Messages', 'Избранное'];
      let found;
      for (const q of names) {
        found = await m.findContact(`телеграм | ${q}`);
        console.log(found.text.split('\n').slice(0, 4).join('\n'));
        if (found.ok) break;
      }
      if (!found.ok) throw new Error('«Избранное» не нашлось');
      const text = `Проверка Tasi ${new Date().toLocaleTimeString('ru-RU')}`;
      const sent = await m.sendMessage(`телеграм | 1 | ${text}`, async (q, detail) => {
        console.log(`Карточка: ${q} «${detail}» → Да (проверка)`);
        if (!names.some((n) => q.includes(n))) throw new Error('получатель не «Избранное», не отправляю');
        return { yes: true };
      });
      console.log(sent.ok ? 'OK  ' : 'FAIL', sent.text);
      if (!sent.ok) process.exitCode = 1;
    } else if (what === 'read') {
      const r = await m.readChat(query || 'телеграм');
      console.log(r.ok ? 'OK  ' : 'FAIL', r.text);
      if (!r.ok) process.exitCode = 1;
    } else if (what === 'open') {
      const found = await m.findContact(`телеграм | ${query || ''}`);
      console.log(found.text.split('\n').slice(0, 3).join('\n'));
      if (!found.ok) throw new Error('никто не нашёлся');
      const r = await m.sendMessage('телеграм | 1 | (не отправляется)', async () => ({ yes: true }), { dry: true });
      console.log(r.ok ? 'OK  ' : 'FAIL', r.text);
      if (!r.ok) process.exitCode = 1;
    } else if (what === 'telegram' || what === 'discord') {
      const r = await m.findContact(`${what} | ${query || ''}`);
      console.log(r.ok ? 'OK  ' : 'FAIL', r.text);
    } else {
      console.log('Укажи: telegram "имя", discord "ник" или saved.');
    }
  } catch (err) {
    process.exitCode = 1;
    console.log('FAIL', err?.message || err);
  }
  app.exit(process.exitCode || 0); // app.quit() теряет код выхода
});
