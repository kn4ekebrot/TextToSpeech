// Service Worker: hält die App-Dateien offline verfügbar.
// Stimmen werden separat im Cache "tts-voices-v1" vom Worker abgelegt.
const APP_CACHE = 'tts-app-v1';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'tts-worker.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/ort.wasm.min.js', 'vendor/ort-wasm-simd.wasm', 'vendor/ort-wasm.wasm',
  'vendor/piper_phonemize.js', 'vendor/piper_phonemize.wasm', 'vendor/piper_phonemize.data',
  'vendor/lamejs.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tts-app-') && k !== APP_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Netzwerk zuerst (damit Updates ankommen), bei Offline aus dem Cache
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(APP_CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
