// Lets the game open and reload without a signal. Network first, so a deploy
// shows up right away. Music is on other domains and is never cached here.
const CACHE = 'yearworm';
const FILES = ['./', 'style.css', 'decks.json', 'manifest.webmanifest', 'icon.png', 'js/main.js', 'js/game.js', 'js/deezer.js', 'js/voice.js', 'js/songs.js', 'js/teams.js', 'js/lines.js', 'js/speech.js', 'voice/lines.json',
  'fonts/alfa-slab-one-latin-400-normal.woff2', 'fonts/zilla-slab-latin-500-normal.woff2', 'fonts/zilla-slab-latin-700-normal.woff2'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // A recording never changes: a new one gets a new name.
    if (e.request.url.endsWith('.mp3')) {
      const have = await cache.match(e.request);
      if (have) return have;
    }
    try {
      // A weak signal can hang for ages: give up after 4 seconds.
      // no-cache: GitHub lets browsers keep files for 10 minutes, which mixes old and new versions.
      const res = await fetch(e.request, { cache: 'no-cache', signal: AbortSignal.timeout(4000) });
      if (res.ok) e.waitUntil(cache.put(e.request, res.clone()));
      return res;
    } catch {
      return (await cache.match(e.request)) || Response.error();
    }
  })());
});
