// Собирает three.js и @pixiv/three-vrm в один файл src/character/vendor.js для окна персонажа.
// Готовый файл лежит в репозитории, поэтому при обычном запуске эта сборка не нужна.
// Запускать после обновления three или @pixiv/three-vrm: npm run build:character.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
  stdin: {
    contents: [
      "export * from 'three';",
      "export { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';",
      "export { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';",
    ].join('\n'),
    resolveDir: root,
  },
  bundle: true,
  format: 'esm',
  minify: true,
  legalComments: 'eof',
  target: 'chrome120',
  outfile: path.join(root, 'src', 'character', 'vendor.js'),
});
console.log('Готово: src/character/vendor.js');
