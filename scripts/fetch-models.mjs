// Скачивает модели для встраивания в сборку, чтобы пользователю ничего не нужно было качать:
//  - распознавание речи: GigaAM v4 (русский и английский, с пунктуацией) для sherpa-onnx;
//  - голоса: русские нейросетевые голоса Piper (Ирина и Дмитрий) и украинская модель Piper на три голоса
//    (Тетяна, Лада, Микита; лицензия CC0);
//  - определение речи: Silero VAD (для режима «Всегда слушать»).
// Запускается при сборке: npm run fetch-models.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'models');
const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

// GigaAM v4 распознаёт короткую фразу за ~0,2 с, Whisper turbo на том же компьютере — за ~3 с (замер 2 декабря 2026),
// и Whisper к тому же обрезал концы фраз. Лицензия MIT (models/asr/gigaam/LICENSE).
const ASR = {
  archive: 'asr-models/sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28.tar.bz2',
  dir: 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28',
};
const VOICES = { irina: 'ru_RU-irina-medium', dmitri: 'ru_RU-dmitri-medium' };
const UK_VOICE = 'uk_UA-ukrainian_tts-medium';

// Украинская модель Piper читает буквы, а не звуки espeak, но sherpa-onnx по её описанию этого не понимает.
// Дописываем в описание модели (metadata_props, поле 14 формата ONNX), что вход — буквы со служебными
// метками начала, конца и паузы между буквами, как их ставит сам Piper. Сама модель не меняется.
function patchCharsModel(src, dst) {
  const varint = (n) => {
    const b = [];
    while (n > 127) (b.push((n & 127) | 128), (n >>>= 7));
    b.push(n);
    return Buffer.from(b);
  };
  const field = (num, buf) => Buffer.concat([Buffer.from([(num << 3) | 2]), varint(buf.length), buf]);
  const entry = (k, v) => field(14, Buffer.concat([field(1, Buffer.from(k)), field(2, Buffer.from(v))]));
  const meta = { frontend: 'characters', add_blank: '1', use_eos_bos: '1', bos_id: '1', eos_id: '2', blank_id: '0', punctuations: '! , . : ; ? —' };
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, Buffer.concat([fs.readFileSync(src), ...Object.entries(meta).map(([k, v]) => entry(k, v))]));
}

// Большие файлы с GitHub иногда обрываются на середине — пробуем несколько раз.
async function download(url, file, attempts = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return;
    } catch (err) {
      if (i >= attempts) throw new Error(`Не удалось скачать ${url}: ${err.message}`);
      console.log(`  попытка ${i} не удалась (${err.cause?.code || err.message}), повторяю…`);
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

async function fetchArchive(rel, tmp) {
  const file = path.join(tmp, path.basename(rel));
  console.log('Скачиваю', rel);
  await download(`${BASE}/${rel}`, file);
  execFileSync('tar', ['-xjf', path.basename(file)], { cwd: tmp });
  fs.rmSync(file);
}

function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

const asrDst = path.join(out, 'asr', 'gigaam');
const vadDst = path.join(out, 'vad', 'silero_vad.onnx');
const ttsDst = path.join(out, 'tts');
const exists = (p) => fs.existsSync(p);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tasi-models-'));
try {
  if (!exists(path.join(asrDst, 'tokens.txt'))) {
    await fetchArchive(ASR.archive, tmp);
    const src = path.join(tmp, ASR.dir);
    for (const file of ['encoder.int8.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', 'LICENSE']) {
      copy(path.join(src, file), path.join(asrDst, file));
    }
    fs.rmSync(src, { recursive: true, force: true });
  }
  if (!exists(vadDst)) {
    console.log('Скачиваю silero_vad.onnx');
    fs.mkdirSync(path.dirname(vadDst), { recursive: true });
    await download(`${BASE}/asr-models/silero_vad.onnx`, vadDst);
  }
  for (const [id, name] of Object.entries(VOICES)) {
    if (exists(path.join(ttsDst, id, 'tokens.txt'))) continue;
    await fetchArchive(`tts-models/vits-piper-${name}.tar.bz2`, tmp);
    const src = path.join(tmp, `vits-piper-${name}`);
    copy(path.join(src, `${name}.onnx`), path.join(ttsDst, id, 'model.onnx'));
    copy(path.join(src, 'tokens.txt'), path.join(ttsDst, id, 'tokens.txt'));
    // Данные произношения одинаковы для всех голосов — храним одну копию.
    if (!exists(path.join(ttsDst, 'espeak-ng-data'))) {
      copy(path.join(src, 'espeak-ng-data'), path.join(ttsDst, 'espeak-ng-data'));
    }
    fs.rmSync(src, { recursive: true, force: true });
  }
  if (!exists(path.join(ttsDst, 'ukrainian', 'tokens.txt'))) {
    await fetchArchive(`tts-models/vits-piper-${UK_VOICE}.tar.bz2`, tmp);
    const src = path.join(tmp, `vits-piper-${UK_VOICE}`);
    patchCharsModel(path.join(src, `${UK_VOICE}.onnx`), path.join(ttsDst, 'ukrainian', 'model.onnx'));
    copy(path.join(src, 'MODEL_CARD'), path.join(ttsDst, 'ukrainian', 'MODEL_CARD'));
    copy(path.join(src, 'tokens.txt'), path.join(ttsDst, 'ukrainian', 'tokens.txt'));
    fs.rmSync(src, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('Модели готовы в', out);
