"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getNearbyRiders } from "@/lib/api";
import type { NearbyRider } from "@/lib/mock-store";

const SERVICE_COLOR: Record<string, string> = {
  moto: "#087C55",
  ride: "#123D32",
  express: "#F28C28",
  cargo: "#7c3aed",
  rent: "#6b7280",
  logistics: "#0e7490",
  travel: "#be185d",
  moving: "#a16207",
};

const REFRESH_MS = 12_000;

/** Riders online around a point, refreshed while the screen is visible. */
export function useNearbyRiders(center: { lat: number; lng: number }, radiusM = 15_000) {
  const [riders, setRiders] = useState<NearbyRider[]>([]);
  // About 1 km steps: small GPS movements do not trigger new requests.
  const lat = Math.round(center.lat * 100) / 100;
  const lng = Math.round(center.lng * 100) / 100;

  const load = useCallback(async () => {
    try {
      return await getNearbyRiders({ lat, lng }, radiusM);
    } catch {
      return null; // offline: keep the last list
    }
  }, [lat, lng, radiusM]);

  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (document.visibilityState !== "visible") return;
      void load().then((r) => !cancelled && r && setRiders(r));
    };
    setRiders([]);
    run();
    const id = setInterval(run, REFRESH_MS);
    document.addEventListener("visibilitychange", run);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", run);
    };
  }, [load]);

  const markers = useMemo(
    () =>
      riders.map((r) => ({
        id: r.id,
        lat: r.lat,
        lng: r.lng,
        color: SERVICE_COLOR[r.service] ?? "#6b7280",
        label: r.name,
        size: "md" as const,
        service: r.service,
        kind: "vehicle" as const,
        vehicle: r.vehicle ?? r.service,
      })),
    [riders],
  );

  return { riders, markers };
}
