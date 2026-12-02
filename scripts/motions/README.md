# Как получен src/character/motions.json

Готовый файл лежит в репозитории, пересобирать его не нужно. Записи переносятся на скелет модели
один раз в браузере (Playwright): по позициям суставов актёра считаются повороты костей VRM, так что
пропорции модели не важны.

Исходники (в репозиторий не входят):
- `idle_loop.vrma` — стойка из [pixiv/ChatVRM](https://github.com/pixiv/ChatVRM) (MIT).
- `bvh/*.bvh` — [Bandai Namco Research Motion Dataset](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset) (CC BY-NC 4.0).

Сборка в отдельной папке, где лежат этот каталог, `tasi.vrm`, `idle_loop.vrma` и `bvh/`:

```
npm i three@0.187.0 @pixiv/three-vrm@3.6.0 @pixiv/three-vrm-animation@3.6.0 esbuild playwright
# vendor.js: three + GLTFLoader + BVHLoader + three-vrm + three-vrm-animation (esbuild --bundle --format=esm)
node run.js jobs.json motions.json        # перенос всех клипов
node finalize.js ../src/character/motions.json  # выбор, укорачивание повторов, округление
```

Скорость шага в `finalize.js` (0.98 м/с) — замер того, как быстро опорная стопа модели уходит назад:
с ней ступни не скользят, пока окно едет по экрану.

## Движения Quaternius UAL (с пальцами)

Клипы `talk`, `folded`, `dance`, `nod`, `no`, `magic`, `punch`, `bonk`, `drink`, `call`, `press` взяты из
[Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html) и
[Universal Animation Library 2](https://quaternius.com/packs/universalanimationlibrary2.html) от Quaternius
(CC0, скачано с OpenGameArt). Перенос — в папке `ual/`: по мировым поворотам костей относительно позы
`A_TPose` считаются локальные повороты нормализованных костей VRM, включая пальцы.

```
# в отдельной папке: ual/*, src/character/vendor.js, ual1.glb (AnimationLibrary_Godot_Standard.glb), ual2.glb (UAL2_Standard.glb)
electron run.js conv jobs.json raw.json         # перенос клипов (electron из node_modules проекта)
node finalize.js old-motions.json raw.json motions.json   # old-motions.json — прежний motions.json
```

С этого набора смещение таза и скорость шага хранятся в долях высоты таза (`hipsNorm`), поэтому движения
подходят моделям разного роста. Записи — для моделей VRM 1.0; у моделей VRM 0.x окно персонажа
отражает повороты по осям X и Z.

## Переделка старых клипов (декабрь 2026)

`convert.js` теперь берёт из записи ещё и повороты кисти и головы относительно предплечья и шеи
(раньше кисть и голова застывали вместе с родителем). Новые дубли: машет — `dataset-2_wave-right-hand_feminine_001`
(первые 4,5 с), радуется — `dataset-2_wave-both-hands_youthful_001` (руки вверх), кланяется —
`dataset-1_bow_normal_001` (вежливый поклон, руки сложены). Ходьба — та же запись, с кистями и головой.
Замена в готовом файле: `node finalize-v2.js ../../src/character/motions.json raw.json ../../src/character/motions.json`.
Пальцы у этих клипов задаёт окно персонажа (`GESTURE_HANDS` в character.js): раскрытая ладонь, мягко согнутые и т. п.
