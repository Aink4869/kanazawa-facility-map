/* 災害レジリエンス試料：アプリ本体・施設データ・訪問済み地図タイルをキャッシュする */
const CACHE_VERSION = "kanazawa-resilience-v1";
const APP_CACHE = `${CACHE_VERSION}-app`;
const TILE_CACHE = `${CACHE_VERSION}-tiles`;
const TILE_HOST = "cyberjapandata.gsi.go.jp";

const APP_ASSETS = [
  "./",
  "./index.html",
  "./css/style.css",
  "./js/app.js",
  "./data/facilities.geojson",
  "./assets/placeholder.svg",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
  "./manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_CACHE)
      .then((cache) => cache.addAll(APP_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => key.startsWith("kanazawa-resilience-") && key !== APP_CACHE && key !== TILE_CACHE)
        .map((key) => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

function isTileRequest(url) {
  return url.hostname === TILE_HOST && url.pathname.includes("/xyz/pale/");
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (isTileRequest(url)) {
    event.respondWith(tileStrategy(request));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(appStrategy(request));
  }
});

async function appStrategy(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const network = await fetch(request);
    if (network.ok) {
      cache.put(request, network.clone());
    }
    return network;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html");
      if (fallback) return fallback;
    }
    throw error;
  }
}

async function tileStrategy(request) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const network = await fetch(request);
    if (network.ok) {
      cache.put(request, network.clone());
    }
    return network;
  } catch (error) {
    return new Response("", { status: 503, statusText: "Tile unavailable offline" });
  }
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "CACHE_TILE_URLS" && Array.isArray(data.urls)) {
    event.waitUntil(prefetchTiles(data.urls));
  }
});

async function prefetchTiles(urls) {
  const cache = await caches.open(TILE_CACHE);
  const unique = [...new Set(urls)].slice(0, 400);
  for (const url of unique) {
    try {
      const request = new Request(url, { mode: "cors" });
      const existing = await cache.match(request);
      if (existing) continue;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
    } catch (error) {
      /* 個別タイル失敗は無視して続行 */
    }
  }
  const clients = await self.clients.matchAll({ type: "window" });
  for (const client of clients) {
    client.postMessage({ type: "TILE_PREFETCH_DONE", count: unique.length });
  }
}
