const CACHE_NAME = 'wavepro-v2.4';
const STATIC_ASSETS = [
    './index.html',
    './manifest.json',
    './mpegts.js',
    './hls.min.js',
    './assets/icon-192.png',
    './assets/icon-512.png',
    './assets/apple-touch-icon.png',
    './assets/wavepro-icon-transparent.png',
    './assets/switch_user_icon.png'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((k) => {
                    if (k !== CACHE_NAME) return caches.delete(k);
                })
            );
        }).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    // Only cache static files, never IPTV streams or proxies
    const url = e.request.url;
    if (url.includes('/proxy') || url.includes('.m3u') || url.includes('.ts') || url.includes('.m3u8')) {
        return;
    }
    e.respondWith(
        fetch(e.request).catch(() => caches.match(e.request))
    );
});
