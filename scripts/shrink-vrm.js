// electron shrink.js in.vrm out.vrm [max=1024] — уменьшает текстуры в .vrm/.glb, пересобирает бинарный буфер.
const { app, nativeImage } = require('electron');
const fs = require('fs');
const [inp, out, maxS] = process.argv.slice(2).filter((a) => !a.endsWith('shrink.js') && a !== '.');
const MAX = Number(maxS) || 1024;
app.whenReady().then(() => {
  const b = fs.readFileSync(inp);
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.slice(20, 20 + jl).toString('utf8'));
  const bin = b.slice(20 + jl + 8, 20 + jl + 8 + b.readUInt32LE(20 + jl));
  const views = j.bufferViews.map((v) => bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength));
  for (const im of j.images) {
    const img = nativeImage.createFromBuffer(views[im.bufferView]);
    const { width, height } = img.getSize();
    if (Math.max(width, height) <= MAX) continue;
    const k = MAX / Math.max(width, height);
    const png = img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }).toPNG();
    views[im.bufferView] = png;
    im.mimeType = 'image/png';
    console.log(im.name, `${width}x${height} -> ${Math.round(width * k)}`);
  }
  let off = 0;
  const parts = [];
  j.bufferViews.forEach((v, i) => {
    const pad = (4 - (off % 4)) % 4;
    if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
    v.byteOffset = off;
    v.byteLength = views[i].length;
    parts.push(views[i]);
    off += views[i].length;
  });
  const pad = (4 - (off % 4)) % 4;
  if (pad) parts.push(Buffer.alloc(pad));
  const nb = Buffer.concat(parts);
  j.buffers = [{ byteLength: nb.length }];
  let js = Buffer.from(JSON.stringify(j), 'utf8');
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const h = Buffer.alloc(12); h.write('glTF', 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + js.length + 8 + nb.length, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(js.length, 0); c1.write('JSON', 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(nb.length, 0); c2.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(out, Buffer.concat([h, c1, js, c2, nb]));
  console.log('size', b.length, '->', fs.statSync(out).size);
  app.quit();
});
