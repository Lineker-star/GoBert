// Turns raw phone GPS readings into a stable, precise position.
//  * ignores stale or very imprecise readings when a better one is available
//  * rejects impossible jumps (unless several readings in a row agree on the new place)
//  * blends readings weighted by their accuracy, so the dot stops dancing when standing still
//    but follows immediately when moving
import { distanceM } from "./cities";

export type Fix = {
  lat: number;
  lng: number;
  /** metres, 68% confidence */
  accuracy: number;
  /** degrees clockwise from north, when moving */
  heading: number | null;
  /** metres per second */
  speed: number | null;
  /** ms since epoch */
  at: number;
};

const MAX_SPEED = 50; // m/s (180 km/h): faster means a bad reading
const STALE_MS = 20_000;

export class GeoFilter {
  private last: Fix | null = null;
  /** Internal uncertainty of `last`, in metres (only used to weigh the next reading). */
  private sigma = 0;
  private outliers = 0;

  reset() {
    this.last = null;
    this.outliers = 0;
  }

  /** Returns the improved position, or null when the reading should be ignored. */
  push(raw: Fix): Fix | null {
    if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lng) || (raw.lat === 0 && raw.lng === 0)) return null;
    const fix = { ...raw, accuracy: Math.max(1, Number.isFinite(raw.accuracy) ? raw.accuracy : 1000) };
    const prev = this.last;
    if (!prev) return this.keep(fix);

    const dt = (fix.at - prev.at) / 1000;
    if (dt < 0) return null; // older than what we have
    if (dt === 0 && fix.lat === prev.lat && fix.lng === prev.lng && fix.accuracy === prev.accuracy) return prev; // same reading twice
    if (dt * 1000 > STALE_MS) return this.keep(fix); // too long ago to blend with

    const d = distanceM(prev, fix);

    // Far less precise than what we have, and it does not contradict it: ignore.
    if (fix.accuracy > prev.accuracy * 2.5 && fix.accuracy > 60 && d < fix.accuracy) return null;

    // Impossible jump: wait until three readings in a row agree.
    const reachable = MAX_SPEED * Math.max(dt, 1) + prev.accuracy + fix.accuracy;
    if (d > reachable) {
      this.outliers += 1;
      return this.outliers >= 3 ? this.keep(fix) : null;
    }
    this.outliers = 0;

    // A much better reading replaces the old one at once.
    if (fix.accuracy < prev.accuracy / 2) return this.keep(fix);

    // Blend. The previous estimate gets less certain as time passes (faster when moving).
    const moving = (fix.speed ?? 0) > 1 || d > Math.max(fix.accuracy, 12);
    const drift = (moving ? Math.max(fix.speed ?? 0, d / Math.max(dt, 1), 3) : 0.5) * dt;
    const pv = this.sigma ** 2 + drift ** 2;
    const k = Math.max(moving ? 0.6 : 0.1, pv / (pv + fix.accuracy ** 2));
    const sigma = Math.max(3, Math.sqrt((1 - k) * pv));
    return this.keep({
      ...fix,
      lat: prev.lat + k * (fix.lat - prev.lat),
      lng: prev.lng + k * (fix.lng - prev.lng),
      // Shown to the user: what the phone reports. Successive readings share the same errors
      // (buildings, satellites), so averaging them must not claim more precision.
      accuracy: moving ? fix.accuracy : prev.accuracy + k * (fix.accuracy - prev.accuracy),
      heading: direction(prev, fix, d),
    }, sigma);
  }

  private keep(f: Fix, sigma = f.accuracy): Fix {
    this.outliers = 0;
    this.sigma = sigma;
    this.last = { ...f, heading: cleanHeading(f.heading, f.speed) ?? f.heading };
    return this.last;
  }
}

/** The phone's own heading is only meaningful when moving. */
function cleanHeading(heading: number | null, speed: number | null): number | null {
  return heading != null && Number.isFinite(heading) && (speed == null || speed > 0.7) ? heading : null;
}

function direction(prev: Fix, next: Fix, d: number): number | null {
  const own = cleanHeading(next.heading, next.speed);
  if (own != null) return own;
  return d > Math.max(8, next.accuracy) ? bearing(prev, next) : prev.heading;
}

export function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dl = (b.lng - a.lng) * rad;
  const y = Math.sin(dl) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos(dl);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/** When a rider should send their position: every 5 s or 15 m on a trip, 20 s or 60 m otherwise. */
export function shouldSend(prev: { lat: number; lng: number; at: number } | null, next: { lat: number; lng: number }, now: number, onTrip: boolean): boolean {
  if (!prev) return true;
  const age = now - prev.at;
  const moved = distanceM(prev, next);
  return onTrip ? age >= 3_000 && (moved >= 15 || age >= 20_000) : age >= 8_000 && (moved >= 60 || age >= 60_000);
}
