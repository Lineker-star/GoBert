import { describe, it, expect } from "vitest";
import { clampDistance, computeFare, isNightInDouala, itemsTotal, quoteIsFresh, roundFare, tripMinutes, type FareRule } from "@/lib/fares";
import { createBooking, estimateFare, parcelFare, quoteTrip, verifyQuote, MockQuoteError, __resetStore } from "@/lib/mock-store";

const MOTO: FareRule = { base_fare: 300, per_km: 100, per_min: 25, min_fare: 500, night_multiplier: 1 };
const RULES: FareRule[] = [
  MOTO,
  { base_fare: 500, per_km: 150, per_min: 30, min_fare: 800, night_multiplier: 1 },
  { base_fare: 400, per_km: 120, per_min: 25, min_fare: 600, night_multiplier: 1 },
  { base_fare: 1000, per_km: 300, per_min: 50, min_fare: 2000, night_multiplier: 1 },
];

/** The formula used before the engine (estimate_trip), in exact decimal arithmetic. */
function legacy(rule: FareRule, d: number): number {
  const minutes = Math.max(2, Math.floor((d * 60 * 2 + 25_000) / 50_000));
  // (base + per_km × d/1000 + per_min × minutes) / 25, half-up, computed in 1/1000 FCFA.
  const milli = rule.base_fare * 1000 + rule.per_km * d + rule.per_min * minutes * 1000;
  return Math.max(rule.min_fare, Math.floor((2 * milli + 25_000) / 50_000) * 25);
}

describe("fare engine", () => {
  it("rounds half-up to the nearest 25 FCFA", () => {
    expect(roundFare(1100)).toBe(1100);
    expect(roundFare(12.5)).toBe(25);
    expect(roundFare(12.49)).toBe(0);
    expect(roundFare(37.5)).toBe(50);
    expect(roundFare(112)).toBe(100);
    expect(roundFare(113)).toBe(125);
    expect(roundFare(1112.5)).toBe(1125);
  });

  it("applies the same rounding inside a fare (12.5 → 25, 12.4 → 0)", () => {
    const flat = { base_fare: 0, per_km: 25, per_min: 0, min_fare: 0, night_multiplier: 1 };
    expect(computeFare(flat, 500, 0).total_xaf).toBe(25);
    expect(computeFare(flat, 496, 0).total_xaf).toBe(0);
  });

  it("never goes below the minimum fare, and says so in a line item", () => {
    const f = computeFare(MOTO, 0, 2);
    expect(f.total_xaf).toBe(500);
    expect(f.items.find((i) => i.code === "minimum")?.amount_xaf).toBe(150);
  });

  it("prices large distances", () => {
    expect(computeFare(MOTO, 500_000, 1200).total_xaf).toBe(80_300);
  });

  it("gives exactly the old prices with night multiplier 1, every 37 m up to 80 km", () => {
    for (const rule of RULES) {
      for (let d = 0; d <= 80_000; d += 37) {
        expect(computeFare(rule, d, tripMinutes(d), true).total_xaf).toBe(legacy(rule, d));
      }
    }
  });

  it("returns integer line items that add up exactly to the total", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let n = 0; n < 2000; n++) {
      const rule = {
        base_fare: Math.round(rnd() * 2000),
        per_km: Math.round(rnd() * 400),
        per_min: Math.round(rnd() * 80),
        min_fare: Math.round(rnd() * 3000),
        night_multiplier: 1 + Math.round(rnd() * 200) / 100,
      };
      const f = computeFare(rule, Math.round(rnd() * 120_000), Math.round(rnd() * 300), rnd() < 0.5);
      expect(itemsTotal(f.items)).toBe(f.total_xaf);
      for (const i of f.items) expect(Number.isInteger(i.amount_xaf)).toBe(true);
    }
  });

  it("adds a night surcharge only with a multiplier above 1", () => {
    const night = computeFare({ ...MOTO, night_multiplier: 1.5 }, 5000, 12, true);
    expect(night).toMatchObject({ total_xaf: 1650, night: true });
    expect(night.items.find((i) => i.code === "night")?.amount_xaf).toBe(550);
    expect(computeFare({ ...MOTO, night_multiplier: 1.5 }, 5000, 12, false)).toMatchObject({ total_xaf: 1100, night: false });
    expect(computeFare(MOTO, 5000, 12, true)).toMatchObject({ total_xaf: 1100, night: false });
  });

  it("knows night time in Douala (UTC+1): 22:00 to 06:00", () => {
    expect(isNightInDouala(new Date("2026-12-29T21:00:00Z"))).toBe(true); // 22:00
    expect(isNightInDouala(new Date("2026-12-29T20:59:00Z"))).toBe(false); // 21:59
    expect(isNightInDouala(new Date("2026-12-30T04:59:00Z"))).toBe(true); // 05:59
    expect(isNightInDouala(new Date("2026-12-30T05:00:00Z"))).toBe(false); // 06:00
  });

  it("trusts the phone's road distance only within plausible bounds", () => {
    expect(clampDistance(1000)).toBe(1000);
    expect(clampDistance(1000, 1)).toBe(1000);
    expect(clampDistance(1000, 1800)).toBe(1800);
    expect(clampDistance(1000, 99_999)).toBe(7000);
    expect(tripMinutes(0)).toBe(2);
    expect(tripMinutes(5000)).toBe(12);
  });

  it("tells whether a quote can still be booked", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    expect(quoteIsFresh({ expires_at: "2026-12-29T12:05:00Z" }, now)).toBe(true);
    expect(quoteIsFresh({ expires_at: "2026-12-29T12:00:10Z" }, now)).toBe(false);
    expect(quoteIsFresh({ expires_at: "nonsense" }, now)).toBe(false);
  });
});

describe("mock quotes (same contract as quote_trip / create_trip_quoted)", () => {
  const A = { lat: 4.5776, lng: 13.6848, label: "A" };
  const B = { lat: 4.5895, lng: 13.6963, label: "B" };

  it("books at exactly the quoted price on 100 random trips", () => {
    __resetStore();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const vehicles = ["moto", "taxi", "tricycle", "truck"] as const;
    for (let n = 0; n < 100; n++) {
      const p = { lat: 3 + rnd() * 8, lng: 10 + rnd() * 4, label: "P" };
      const d = { lat: p.lat + (rnd() - 0.5) * 0.2, lng: p.lng + (rnd() - 0.5) * 0.2, label: "D" };
      const v = vehicles[n % 4];
      const q = quoteTrip(p, d, v, rnd() < 0.3 ? null : 5000 + rnd() * 20_000);
      expect(itemsTotal(q.items)).toBe(q.total_xaf);
      const b = createBooking({ passenger_id: `p${n}`, vehicle_type: v, pickup: p, dropoff: d, quote_id: q.quote_id });
      expect(b.fare_estimate_xaf).toBe(q.total_xaf);
    }
  });

  it("rejects tampered, mismatched and expired quotes", () => {
    const q = quoteTrip(A, B, "moto", 2300);
    const parts = q.quote_id.split(":");
    parts[8] = "25";
    const code = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof MockQuoteError ? e.code : "other";
      }
      return "accepted";
    };
    expect(code(() => verifyQuote(parts.join(":"), A, B))).toBe("quote_invalid");
    expect(code(() => verifyQuote("rubbish", A, B))).toBe("quote_invalid");
    expect(code(() => verifyQuote(q.quote_id, A, { ...B, lat: 4.61 }))).toBe("quote_mismatch");
    expect(code(() => verifyQuote(q.quote_id, A, B, "taxi"))).toBe("quote_mismatch");
    const old = quoteTrip(A, B, "moto", 2300, new Date(Date.now() - 11 * 60_000));
    expect(code(() => verifyQuote(old.quote_id, A, B))).toBe("quote_expired");
    expect(verifyQuote(q.quote_id, A, B, "moto").total_xaf).toBe(q.total_xaf);
  });

  it("keeps the old estimate and parcel prices", () => {
    expect(estimateFare(A, B, "moto", 2300).fare_estimate_xaf).toBe(legacy(MOTO, 2300));
    expect(parcelFare("small", 1500)).toBe(650);
    expect(parcelFare("large", 1530)).toBe(2300);
  });
});
