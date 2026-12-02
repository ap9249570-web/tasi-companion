// Add-Type в скрытом PowerShell запускает компилятор csc.exe, и у того всплывает своё окно консоли
// (на экране мелькает «командная строка»), а сама сборка занимает около секунды. Поэтому каждый кусок C#
// собираем один раз в DLL во временной папке (имя — по содержимому), а дальше только загружаем готовую.
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'tasi-types');

function cacheTypes(script) {
  return script.replace(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/g, (_, src) => {
    const dll = path.join(DIR, `${crypto.createHash('sha1').update(src).digest('hex').slice(0, 16)}.dll`).replace(/'/g, "''");
    return [
      `$__src = @'`,
      src,
      `'@`,
      `$__dll = '${dll}'`,
      'if (-not (Test-Path $__dll)) { try { New-Item -ItemType Directory -Force (Split-Path $__dll) | Out-Null; Add-Type -TypeDefinition $__src -OutputAssembly $__dll -OutputType Library } catch {} }',
      'if (Test-Path $__dll) { Add-Type -Path $__dll } else { Add-Type -TypeDefinition $__src }',
    ].join('\n');
  });
}

module.exports = { cacheTypes };
