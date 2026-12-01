/* GoBert service worker: offline shell, runtime caching, background sync for queued bookings. */
const CACHE = "gobert-v4";
// Every entry must exist: cache.addAll() is atomic and one 404 aborts the whole precache.
const SHELL = ["/offline.html", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/brand/logo-full.png", "/brand/logo-mark.png"];

const API_CACHE = "gobert-api-v2";
const MAX_API_CACHE_ENTRIES = 50;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.all(SHELL.map((u) => cache.add(u).catch(() => undefined)))).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== API_CACHE).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

// Helper: check if request is for same-origin
function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

// Helper: check if request is an API call
function isAPI(url) {
  return url.pathname.startsWith("/api/");
}

// Helper: check if request is for static assets
function isStatic(url) {
  return (
    url.pathname.startsWith("/_next/static") ||
    url.pathname.startsWith("/icon") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".jpg") ||
    url.pathname.endsWith(".webp") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js")
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!isSameOrigin(url)) return;
  // App downloads and Android's site verification always come straight from the network.
  if (url.pathname.startsWith("/downloads/") || url.pathname.startsWith("/.well-known/")) return;

  // Navigation: network-first, fall back to the cached page or the offline page
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() =>
          caches.match(req).then((r) => r || caches.match("/offline.html")),
        ),
    );
    return;
  }

  // Static assets: cache-first
  if (isStatic(url)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        });
      }),
    );
    return;
  }

  // API calls: network-first with cache fallback
  if (isAPI(url)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(API_CACHE).then((c) => {
              c.put(req, copy).then(() => {
                // Prune old entries
                c.keys().then((keys) => {
                  if (keys.length > MAX_API_CACHE_ENTRIES) {
                    c.delete(keys[0]); // keys() is in insertion order: drop the oldest
                  }
                });
              });
            });
          }
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }

  // Other GET requests: network-first, fall back to cache
  event.respondWith(
    fetch(req).catch(() => caches.match(req)),
  );
});

// background sync: replay queued bookings from IndexedDB outbox
self.addEventListener("sync", (event) => {
  if (event.tag === "sync-bookings") {
    event.waitUntil(syncOutbox());
  }
});

async function syncOutbox() {
  const db = await openDB();
  const entries = await new Promise((resolve) => {
    const tx = db.transaction("outbox", "readonly");
    const req = tx.objectStore("outbox").getAll();
    req.onsuccess = () => resolve(req.result || []);
  });
  for (const entry of entries) {
    try {
      await fetch(entry.url, {
        method: entry.method || "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry.body),
      });
      await new Promise((resolve) => {
        const tx = db.transaction("outbox", "readwrite");
        tx.objectStore("outbox").delete(entry.id);
        tx.oncomplete = () => resolve();
      });
    } catch {
      // keep in outbox for next sync
    }
  }
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("gobert", 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("outbox")) {
        db.createObjectStore("outbox", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Push notifications (sent by the push-dispatch Edge Function)
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    // unreadable message: show a generic notification (browsers require one)
  }
  const trip = d.kind === "trip";
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(d.title || "GoBert", {
        body: d.body || "",
        tag: d.tag || "gobert",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        renotify: true,
        requireInteraction: trip,
        vibrate: trip ? [300, 100, 300, 100, 300] : [200],
        data: { url: d.url || "/fr/dashboard" },
      }),
      // Open screens refresh at once instead of waiting for their next check.
      self.clients.matchAll({ type: "window" }).then((list) => list.forEach((c) => c.postMessage({ type: "gobert-push", kind: d.kind }))),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Only ever opens a page of this site.
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).pathname === target.pathname) || list[0];
      if (!open) return self.clients.openWindow(url);
      return open.focus().then((c) => (c && c.url !== url && "navigate" in c ? c.navigate(url).catch(() => undefined) : undefined));
    }),
  );
});
