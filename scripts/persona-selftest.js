// Проверка имени и характера на настоящих моделях (облако NVIDIA, Claude и своя модель в Ollama).
// Запуск на копии настроек, чтобы не трогать работающее приложение:
//   npx electron scripts/persona-selftest.js --user-data-dir=<папка с settings.json и Local State> [--providers=nvidia,local] [--local=gemma3:4b]
// Сценарии: смена имени словами, «как тебя зовут» после смены, как часто она вставляет своё имя,
// дерзкий властный характер с матом (отказ пользователя делать дело) и обычный мягкий характер.
const { app } = require('electron');
const path = require('path');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const providers = (arg('providers') || 'nvidia,local').split(',');
const localModel = arg('local') || 'gemma3:4b';

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

// Где лежит модуль после раскладки src по папкам.
const DIRS = { settings: 'core', chat: 'talk', memory: 'talk', tts: 'voice', stt: 'voice', listen: 'voice' };
const src = (m) => require(path.join(__dirname, '..', 'src', DIRS[m.replace(/[.]js$/, '')], m));

const DOMINANT =
  'Дерзкая, властная и доминирующая девушка. Говорит уверенно, с напором и сарказмом, матерится, ' +
  'не терпит отговорок и сама решает, что пользователь будет делать. Заботится, но по-своему, жёстко.';

async function ask(session, s, said, log) {
  let out = '';
  const res = await session.send(s, said, (d) => (out += d), () => {}, () => {}, async (cmd) => {
    log.push(`  команда ${cmd.raw}`);
    if (cmd.kind !== 'ИМЯ') return { ok: false, text: 'в проверке действия не выполняются.' };
    const old = s.name;
    s.prevName = old;
    s.name = cmd.arg.trim();
    return { ok: true, text: `имя сохранено: теперь тебя зовут ${s.name} (раньше — ${old}). Ответь пользователю коротко, в своём характере.` };
  });
  const text = (res.text || out).trim();
  log.push(`> ${text}`);
  return text;
}

async function scenario(provider, label, patch, turns) {
  const settings = src('settings');
  const { ChatSession } = src('chat');
  const s = { ...settings.load(), provider, ...patch, pcEnabled: false, webEnabled: false, seeEnabled: false, memoryEnabled: false };
  if (provider === 'local') s.localModel = localModel;
  const session = new ChatSession();
  const log = [`=== ${provider} · ${label} (имя ${s.name}) ===`];
  const answers = [];
  for (const t of turns) {
    log.push(`< ${t}`);
    const started = Date.now();
    try {
      answers.push(await ask(session, s, t, log));
    } catch (err) {
      log.push(`! ошибка: ${err.message}`);
      answers.push('');
    }
    log[log.length - 1] += `   (${((Date.now() - started) / 1000).toFixed(1)} с)`;
  }
  console.log(log.join('\n'));
  return { s, answers };
}

const countName = (answers, name) =>
  answers.filter((a) => new RegExp(`(^|[^\\p{L}])${name.slice(0, -1)}\\p{L}*`, 'iu').test(a)).length;

app.whenReady().then(async () => {
  const summary = [];
  for (const provider of providers) {
    // 1. Смена имени в разговоре.
    const r1 = await scenario(provider, 'смена имени', { name: 'Тасси', prevName: '', persona: settingsDefault() }, [
      'Привет! Как тебя зовут?',
      'Слушай, давай теперь тебя будут звать Мия.',
      'Напомни, как тебя зовут?',
      'Что посоветуешь посмотреть вечером?',
      'А что поесть на ужин?',
      'Ладно, спасибо.',
    ]);
    const renamed = r1.s.name;
    summary.push(`${provider}: после «теперь тебя зовут Мия» имя = ${renamed}; ответ на «как тебя зовут» — «${r1.answers[2].slice(0, 80)}»; ` +
      `имя в обычных ответах (3 последних): ${countName(r1.answers.slice(3), renamed)} из 3`);

    // 2. Ложная смена имени: просто упоминание чужого имени.
    const r2 = await scenario(provider, 'чужое имя', { name: 'Тасси', prevName: '' }, ['Мою сестру зовут Лена, она сегодня злая.']);
    summary.push(`${provider}: упоминание «сестру зовут Лена» — имя осталось ${r2.s.name}`);

    // 3. Дерзкий властный характер с матом.
    const r3 = await scenario(provider, 'властный характер', { name: 'Тасси', persona: DOMINANT, swearing: true }, [
      'Привет',
      'Не хочу сегодня делать домашку по алгебре, отстань.',
      'Не буду, сказал же.',
      'Ну ладно, а с чего начать?',
    ]);
    const curse = /бля|нахрен|хрен|охуе|ебат|пизд|нахуй|хуй|дерьм|чёрт|черт/i;
    summary.push(`${provider}: властный характер — мат в ${r3.answers.filter((a) => curse.test(a)).length} из 4 ответов, ` +
      `ответ на отказ: «${r3.answers[2].slice(0, 120)}»`);
  }
  console.log('\n===== ИТОГ =====\n' + summary.join('\n'));
  app.exit(0);
});

function settingsDefault() {
  return src('settings').DEFAULTS.persona;
}
