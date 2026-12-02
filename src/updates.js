// Оповещение «Клод закончил»: раз в минуту смотрим pull request'ы репозитория Tasi на GitHub.
// Появился новый PR или PR влили — сообщаем через onUpdate. Репозиторий приватный, поэтому
// берём токен у GitHub CLI (`gh auth token`) или из переменной GITHUB_TOKEN. Токен нигде не сохраняется.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = 'ap9249570-web/tasi';
const INTERVAL_MS = 60 * 1000;

let timer = null;
let onUpdate = () => {};
let token = null;
let etag = null;
let known = null; // номер PR → влит ли он; null — ещё не было первого опроса
let warned = false;

function ghPath() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'GitHub CLI', 'gh.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || 'gh';
}

function getToken() {
  if (process.env.GITHUB_TOKEN) return Promise.resolve(process.env.GITHUB_TOKEN);
  return new Promise((resolve) => {
    execFile(ghPath(), ['auth', 'token'], { windowsHide: true, timeout: 10000 }, (err, out) =>
      resolve(err ? '' : String(out).trim()),
    );
  });
}

async function poll() {
  try {
    if (token === null) token = await getToken();
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'tasi-companion' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/pulls?state=all&sort=updated&direction=desc&per_page=30`,
      { headers, signal: AbortSignal.timeout(20000) },
    );
    if (res.status === 304) return;
    if (res.status === 401 || res.status === 404) {
      token = null; // токен устарел или его нет — попробуем взять заново в следующий раз
      if (!warned) console.warn(`updates: GitHub ответил ${res.status} (нет доступа к ${REPO})`);
      warned = true;
      return;
    }
    if (!res.ok) return;
    etag = res.headers.get('etag');
    const pulls = await res.json();
    const first = known === null;
    if (first) known = new Map();
    for (const pr of pulls) {
      const merged = Boolean(pr.merged_at);
      const was = known.get(pr.number);
      known.set(pr.number, merged);
      if (first) continue;
      if (was === undefined && pr.state === 'open') onUpdate({ kind: 'opened', number: pr.number, title: pr.title });
      else if (was === false && merged) onUpdate({ kind: 'merged', number: pr.number, title: pr.title });
    }
  } catch (err) {
    // нет сети — тихо ждём следующей минуты
  }
}

function start(cb) {
  onUpdate = cb;
  if (timer) return;
  poll();
  timer = setInterval(poll, INTERVAL_MS);
}

function stop() {
  clearInterval(timer);
  timer = null;
  known = null; // после повторного включения не объявлять всё, что накопилось
  etag = null;
}

module.exports = { start, stop, _poll: poll };
