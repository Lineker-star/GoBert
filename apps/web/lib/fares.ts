// Fare engine, TypeScript copy of fare_compute() in supabase/migrations/202612290014_fare_engine.sql.
// Production prices come ONLY from the database (quote_trip / create_trip_quoted). This copy
// serves mock mode (CI, Test Lab quality jobs) and the unit tests, and must give the same numbers:
// integer arithmetic only, so there is no floating-point rounding surprise.

export type FareItemCode = "base" | "distance" | "time" | "night" | "rounding" | "minimum";
export type FareItem = { code: FareItemCode; label_key: string; amount_xaf: number };
export type FareRule = { base_fare: number; per_km: number; per_min: number; min_fare: number; night_multiplier: number };
export type Fare = { total_xaf: number; night: boolean; items: FareItem[] };

/** What the server answers for one vehicle. `quote_id` is what booking sends, never a price. */
export type TripQuote = Fare & {
  quote_id: string;
  vehicle_type: string;
  distance_m: number;
  eta_min: number;
  expires_at: string;
};

const STEP = 25;

/** a / b rounded half-up, for a >= 0 and b > 0 (integers). */
function divRoundHalfUp(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/** Rounds an amount in FCFA half-up to the nearest 25 (12.5 → 25, 12.4 → 0). */
export function roundFare(amount: number): number {
  // Work in hundredths of a franc so that x.5 values are exact.
  const cents = Math.round(Math.max(0, amount) * 100);
  return divRoundHalfUp(cents, STEP * 100) * STEP;
}

/** Minutes of a trip: ~25 km/h in town, at least 2. */
export function tripMinutes(distanceM: number): number {
  return Math.max(2, divRoundHalfUp(Math.max(0, Math.round(distanceM)) * 60, 25_000));
}

/** The phone's road distance, trusted only between the straight line and 4 × it + 3 km. */
export function clampDistance(straightM: number, roadM?: number | null): number {
  const straight = Math.round(straightM);
  if (!roadM || !Number.isFinite(roadM)) return straight;
  return Math.round(Math.min(Math.max(roadM, straight), straight * 4 + 3000));
}

/** 22:00 to 06:00, Douala time. */
export function isNightInDouala(at: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Douala", hour: "2-digit", hourCycle: "h23" }).format(at));
  return hour >= 22 || hour < 6;
}

/**
 * Prices a trip. distanceM in whole metres; every amount is a whole number of FCFA and the items
 * add up exactly to total_xaf. Total = max(minimum, (base + per_km × km + per_min × min) × night
 * multiplier, rounded half-up to 25 FCFA).
 */
export function computeFare(rule: FareRule, distanceM: number, minutes: number, night = false): Fare {
  const d = Math.max(0, Math.round(distanceM));
  const mins = Math.max(0, Math.round(minutes));
  const mult = night && rule.night_multiplier > 1 ? rule.night_multiplier : 1;
  const mult100 = Math.round(mult * 100);
  // Amounts in 1/1000 FCFA (per_km × metres is exact there), then × 100 for the multiplier.
  const rawMilli = Math.round(rule.base_fare * 1000) + Math.round(rule.per_km * d) + Math.round(rule.per_min * mins * 1000);
  const pricedMilli100 = rawMilli * mult100;
  const rounded = divRoundHalfUp(pricedMilli100, STEP * 1000 * 100) * STEP;
  const total = Math.max(Math.round(rule.min_fare), rounded);

  const base = Math.round(rule.base_fare);
  const distance = divRoundHalfUp(Math.round(rule.per_km * d), 1000);
  const time = Math.round(rule.per_min * mins);
  const nightAmount = mult > 1 ? divRoundHalfUp(pricedMilli100 - rawMilli * 100, 1000 * 100) : 0;
  const rounding = rounded - (base + distance + time + nightAmount);
  const minimum = total - rounded;

  const items: FareItem[] = [
    { code: "base", label_key: "fare.base", amount_xaf: base },
    { code: "distance", label_key: "fare.distance", amount_xaf: distance },
    { code: "time", label_key: "fare.time", amount_xaf: time },
  ];
  if (mult > 1) items.push({ code: "night", label_key: "fare.night", amount_xaf: nightAmount });
  if (rounding !== 0) items.push({ code: "rounding", label_key: "fare.rounding", amount_xaf: rounding });
  if (minimum > 0) items.push({ code: "minimum", label_key: "fare.minimum", amount_xaf: minimum });
  return { total_xaf: total, night: mult > 1, items };
}

export const itemsTotal = (items: FareItem[]) => items.reduce((s, i) => s + i.amount_xaf, 0);

/** A quote can still be booked (with a margin for the trip to the server). */
export function quoteIsFresh(q: Pick<TripQuote, "expires_at">, now = Date.now(), marginMs = 20_000): boolean {
  const t = Date.parse(q.expires_at);
  return Number.isFinite(t) && t - marginMs > now;
}

/** Errors the server gives for a quote that cannot be booked. */
export const QUOTE_ERRORS = ["quote_expired", "quote_invalid", "quote_mismatch"] as const;
export type QuoteError = (typeof QUOTE_ERRORS)[number];
export const isQuoteError = (code: unknown): code is QuoteError => QUOTE_ERRORS.includes(code as QuoteError);
