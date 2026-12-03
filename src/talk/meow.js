'use strict';
// Кошачья манера речи: у модели-кошкодевочки (characterModel 'neko') в конце каждого предложения
// «мяу» (иногда «ня»). Работает на уже видимом тексте — после вырезания команд [[ ]] и меток ((…)),
// поэтому разбор команд не затрагивает, а в историю для модели «мяу» не попадает (она сама его не пишет,
// и повтор-фильтр не принимает его за заезженный оборот). Текст идёт потоком: придерживаем только
// хвост из знаков конца предложения, пока не ясно, что предложение закончилось.

const END = /[.!?…]+["»”)]*$/; // хвост, который может оказаться концом предложения
const DONE = /(?:мяу|ня|мур|мрр)[~!]*$/i; // уже по-кошачьи — второй раз не добавляем

class Meow {
  constructor(out, rand = Math.random) {
    this.out = out;
    this.rand = rand;
    this.hold = ''; // придержанный хвост «!» / «.» / «?»
    this.tail = ''; // последние символы выданного текста
    this.words = false; // с конца прошлого предложения уже были слова
    this.fences = 0; // ``` — внутри блока кода не мяукаем
  }

  word() {
    return this.rand() < 0.25 ? 'ня' : 'мяу';
  }

  emit(t) {
    if (!t) return;
    this.out(t);
    this.fences += (t.match(/```/g) || []).length;
    this.tail = (this.tail + t).slice(-40);
    if (/[\p{L}\p{N}]/u.test(t)) this.words = true;
  }

  // Перед знаком конца предложения: «Привет!» → «Привет, мяу!».
  meow(punct) {
    const skip =
      !this.words ||
      this.fences % 2 === 1 ||
      DONE.test(this.tail.trimEnd()) ||
      /^(?:\.\.|…)/.test(punct) || // многоточие — мысль не закончена
      /(?:^|\n)\s*\d+$/.test(this.tail) || // «1.» в списке
      /(?:^|[^\p{L}])\p{L}$/u.test(this.tail) || // «т.» в «т.е.» и инициалы
      /[\d]$/.test(this.tail) || // «3.» в числе
      /https?:\/\/\S*$/.test(this.tail);
    if (!skip) {
      const sep = /[\s,;:—–-]$/.test(this.tail) ? '' : ', ';
      this.emit(sep + this.word());
    }
    this.emit(punct);
    this.words = false;
  }

  push(t) {
    let s = this.hold + t;
    this.hold = '';
    for (;;) {
      // Знак конца, за которым уже пришёл пробел или перевод строки, — предложение закончилось.
      const m = /[.!?…]+["»”)]*(?=\s)/.exec(s);
      if (!m) break;
      this.emit(s.slice(0, m.index));
      this.meow(m[0]);
      s = s.slice(m.index + m[0].length);
    }
    const tail = END.exec(s);
    if (tail) {
      this.emit(s.slice(0, tail.index));
      this.hold = tail[0];
    } else {
      this.emit(s);
    }
  }

  // Часть ответа перед командой: придержанный знак выдаём (с «мяу», если это конец предложения).
  flush() {
    const punct = this.hold;
    this.hold = '';
    if (punct) this.meow(punct);
  }

  // Конец ответа: последнее предложение тоже заканчиваем «мяу», даже без точки
  // (кроме оборванного на запятой или пробеле — туда «мяу» не прилепишь красиво).
  end() {
    if (this.hold) this.flush();
    else if (this.words && !/[\s,:;]$/.test(this.tail)) this.meow('');
    this.words = false;
  }
}

const isNeko = (settings) => /^neko/.test(settings?.characterModel || '');

module.exports = { Meow, isNeko };
