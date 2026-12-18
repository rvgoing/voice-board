const cacheName = 'voice-board-v122-alpine-fullscreen';
const shell = ['./', './index.html', './app.js', './translations.js', './style.css', './speech-worker.js', './vendor/opencc-cn2t.mjs', './manifest.webmanifest', './icon.png', './icon-large.png'];
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('voice-board-') && key !== cacheName).map(key => caches.delete(key))))));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !shell.some(path => new URL(path, self.registration.scope).href === event.request.url)) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
