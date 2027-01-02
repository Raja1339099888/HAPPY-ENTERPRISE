/* Happy Enterprise Service Worker — Offline Shell & Background Location Sync */
const CACHE_NAME = 'happy-enterprise-pwa-v3';
const SHELL_ASSETS = ['/', '/index.html'];
const LOC_DB_NAME = 'he_loc_queue_db';
const LOC_STORE_NAME = 'pending';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = req.url || '';
  // Skip live cloud/maps/CDN API traffic so real-time data is never served stale
  if (
    url.includes('firestore.googleapis.com') ||
    url.includes('firebase') ||
    url.includes('maps.googleapis.com') ||
    url.includes('maps.gstatic.com') ||
    url.includes('googleapis.com') ||
    url.includes('gstatic.com') ||
    url.includes('cdnjs.cloudflare.com')
  ) {
    return;
  }

  // Network-first for navigation / same-origin app shell
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && req.url.startsWith(self.location.origin)) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone).catch(() => {}));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
  );
});

function openLocQueueDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LOC_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LOC_STORE_NAME)) {
        db.createObjectStore(LOC_STORE_NAME, { keyPath: 'staff_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readPendingLocations() {
  try {
    const db = await openLocQueueDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(LOC_STORE_NAME, 'readonly');
      const req = tx.objectStore(LOC_STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  } catch (e) {
    return [];
  }
}

async function clearPendingLocations() {
  try {
    const db = await openLocQueueDB();
    await new Promise((resolve) => {
      const tx = db.transaction(LOC_STORE_NAME, 'readwrite');
      tx.objectStore(LOC_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (e) {}
}

async function notifyClientsToFlush() {
  const items = await readPendingLocations();
  if (!items.length) return;
  const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  allClients.forEach((client) => {
    client.postMessage({ type: 'FLUSH_STAFF_LOCATIONS', items });
  });
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-staff-location') {
    event.waitUntil(notifyClientsToFlush());
  }
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CLEAR_LOC_QUEUE') {
    event.waitUntil(clearPendingLocations());
  } else if (data.type === 'PING' && event.source) {
    event.source.postMessage({ type: 'PONG', ts: Date.now() });
  }
});
