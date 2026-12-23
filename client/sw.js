// Keeps the app itself on the device, so that it opens without internet. The visits are not in here: they are encrypted,
// and the app looks after them.

const CACHE = 'app-' + 'VERSION'
const FILES = ['FILES']

self.addEventListener('install', (event) => {
  // All of the new version or none of it, so that old and new files are never mixed.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'take over') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return
  const wanted = event.request.mode === 'navigate' ? '/index.html' : url.pathname
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(wanted)).then((kept) => kept ?? fetch(event.request)))
})
