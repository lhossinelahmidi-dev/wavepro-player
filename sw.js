const CACHE_NAME = 'wavepro-v2.10';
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
    // Only cache static files, never IPTV streams, API calls, or proxies
    const url = e.request.url;
    if (e.request.method !== 'GET' || url.includes('/proxy') || url.includes('/api/') || url.includes('player_api.php') || url.includes('get.php') || url.includes('.m3u') || url.includes('.ts') || url.includes('.m3u8') || url.includes('.mp4') || url.includes('.mkv')) {
        return;
    }
    // Network-First for HTML/navigation so updates apply immediately; Stale-While-Revalidate for static JS/assets
    const isHtml = e.request.mode === 'navigate' || url.endsWith('/') || url.endsWith('.html');
    if (isHtml) {
        e.respondWith(
            fetch(e.request).then((networkRes) => {
                if (networkRes && networkRes.status === 200) {
                    const clone = networkRes.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
                }
                return networkRes;
            }).catch(() => caches.match(e.request))
        );
        return;
    }

    e.respondWith(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.match(e.request).then((cachedRes) => {
                const fetchPromise = fetch(e.request).then((networkRes) => {
                    if (networkRes && networkRes.status === 200) {
                        cache.put(e.request, networkRes.clone());
                    }
                    return networkRes;
                }).catch(() => cachedRes);
                return cachedRes || fetchPromise;
            });
        })
    );
});
