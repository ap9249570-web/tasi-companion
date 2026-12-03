// Разбор команд модели: «[[ВИД: аргумент]]» в потоке ответа, с опечатками, похожими латинскими буквами
// и круглыми скобками. Чистый модуль без Electron: проверяется тестами в tests/commands.test.js.
'use strict';

// Команды без аргумента.
const NO_ARG = ['НОВОСТИ', 'ТАЙМЕРЫ', 'ЭКРАН', 'ЗВУК'];

// «[[ВИД: аргумент]]». Длинные виды первыми, чтобы «ОТКРЫТЬ ФАЙЛ» не принять за «ОТКРЫТЬ».
function commandRe(kinds) {
  const alt = [...kinds].sort((a, b) => b.length - a.length).map((k) => k.replace(/ /g, '\\s+')).join('|');
  return new RegExp(`^\\[\\[\\s*(${alt})\\s*(?::\\s*([\\s\\S]*?))?\\s*\\]{0,2}$`, 'i');
}

// Выдуманная команда: заглавными русскими буквами, которой нет в списке («[[ДОМАШНЕЕ ЗАДАНИЕ: алгебра]]»).
// Маленькие модели в роли иногда так «действуют» — вслух такое не читаем.
const FAKE_COMMAND = /^\[\[\s*[А-ЯЁ][А-ЯЁ -]{2,}\s*(?::[\s\S]*)?\]\]$/;

// Название команды заглавными и русскими буквами: «знaчок» (с латинской «a») → «ЗНАЧОК». Аргумент не трогаем.
const LOOKALIKE = { a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', k: 'к', y: 'у', m: 'м', t: 'т', h: 'н', b: 'в' };
const fixKind = (s) =>
  s.replace(/^[^:]*/, (k) => (/[а-яё]/i.test(k) ? k.toLowerCase().replace(/[aeopcxkymthb]/g, (c) => LOOKALIKE[c]) : k).toUpperCase());

// Пропускает текст ответа к пользователю, но вырезает из него команду [[…]].
class CommandCutter {
  constructor(emit, onCommand, kinds, allKinds = kinds) {
    // После убранной команды не оставляем двойной пробел.
    this.emit = (t) => {
      if (this.dropped) t = t.replace(/^[ \t]+/, '');
      if (!t) return;
      this.dropped = false;
      emit(t);
    };
    this.onCommand = onCommand;
    this.allowed = kinds;
    this.kinds = [...new Set([...kinds, ...allKinds])];
    this.re = commandRe(this.kinds);
    this.buf = '';
    this.command = null;
  }

  push(delta) {
    if (this.command) return;
    this.buf += delta;
    for (;;) {
      // Команду модель иногда пишет в круглых скобках, как метку движения, и даже строчными:
      // «((ЗНАЧОК: папка | в угол))», «((значок: папка | в угол))». Метка движения ((махать)) — не команда.
      const sq = this.buf.indexOf('[[');
      let rd = this.buf.indexOf('((');
      while (rd !== -1 && (sq === -1 || rd < sq) && this.roundKind(this.buf.slice(rd + 2)) === 'no') {
        rd = this.buf.indexOf('((', rd + 2);
      }
      const round = rd !== -1 && (sq === -1 || rd < sq);
      const open = round ? rd : sq;
      if (open === -1) {
        const keep = /[[(]$/.test(this.buf) ? 1 : 0;
        this.emit(this.buf.slice(0, this.buf.length - keep));
        this.buf = this.buf.slice(this.buf.length - keep);
        return;
      }
      if (open > 0) {
        this.emit(this.buf.slice(0, open));
        this.buf = this.buf.slice(open);
      }
      const close = this.buf.indexOf(round ? '))' : ']]');
      if (close === -1) {
        // Скобки открыли, но это явно не команда — показываем как есть.
        if (this.buf.length > 600 || (!round && !this.couldBe())) {
          this.emit(this.buf.slice(0, 2));
          this.buf = this.buf.slice(2);
          continue;
        }
        return;
      }
      const raw = this.buf.slice(0, close + 2);
      const took = this.take(round ? `[[${fixKind(raw.slice(2, -2))}]]` : raw);
      if (took === true) return;
      if (!took) this.emit(this.buf.slice(0, close + 2));
      this.buf = this.buf.slice(close + 2);
    }
  }

  // Что после «((»: 'cmd' — команда, 'no' — метка движения или текст, 'wait' — пока не ясно.
  roundKind(rest) {
    const s = rest.replace(/^\s+/, '');
    const m = /^([\p{L} ]{2,30}?)\s*(:|\)\))/u.exec(s);
    if (!m) return /^[\p{L} ]{0,30}$/u.test(s) ? 'wait' : 'no';
    if (/^[А-ЯЁ]{2}/.test(s)) return 'cmd';
    return m[2] === ':' && nearestKind(fixKind(m[1]).trim(), this.kinds) ? 'cmd' : 'no';
  }

  // Начало после «[[» ещё может оказаться командой: «[[НАЙТИ Ф» — да, «[[1, 2» — нет.
  couldBe() {
    const head = this.buf.slice(2).replace(/^\s+/, '').split(/[:\]]/)[0].toUpperCase().replace(/\s+/g, ' ');
    // Заглавные русские буквы — похоже на команду, даже с опечаткой («[[ПРИЛОЖИЕ») или выдуманную: ждём «]]».
    const raw = this.buf.slice(2).replace(/^\s+/, '').split(/[:\]]/)[0];
    // Пока слово дописывается («[[Д», «[[ДОМ»), его конец ещё не известен.
    const open = !/[:\]]/.test(this.buf.slice(2));
    if (/^[А-ЯЁ][А-ЯЁ -]*$/.test(raw.trimEnd()) && (open || raw.trim().length >= 3)) return true;
    if (this.buf.slice(2).includes(':')) return Boolean(nearestKind(head.trim(), this.kinds));
    return this.kinds.some((k) => k.startsWith(head.trimEnd()) || head.startsWith(k));
  }

  // Ответ закончился: недописанная команда в конце тоже считается.
  end() {
    const b = this.buf.trim();
    const t = b.startsWith('((') && this.roundKind(b.slice(2)) === 'cmd' ? `[[${fixKind(b.slice(2).replace(/\)\)$/, ''))}]]` : b;
    if (!this.command && this.buf && !this.take(t)) this.emit(this.buf);
    this.buf = '';
  }

  take(raw) {
    let m = this.re.exec(raw);
    if (!m) {
      // Без рассуждения модель иногда пишет команду с опечаткой: «[[ПРИЛОЖИЕ: Telegram]]».
      const loose = /^\[\[\s*([А-ЯЁ][А-ЯЁ ]{2,}?)\s*(?::\s*([\s\S]*?))?\s*\]{0,2}$/.exec(raw);
      const near = loose && nearestKind(loose[1].replace(/\s+/g, ' '), this.kinds);
      if (!near) return FAKE_COMMAND.test(raw) ? (this.dropped = 'drop') : false;
      m = [raw, near, loose[2]];
    }
    const kind = m[1].toUpperCase().replace(/\s+/g, ' ');
    const arg = (m[2] || '').trim();
    if (!NO_ARG.includes(kind) && !arg) return false;
    if (!this.allowed.includes(kind)) return (this.dropped = 'drop');
    this.command = { kind, arg, raw: `[[${kind}${arg ? ': ' + arg : ''}]]` };
    this.buf = '';
    this.onCommand();
    return true;
  }
}

// Ближайший вид команды к написанному (не больше двух опечаток), или null.
function nearestKind(word, kinds) {
  const w = String(word).toUpperCase().replace(/Ё/g, 'Е');
  if (w.length < 4) return kinds.includes(w) ? w : null;
  let best = null;
  let bestD = 3;
  for (const k of kinds) {
    const d = editDistance(w, k.replace(/Ё/g, 'Е'));
    if (d < bestD) (best = k), (bestD = d);
  }
  return best;
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

module.exports = { NO_ARG, commandRe, fixKind, nearestKind, editDistance, CommandCutter };
