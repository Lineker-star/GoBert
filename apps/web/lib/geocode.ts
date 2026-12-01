import { SERVICE_BOX, distanceM, inServiceArea } from "./cities";
import { NOMINATIM_URL, PHOTON_URL } from "./map-services";

const CACHE_KEY = "gobert:geocode";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface GeoCacheEntry {
  label: string;
  lat: number;
  lng: number;
  ts: number;
}

const memCache = new Map<string, GeoCacheEntry>();

function loadDiskCache(): Map<string, GeoCacheEntry> {
  const disk = new Map<string, GeoCacheEntry>();
  if (typeof localStorage === "undefined") return disk;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, GeoCacheEntry>;
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed)) {
        if (now - v.ts < TTL_MS) disk.set(k, v);
      }
    }
  } catch {
    // ignore corrupt cache
  }
  return disk;
}

const diskCache = loadDiskCache();

function persist() {
  if (typeof localStorage === "undefined") return;
  try {
    const obj: Record<string, GeoCacheEntry> = {};
    for (const [k, v] of diskCache) obj[k] = v;
    localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota errors
  }
}

function keyOf(lat: number, lng: number) {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

export function getCachedLabel(lat: number, lng: number): string | null {
  const k = keyOf(lat, lng);
  if (memCache.has(k)) return memCache.get(k)!.label;
  if (diskCache.has(k)) {
    const v = diskCache.get(k)!;
    memCache.set(k, v);
    return v.label;
  }
  return null;
}

function setCachedLabel(lat: number, lng: number, label: string) {
  const k = keyOf(lat, lng);
  const entry: GeoCacheEntry = { label, lat, lng, ts: Date.now() };
  memCache.set(k, entry);
  diskCache.set(k, entry);
  persist();
}

export type Place = {
  lat: number;
  lng: number;
  label: string;
  address?: string;
  source?: "photon" | "nominatim";
};

async function fetchJson(url: string, signal?: AbortSignal): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  const abort = () => ctrl.abort();
  signal?.addEventListener("abort", abort);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "Accept-Language": "fr,en" } });
    if (!res.ok) throw new Error(`geocode ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function reverseGeocode(lat: number, lng: number, lang = "fr"): Promise<string | null> {
  const cached = getCachedLabel(lat, lng);
  if (cached) return cached;
  try {
    const data = await fetchJson(`${NOMINATIM_URL}/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&accept-language=${lang}`);
    const label = data?.display_name || data?.address?.city || data?.address?.town || null;
    if (label) setCachedLabel(lat, lng, label);
    return label;
  } catch {
    return null;
  }
}

const [WEST, SOUTH, EAST, NORTH] = SERVICE_BOX;

/** Places in Cameroon matching the text, the ones closest to `near` first. */
export async function searchPlaces(q: string, near: { lat: number; lng: number }, lang = "fr", signal?: AbortSignal): Promise<Place[]> {
  if (!q.trim()) return [];
  // Same name in several towns (there is a "Mokolo" in most of them): nearest first.
  const ranked = (list: Place[]) =>
    list
      .filter(inServiceArea)
      .map((p, i) => ({ p, score: i * 4000 + Math.min(distanceM(p, near), 60_000) }))
      .sort((a, b) => a.score - b.score)
      .map((x) => x.p);

  // Primary: Photon (location-biased, built for search)
  try {
    const params = new URLSearchParams({ q, lat: String(near.lat), lon: String(near.lng), limit: "10", bbox: SERVICE_BOX.join(",") });
    if (lang === "fr" || lang === "en") params.set("lang", lang);
    const data = await fetchJson(`${PHOTON_URL}/api/?${params}`, signal);
    const places: Place[] = (data?.features ?? [])
      .filter((f: any) => !f.properties?.countrycode || f.properties.countrycode === "CM")
      .map((f: any) => {
        const p = f.properties ?? {};
        const coords = f.geometry?.coordinates ?? [0, 0];
        const address = [p.street, p.district, p.city ?? p.county, p.state].filter((x, i, all) => x && x !== p.name && all.indexOf(x) === i).join(", ");
        return { lat: coords[1], lng: coords[0], label: p.name || p.street || p.city || q, address: address || undefined, source: "photon" as const };
      });
    const list = ranked(places);
    if (list.length) return list.slice(0, 8);
  } catch {
    if (signal?.aborted) return [];
    // fall through to Nominatim
  }

  // Fallback: Nominatim, anywhere in Cameroon
  try {
    const params = new URLSearchParams({ format: "jsonv2", q, countrycodes: "cm", viewbox: [WEST, NORTH, EAST, SOUTH].join(","), bounded: "1", "accept-language": lang, limit: "8" });
    const data = await fetchJson(`${NOMINATIM_URL}/search?${params}`, signal);
    return ranked(
      (data ?? []).map((d: any) => ({
        lat: parseFloat(d.lat),
        lng: parseFloat(d.lon),
        label: String(d.display_name || q).split(",").slice(0, 2).join(",").trim(),
        address: d.display_name,
        source: "nominatim" as const,
      })),
    );
  } catch {
    return [];
  }
}
