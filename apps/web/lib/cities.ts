// Towns, distances and "which town is this position in?" — the same rules as nearest_city()
// and in_service_area() in the database.
import { CITY_ROWS } from "./cities-data";

export type LatLng = { lat: number; lng: number };

export type City = LatLng & {
  name: string;
  region: string;
  radius_km: number;
  /** 1 = regional capital / large city, 3 = smaller town */
  tier: number;
  riders?: number;
  businesses?: number;
  online?: number;
};

export const DEFAULT_CITY = "Bertoua";

export const BUILT_IN_CITIES: City[] = CITY_ROWS.map(([name, region, lat, lng, radius_km, tier]) => ({ name, region, lat, lng, radius_km, tier }));

export function distanceM(a: LatLng, b: LatLng): number {
  const rad = (v: number) => (v * Math.PI) / 180;
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(s))));
}

/** GoBert serves Cameroon (with a small margin at the borders). */
export const inServiceArea = (p: LatLng) => p.lat >= 1.5 && p.lat <= 13.2 && p.lng >= 8.3 && p.lng <= 16.4;

/** Bounding box of Cameroon for address search: west, south, east, north. */
export const SERVICE_BOX = [8.3, 1.5, 16.4, 13.2] as const;

/** Nearest town relative to its size, or null when none is within 60 km. */
export function nearestCity(pos: LatLng, cities: City[] = BUILT_IN_CITIES): City | null {
  if (!inServiceArea(pos)) return null;
  let best: City | null = null;
  let score = Infinity;
  for (const c of cities) {
    const d = distanceM(c, pos);
    if (d > 60_000) continue;
    const s = d / c.radius_km;
    if (s < score) {
      score = s;
      best = c;
    }
  }
  return best;
}

export const findCity = (name: string | null | undefined, cities: City[] = BUILT_IN_CITIES) => cities.find((c) => c.name === name) ?? null;

/** Accent- and case-insensitive text for searching ("ngaoundere" finds "Ngaoundéré"). */
export const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[-']/g, " ")
    .trim();

/** Matches a name, or a close spelling such as "Sangelima" or "Nkonsamba". */
export function matchesCity(city: City, query: string): boolean {
  const q = plain(query);
  if (!q) return true;
  const name = plain(city.name);
  if (name.includes(q) || plain(city.region).includes(q)) return true;
  if (q.length < 5 || Math.abs(q.length - name.length) > 2) return false;
  return editDistance(q, name) <= 2;
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}
