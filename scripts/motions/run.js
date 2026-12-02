const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const root = __dirname;
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const b = await chromium.launch();
  const p = await b.newPage();
  p.on('pageerror', (e) => console.log('pageerror:', e.message));
  p.on('console', (m) => console.log('console:', m.text()));
  await p.goto(`http://localhost:${srv.address().port}/index.html`);
  await p.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  const out = await p.evaluate((j) => window.__run(j), jobs);
  fs.writeFileSync(process.argv[3], JSON.stringify(out));
  for (const k in out) console.log(k, out[k].error || `${out[k].frames}f @${out[k].fps} speed=${out[k].speed} err=${out[k].err} src=${out[k].src}`);
  await b.close(); srv.close();
})();
