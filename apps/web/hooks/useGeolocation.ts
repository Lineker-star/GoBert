"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { GeoFilter, type Fix } from "@/lib/geo-filter";

export type GeoStatus = "idle" | "locating" | "watching" | "denied" | "unavailable";
export type GeoState = { position: Fix | null; status: GeoStatus };

const WATCHDOG_MS = 35_000;
const RETRY_MS = 4_000;
/** "Finding your location…" never spins longer than this: the page then offers typing or a place list. */
export const LOCATING_GIVE_UP_MS = 8_000;

/** Status once the give-up delay has passed: still nothing → unavailable (the search goes on quietly). */
export function afterGiveUp(s: GeoState): GeoState {
  return s.status === "locating" && !s.position ? { ...s, status: "unavailable" } : s;
}

/**
 * Live, filtered GPS position.
 *  - a quick approximate position first, then continuous high precision
 *  - only a refused permission stops it: lost signal and timeouts are retried on their own
 *  - pauses in the background to save battery (unless `background`) and resumes when the
 *    app is visible again, or as soon as the permission is granted
 */
export function useGeolocation(active = false, { background = false }: { background?: boolean } = {}) {
  const [state, setState] = useState<GeoState>({ position: null, status: "idle" });
  const filter = useRef(new GeoFilter());
  const watchId = useRef<number | null>(null);
  const wanted = useRef(false);
  const lastFixAt = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const giveUp = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backgroundRef = useRef(background);
  backgroundRef.current = background;

  const clear = useCallback(() => {
    if (retry.current) clearTimeout(retry.current);
    retry.current = null;
    if (watchId.current != null && typeof navigator !== "undefined") navigator.geolocation?.clearWatch(watchId.current);
    watchId.current = null;
  }, []);

  const onFix = useCallback((p: GeolocationPosition) => {
    if (!wanted.current) return;
    lastFixAt.current = Date.now();
    const c = p.coords;
    const fix = filter.current.push({
      lat: c.latitude,
      lng: c.longitude,
      accuracy: c.accuracy,
      heading: c.heading != null && Number.isFinite(c.heading) ? c.heading : null,
      speed: c.speed != null && Number.isFinite(c.speed) ? c.speed : null,
      at: p.timestamp || Date.now(),
    });
    setState((s) => (fix ? { position: fix, status: "watching" } : s.position ? { ...s, status: "watching" } : s));
  }, []);

  const open = useCallback(() => {
    if (!wanted.current || watchId.current != null) return;
    const geo = navigator.geolocation;
    const fail = (err: GeolocationPositionError) => {
      if (!wanted.current) return;
      if (err.code === err.PERMISSION_DENIED) {
        clear();
        setState((s) => ({ ...s, status: "denied" }));
        return;
      }
      // No signal or too slow: keep the last position and try again shortly.
      setState((s) => (s.position ? s : { ...s, status: "unavailable" }));
      clear();
      retry.current = setTimeout(() => open(), RETRY_MS);
    };
    lastFixAt.current = Date.now();
    geo.getCurrentPosition(onFix, (err) => {
      // A refused permission is handled by the watch below; a fast "no signal" is shown at once.
      if (wanted.current && err.code !== err.PERMISSION_DENIED) setState((s) => (s.position ? s : { ...s, status: "unavailable" }));
    }, { enableHighAccuracy: false, maximumAge: 15_000, timeout: LOCATING_GIVE_UP_MS });
    watchId.current = geo.watchPosition(onFix, fail, { enableHighAccuracy: true, maximumAge: 0, timeout: 25_000 });
  }, [clear, onFix]);

  const start = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setState((s) => ({ ...s, status: "unavailable" }));
      return;
    }
    wanted.current = true;
    setState((s) => (s.status === "watching" && s.position ? s : { ...s, status: s.position ? "watching" : "locating" }));
    if (giveUp.current) clearTimeout(giveUp.current);
    giveUp.current = setTimeout(() => setState(afterGiveUp), LOCATING_GIVE_UP_MS);
    open();
  }, [open]);

  const stop = useCallback(() => {
    wanted.current = false;
    if (giveUp.current) clearTimeout(giveUp.current);
    giveUp.current = null;
    clear();
  }, [clear]);

  useEffect(() => {
    if (active) start();
    return stop;
  }, [active, start, stop]);

  useEffect(() => {
    const onVisibility = () => {
      if (!wanted.current) return;
      if (document.visibilityState === "visible") {
        clear(); // phones often leave a frozen watch behind after sleeping
        open();
      } else if (!backgroundRef.current) clear();
    };
    const watchdog = setInterval(() => {
      if (wanted.current && watchId.current != null && document.visibilityState === "visible" && Date.now() - lastFixAt.current > WATCHDOG_MS) {
        clear();
        open();
      }
    }, 10_000);
    document.addEventListener("visibilitychange", onVisibility);

    let permission: PermissionStatus | null = null;
    let gone = false;
    const onPermission = () => {
      if (permission?.state === "granted" && wanted.current) {
        setState((s) => ({ ...s, status: s.position ? "watching" : "locating" }));
        clear();
        open();
      }
    };
    navigator.permissions
      ?.query({ name: "geolocation" })
      .then((p) => {
        if (gone) return;
        permission = p;
        p.addEventListener("change", onPermission);
      })
      .catch(() => undefined);

    return () => {
      gone = true;
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", onVisibility);
      permission?.removeEventListener("change", onPermission);
    };
  }, [clear, open]);

  return { ...state, start, stop };
}

/** True when the user has already allowed location, so using it shows no prompt. */
export async function locationAllowed(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return false;
  }
}

/** Keeps the screen on (riders online or on a trip), where the phone supports it. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const request = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          if (done) void l.release();
          else lock = l;
        })
        .catch(() => undefined);
    };
    request();
    document.addEventListener("visibilitychange", request);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", request);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}
