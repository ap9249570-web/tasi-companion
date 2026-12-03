# Как устроена Тасси

Схема рисуется прямо на GitHub. Стрелка «А → Б» значит «А пользуется Б».

```mermaid
flowchart TB
  subgraph windows["Окна (то, что видит пользователь)"]
    chatwin["Окно чата<br/>renderer/"]
    charwin["Персонаж на рабочем столе<br/>character/"]
    eyewin["Невидимое окно глаз<br/>senses/eye/"]
  end

  main["main.js<br/>главный процесс: связывает всё"]

  chatwin <-- "preload.js<br/>сообщения" --> main
  charwin <-- "character/preload.js" --> main
  eyewin <--> main

  subgraph talk["talk/ — разговор"]
    chat["chat.js<br/>запрос к ИИ, история"]
    commands["commands.js<br/>разбор команд [[…]]"]
    web["web.js, youtube.js<br/>интернет"]
    local["local.js<br/>свои модели (Ollama)"]
    memory["memory.js, memorize.js<br/>память"]
    namefix["namefix.js"]
  end

  subgraph voice["voice/ — голос"]
    listen["listen.js<br/>конец фразы, «угу»"]
    stt["stt.js<br/>речь → текст"]
    tts["tts.js<br/>текст → голос"]
    hearing["hearing.js<br/>звук компьютера"]
  end

  subgraph senses["senses/ — чувства"]
    sens["senses.js<br/>снимок экрана"]
    eyes["eyes.js<br/>постоянное зрение"]
    winwatch["winwatch.js<br/>активное окно"]
    clicks["clicks.js<br/>клики мыши"]
  end

  subgraph pc["pc/ — компьютер"]
    pcjs["pc.js<br/>список действий, подтверждения"]
    pcplay["pcplay.js<br/>окна и файлы"]
    desk["desk.js<br/>значки"]
    focus["focus.js<br/>строгий режим"]
    messenger["messenger.js<br/>Telegram, Discord"]
  end

  core["core/ — основа<br/>settings, models, log, pstypes, updates<br/>(ими пользуются все)"]

  main --> chat
  main --> listen & stt & tts & hearing
  main --> eyes & sens
  main --> pcjs & focus & desk
  main --> memory
  main --> charwin

  chat --> commands
  chat --> web & local
  chat -. "какие команды есть" .-> pcjs & sens
  chat --> namefix

  pcjs --> pcplay & messenger & desk
  pcplay --> desk & focus & pcjs
  desk --> pcjs & pcplay
  desk -- "несёт значок" --> charwin
  focus --> winwatch & pcplay
  eyes --> sens
  sens --> stt & hearing & pcjs
  charwin -- "лазает по окнам, реагирует на клики" --> winwatch & clicks
```

## Путь одной реплики

1. Пользователь говорит → окно чата пишет звук → `voice/listen.js` ждёт конец фразы → `voice/stt.js` переводит в текст.
2. `main.js` отдаёт текст в `talk/chat.js`, тот собирает подсказку (характер, память, что на экране) и шлёт запрос модели.
3. Ответ идёт кусками. `talk/commands.js` вырезает из него команды `[[…]]`, остальной текст идёт в чат и в `voice/tts.js`.
4. Команда:
   - интернет (`ПОИСК`, `ПОГОДА`…) выполняется в `talk/web.js`;
   - чувства (`ЭКРАН`, `ЗВУК`) — в `senses/senses.js`;
   - действие на компьютере — в `pc/pc.js`, опасное только после «Да» от пользователя;
   - результат возвращается модели, она отвечает уже по нему.
5. В фоне `talk/memorize.js` достаёт из разговора то, что стоит запомнить.

## Правила, чтобы ничего не ломалось

- Новый файл кладётся в папку по смыслу; общие вещи — в `core/`.
- Модули из `talk/`, `voice/`, `senses/`, `pc/` друг друга по возможности не вызывают: связывает их `main.js`.
- Чистую логику (без Electron) держим отдельно и покрываем тестами в `tests/`, как `talk/commands.js`.
- Ошибки не глотаем молча: `console.warn`/`console.error` попадают в журнал `%APPDATA%\tasi\logs\tasi.log`.
- Известное запутанное место: `pc.js`, `pcplay.js`, `desk.js` и `focus.js` вызывают друг друга по кругу.
  Сейчас это работает, но при правке одного из них проверяйте остальные (`npm run test:pcctl`).
- Перед PR: `npm run check` и `npm test` (на GitHub они идут сами).
