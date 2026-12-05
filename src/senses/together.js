// «Смотреть вместе»: вы смотрите видео, фильм или аниме, а она смотрит рядом и иногда отзывается.
// Здесь только решение «пора ли сказать»: смотрит ли человек видео, есть ли что-то новое (новая сцена
// от постоянного зрения или новые слова из колонок от постоянного слуха), прошло ли достаточно времени
// и молчит ли сейчас само видео (чтобы не говорить поверх реплик героев). Говорит окно чата обычным
// путём «заговорить первой». Без Electron, чтобы проверялось тестами.

// Программы-плееры: в них всегда видео.
const PLAYERS = /^(vlc|mpc-hc64|mpc-hc|mpc-be64|mpc-be|potplayermini64|potplayermini|potplayer|wmplayer|video\.ui|microsoft\.media\.player|mpv|kmplayer|smplayer|stremio|plex|netflix|kodi)$/i;
const BROWSERS = /^(chrome|msedge|firefox|brave|opera|browser|yandex|vivaldi|arc|librewolf|waterfox)$/i;
// Вкладка браузера с видео — по заголовку.
const VIDEO_TITLE = /(youtube|twitch|кинопоиск|kinopoisk|netflix|rutube|vk видео|vk video|okko|ivi|wink|kion|premier|start\.ru|hd ?rezka|rezka|anilib|animego|jut\.?su|crunchyroll|аниме|anime|серия|сезон|episode|season|смотреть онлайн|watch online|фильм|сериал|мультфильм|трейлер|trailer|\.(mp4|mkv|avi|webm|mov)\b)/i;

function isVideoWindow(w) {
  if (!w) return false;
  const proc = String(w.proc || '');
  if (PLAYERS.test(proc)) return true;
  return BROWSERS.test(proc) && VIDEO_TITLE.test(String(w.title || ''));
}

// Сколько секунд между репликами при разной инициативности (разговорный режим).
const EVERY_SEC = { rare: 360, normal: 180, often: 90 };
const SETTLE_MS = 40000; // сначала даём фильму начаться
const GAP_MS = 1500; // столько видео должно молчать, чтобы вставить слово
const MISSING_MS = 8000; // видео пропало на столько — считаем, что смотреть перестали

function createTogether({ now = () => Date.now() } = {}) {
  let since = 0; // с какого момента смотрим
  let lostAt = 0;
  let lastSaidAt = 0;
  let ignored = 0; // реплики подряд без ответа человека
  let seenAt = 0; // время описания/речи, о которых она уже говорила
  let heardAt = 0;

  // in: { settings, fg, idleSec, moving, eyesAt, heardAt, quietMs }
  // Возвращает 'start' (начали смотреть), 'moment' (пора сказать) или ''.
  function tick(i) {
    const t = now();
    const s = i.settings || {};
    const able =
      s.watchTogether !== false &&
      s.mode !== 'quiet' &&
      s.initiative !== 'off' &&
      ((s.seeEnabled && s.seeAlways) || (s.hearEnabled && s.hearAlways));
    const video = able && isVideoWindow(i.fg) && i.idleSec < 2 * 60 * 60;
    if (!video) {
      if (since && !lostAt) lostAt = t;
      if (lostAt && t - lostAt > MISSING_MS) since = lostAt = 0;
      return '';
    }
    lostAt = 0;
    if (!since) {
      since = t;
      lastSaidAt = t;
      seenAt = i.eyesAt || 0;
      heardAt = i.heardAt || 0;
      ignored = 0;
      return 'start';
    }
    if (t - since < SETTLE_MS) return '';
    const base = (EVERY_SEC[s.initiative] || EVERY_SEC.rare) * 1000 * (s.mode === 'work' ? 2 : 1);
    const wait = Math.min(base * (1 + ignored * 0.5), base * 3);
    const first = lastSaidAt === since; // первая реплика — не позже чем через полторы минуты
    if (t - lastSaidAt < (first ? Math.min(wait, 90000) : wait)) return '';
    // Есть ли о чём: новое описание кадра или новые слова из колонок с прошлой реплики.
    const fresh = (i.eyesAt || 0) > seenAt || (i.heardAt || 0) > heardAt;
    if (!fresh) return '';
    // Не перебиваем героев: ждём паузу в речи видео (если слух включён).
    if (i.quietMs != null && i.quietMs < GAP_MS) return '';
    return 'moment';
  }

  // Сказала (или промолчала словом ПРОПУСК) — следующая попытка через полный промежуток.
  function said(spoke, i = {}) {
    lastSaidAt = now();
    seenAt = Math.max(seenAt, i.eyesAt || 0);
    heardAt = Math.max(heardAt, i.heardAt || 0);
    if (spoke) ignored++;
  }

  return {
    tick,
    said,
    replied: () => (ignored = 0), // человек ей ответил
    ignored: () => ignored,
    watching: () => Boolean(since && !lostAt),
  };
}

module.exports = { createTogether, isVideoWindow, GAP_MS };
