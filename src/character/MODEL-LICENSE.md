# Модели персонажа

Внешность выбирается в настройках («Персонаж» → «Внешность») или в меню персонажа по правой кнопке.

- `models/shino.vrm` — **Сэндагая Шино** (千駄ヶ谷篠), образец VRoid Studio от VRoid Project (pixiv Inc.).
- `models/vita.vrm` — **Вита** (ヴィータ, AvatarSample_F), образец VRoid Studio от VRoid Project (pixiv Inc.).

  Обе модели из ранних версий VRoid Studio, которые VRoid Project выложил под
  [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
  ([условия образцов VRoid](https://vroid.pixiv.help/hc/en-us/articles/4402614652569),
  копии взяты с [OpenGameArt](https://opengameart.org/content/vroid-studio-cc0-models)). Условия, записанные в самих
  файлах: пользоваться может кто угодно, в том числе в коммерческих целях, изменять и распространять можно,
  указывать автора не обязательно. Изменено для Tasi: текстуры уменьшены до 1024 пикселей (`scripts/shrink-vrm.js`).

- `models/neko.vrm` и `models/neko2.vrm` — кошкодевочки **Нэко** и **Мия**: официальные образцы **AvatarSample_B** и **AvatarSample_A** от VRoid Project (pixiv Inc.),
  копии с зеркала [B](https://dist.ayaka.moe/vrm-models/VRoid-Hub/AvatarSample-B/AvatarSample_B.vrm) и [A](https://dist.ayaka.moe/vrm-models/VRoid-Hub/AvatarSample-A/AvatarSample_A.vrm). Условия, записанные в самих файлах
  ([лицензия VRoid Hub](https://hub.vroid.com/license?allowed_to_use_user=everyone&characterization_allowed_user=everyone&corporate_commercial_use=allow&credit=unnecessary&modification=allow&personal_commercial_use=profit&redistribution=allow&sexual_expression=allow&version=1&violent_expression=allow)):
  пользоваться может кто угодно, в том числе в коммерческих целях, изменять и распространять можно, указывать автора не обязательно.
  Изменено для Tasi: текстуры уменьшены до 1024 пикселей (`scripts/shrink-vrm.js`). Кошачьи ушки и хвост дорисовывает
  `character.js` (`addEars`, `addTail`), в файлах моделей их нет.

- `tasi.vrm` — прежняя Таси: образец **VRM1_Constraint_Twist_Sample** от pixiv Inc. из репозитория
  [pixiv/three-vrm](https://github.com/pixiv/three-vrm/tree/dev/packages/three-vrm/examples/models),
  © 2022 pixiv Inc., лицензия [VRM Public License 1.0](https://vrm.dev/licenses/1.0/): использовать может кто угодно,
  в том числе в коммерческих целях; изменение и распространение разрешены; указывать автора не обязательно.
  Изменено: волосы перекрашены в тёмно-синий, глаза в фиолетовый, брови и шорты в тёмно-синий,
  текстуры тела уменьшены до 1024 пикселей, имя модели — «Tasi».

`vendor.js` — сборка [three.js](https://threejs.org) (MIT) и
[@pixiv/three-vrm](https://github.com/pixiv/three-vrm) (MIT), см. `npm run build:character`.

# Движения

`motions.json` — записанные движения, перенесённые на скелет VRM (`scripts/motions`):

- Стойка (`idle`) — `idle_loop.vrma` из [pixiv/ChatVRM](https://github.com/pixiv/ChatVRM),
  © pixiv Inc., лицензия MIT.
- Ходьба и жесты (`walk`, `wave`, `joy`, `bow`, `wow`; кланяется — дубль `bow_normal_001`) — из
  [Bandai Namco Research Motion Dataset](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset),
  © Bandai Namco Research Inc., лицензия [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/):
  можно использовать и изменять с указанием автора, **но не в коммерческих целях**.
  Изменено: перенос на скелет VRM, ходьба вырезана в один цикл, повторы в жестах укорочены.
- Жесты с пальцами (`talk` — говорит и жестикулирует, `folded` — руки скрещены, `dance`, `nod`, `no`, `magic`,
  `punch`, `bonk`, `drink`, `call` — ладонь к уху, `press` — нажимает кнопку) и занятия с предметами
  (`throw`, `open`, `lantern`, `water`, `pickup`, `harvest`, `phone`) — из
  [Universal Animation Library 1 и 2](https://quaternius.com/packs/universalanimationlibrary.html) от Quaternius,
  лицензия [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Изменено: перенос на скелет VRM,
  танец повторён 4 раза, заклинание собрано из трёх частей.
- Машет (`wave`) и радуется (`joy`) — сделаны вручную по ключевым позам (`scripts/motions/handmade/gen.mjs`),
  часть проекта Tasi.
