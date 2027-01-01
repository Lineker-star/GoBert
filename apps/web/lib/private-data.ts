/**
 * Erases everything personal this app keeps on the device, at sign-out (a phone is often shared):
 * saved places, the rider application draft, recent address searches, the offline booking queue,
 * and pages the service worker cached. Public data (cities, directory, install choice) stays.
 * Supabase's own session is removed by supabase.auth.signOut().
 */
const PRIVATE_KEYS = /^gobert:(saved_places|onboard|geocode|session)(:|$)/;
const STATIC_PATH = /^\/(_next\/static\/|icon|brand\/|fonts\/)|\.(png|jpe?g|webp|svg|woff2?|css|js|webmanifest)$|^\/offline\.html$/;

export async function clearPrivateData(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && PRIVATE_KEYS.test(k)) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch {
    // storage blocked: nothing stored either
  }
  try {
    if (typeof indexedDB !== "undefined") {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase("gobert");
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      });
    }
  } catch {
    // no IndexedDB
  }
  try {
    if (typeof caches !== "undefined") {
      for (const name of await caches.keys()) {
        if (!name.startsWith("gobert")) continue;
        if (name.startsWith("gobert-api")) {
          await caches.delete(name);
          continue;
        }
        // The app shell cache keeps only static files; visited pages go.
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          if (!STATIC_PATH.test(new URL(req.url).pathname)) await cache.delete(req);
        }
      }
    }
  } catch {
    // no Cache Storage
  }
}
