// Finds a fresh 30-second preview for a card. Deezer sends no CORS headers, so
// this uses JSONP. Preview links expire after about 15 minutes: never store them.

const API = 'https://api.deezer.com';
export const FRESH_MS = 10 * 60 * 1000;

export class Unreachable extends Error {}

let n = 0;
function jsonp(path, params) {
  return new Promise((resolve, reject) => {
    const cb = `__deezer${n++}`;
    const el = document.createElement('script');
    const finish = (fn, v) => {
      clearTimeout(timer);
      el.remove();
      window[cb] = () => delete window[cb]; // swallow a late answer
      fn(v);
    };
    const timer = setTimeout(() => finish(reject, new Unreachable('timeout')), 8000);
    window[cb] = (v) => { finish(resolve, v); delete window[cb]; };
    el.onerror = () => finish(reject, new Unreachable('network'));
    el.src = `${API}${path}?${new URLSearchParams({ ...params, output: 'jsonp', callback: cb })}`;
    document.head.append(el);
  });
}

// Matching rules. cmd/builddeck/songs.go has the same ones: keep them in step.
const PARENS = /\([^)]*\)|\[[^\]]*\]/g;
const DASH = /\s[-–—]\s.*$/;
const UNWANTED = /\b(live|karaoke|tribute|cover|instrumental|remix|mix|acoustic|demo|re-?recorded|re-?recording|new recording|taylor.?s version|made famous|originally performed|sped up|slowed)\b/i;
const BAD_ALBUM = /\b(karaoke|tribute|live (at|in|from)|re-?recorded)\b/i;

const baseTitle = (s) => s.replace(PARENS, ' ').replace(DASH, '').trim() || s;
const extras = (s) => `${(s.match(PARENS) || []).join(' ')} ${(s.replace(PARENS, ' ').match(DASH) || [''])[0]}`;
export const norm = (s) => baseTitle(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim().replace(/^the /, '');

export const matches = (card, t) =>
  norm(t.artist.name) === norm(card.artist) && norm(t.title) === norm(card.title) &&
  !UNWANTED.test(`${extras(t.title)} ${t.title_version || ''}`) && !BAD_ALBUM.test(t.album?.title || '');

function check(res) {
  // Code 4 is the rate limit, 700 "service busy". Anything else is about the track.
  if (res.error && [4, 700].includes(res.error.code)) throw new Unreachable(res.error.message);
  return res;
}

const result = (t) => ({ url: t.preview, link: t.link, at: Date.now() });

// Returns {url, link, at}, or null when Deezer has no playable version here.
export async function findPreview(card, clean = false) {
  const usable = (t) => t && t.preview && t.readable !== false && !(clean && t.explicit_lyrics);
  if (card.deezer) {
    const t = check(await jsonp(`/track/${card.deezer}`, {}));
    if (usable(t)) return result(t);
  }
  const title = baseTitle(card.title).replaceAll('"', '');
  for (const q of [`artist:"${card.artist}" track:"${title}"`, `${card.artist} ${title}`]) {
    const { data = [] } = check(await jsonp('/search', { q, limit: 25 }));
    const t = data.find((t) => usable(t) && matches(card, t));
    if (t) return result(t);
  }
  return null;
}
