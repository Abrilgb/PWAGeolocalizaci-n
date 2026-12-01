/* =========================================================
   sw.js · Service Worker de GeoPWA UTXJ
   Cachea el "app shell" para que la app abra sin conexión.
   (Cámara, micrófono y vibración no necesitan red: son hardware local.)
   Nota: las baldosas (tiles) del mapa requieren internet.
   ========================================================= */
const CACHE_NAME = 'geopwa-v3';

// Archivos locales (deben existir, o la instalación falla)
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.png'
];

// Leaflet desde CDN (se intenta cachear sin romper la instalación)
const LEAFLET = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
];

// ---------- Instalación: guardar recursos en caché ----------
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(ASSETS);
      await Promise.allSettled(LEAFLET.map((url) => cache.add(url)));
    })
  );
  self.skipWaiting();
});

// ---------- Activación: borrar cachés antiguas ----------
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((claves) =>
      Promise.all(claves.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ---------- Fetch: primero caché, si no hay, red ----------
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  e.respondWith(
    caches.match(e.request).then((guardado) => guardado || fetch(e.request))
  );
});