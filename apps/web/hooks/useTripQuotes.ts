"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { quoteTrip, type LatLng, type TripQuote } from "@/lib/booking-api";
import { quoteIsFresh } from "@/lib/fares";
import { RIDER_VEHICLES, type RiderVehicle } from "@/lib/domain";
import { getRoute, type Route } from "@/lib/routing";

type Quotes = Partial<Record<RiderVehicle, TripQuote>>;

/**
 * Route and server prices of a trip, for every vehicle. Prices are asked ONCE, after the road
 * distance is known (or after routing failed: the server then prices the straight line), so the
 * price shown never changes on its own. `pricing` is true until they arrive: show a skeleton.
 */
export function useTripQuotes(pickup: LatLng | null, dropoff: LatLng | null, enabled = true) {
  const [route, setRoute] = useState<Route | null>(null);
  const [quotes, setQuotes] = useState<Quotes>({});
  const [pricing, setPricing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const quotesRef = useRef<Quotes>({});
  const trip = useRef<{ pickup: LatLng; dropoff: LatLng; distance?: number } | null>(null);

  const keep = useCallback((next: Quotes) => {
    quotesRef.current = next;
    setQuotes(next);
  }, []);

  const [pLat, pLng, dLat, dLng] = [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng];
  useEffect(() => {
    keep({});
    trip.current = null;
    if (!enabled || pLat == null || pLng == null || dLat == null || dLng == null) {
      setRoute(null);
      setPricing(false);
      return;
    }
    const p = { lat: pLat, lng: pLng };
    const d = { lat: dLat, lng: dLng };
    const ctrl = new AbortController();
    setPricing(true);
    getRoute(p, d, ctrl.signal).then(async (r) => {
      if (ctrl.signal.aborted) return;
      setRoute(r);
      // Straight-line fallback: no distance is sent, the server prices the straight line.
      const distance = r.road ? r.distance_m : undefined;
      trip.current = { pickup: p, dropoff: d, distance };
      const list = await Promise.all(RIDER_VEHICLES.map((v) => quoteTrip(p, d, v, distance).then((q) => [v, q] as const).catch(() => null)));
      if (ctrl.signal.aborted) return;
      const next: Quotes = {};
      list.forEach((x) => x && (next[x[0]] = x[1]));
      keep(next);
      setPricing(false);
    });
    return () => ctrl.abort();
  }, [pLat, pLng, dLat, dLng, enabled, attempt, keep]);

  /** A new quote for one vehicle, same trip and distance. */
  const refresh = useCallback(
    async (v: RiderVehicle): Promise<TripQuote | null> => {
      const t = trip.current;
      if (!t) return null;
      const q = await quoteTrip(t.pickup, t.dropoff, v, t.distance).catch(() => null);
      if (q && trip.current === t) keep({ ...quotesRef.current, [v]: q });
      return q;
    },
    [keep],
  );

  /**
   * The quote to book with. If the one on screen has expired, a new one is fetched;
   * `changed` tells the screen to show the new price and let the customer confirm again.
   */
  const bookable = useCallback(
    async (v: RiderVehicle): Promise<{ quote: TripQuote | null; changed: boolean }> => {
      const shown = quotesRef.current[v];
      if (shown && quoteIsFresh(shown)) return { quote: shown, changed: false };
      const fresh = await refresh(v);
      return { quote: fresh, changed: !!fresh && (!shown || fresh.total_xaf !== shown.total_xaf || fresh.night !== shown.night) };
    },
    [refresh],
  );

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const failed = !pricing && !!trip.current && Object.keys(quotes).length === 0;

  return { route, quotes, pricing, failed, refresh, bookable, retry };
}
