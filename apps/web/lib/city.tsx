"use client";
// The town the user is looking at. Order: the one they picked (this visit), the one found by
// GPS, the main town of their account, then the default town.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { listCities } from "./api";
import { useAuth } from "./auth";
import { BUILT_IN_CITIES, DEFAULT_CITY, findCity, nearestCity, type City, type LatLng } from "./cities";
import { locationAllowed } from "@/hooks/useGeolocation";

type CitySource = "chosen" | "gps" | "profile" | "default";

type CityContextValue = {
  cities: City[];
  city: City;
  source: CitySource;
  /** Town found by GPS, even when another one was picked. */
  detected: City | null;
  /** Last known position of this phone. */
  position: LatLng | null;
  /** Pick a town, or null to follow the GPS again. */
  chooseCity: (name: string | null) => void;
  /** Screens that use GPS share their position here. */
  reportPosition: (p: LatLng) => void;
};

const CACHE_KEY = "gobert:cities";
const CHOICE_KEY = "gobert:city";

const CityContext = createContext<CityContextValue | null>(null);

const isCity = (c: unknown): c is City => {
  const x = c as City;
  return !!x && typeof x.name === "string" && Number.isFinite(x.lat) && Number.isFinite(x.lng) && Number.isFinite(x.radius_km);
};

export function CityProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuth();
  const [cities, setCities] = useState<City[]>(BUILT_IN_CITIES);
  const [chosen, setChosen] = useState<string | null>(null);
  const [position, setPosition] = useState<LatLng | null>(null);

  useEffect(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]");
      if (Array.isArray(cached) && cached.length && cached.every(isCity)) setCities(cached);
      // Kept for this visit only: a traveller is found by GPS again next time.
      setChosen(sessionStorage.getItem(CHOICE_KEY));
    } catch {
      // storage unavailable
    }
    let cancelled = false;
    listCities()
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        const ok = list.filter(isCity);
        if (!ok.length) return;
        setCities(ok);
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify(ok));
        } catch {
          // storage full
        }
      })
      .catch(() => undefined); // offline: keep the stored or built-in list
    // Already allowed: find the town quietly, on any screen. (Only the booking screen asks.)
    void locationAllowed().then((ok) => {
      if (!ok || cancelled) return;
      navigator.geolocation.getCurrentPosition(
        (p) => !cancelled && setPosition((prev) => prev ?? { lat: p.coords.latitude, lng: p.coords.longitude }),
        () => undefined,
        { enableHighAccuracy: false, maximumAge: 5 * 60_000, timeout: 10_000 },
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const reportPosition = useCallback((p: LatLng) => {
    // Rounded to about 100 m, so the rest of the app does not redraw at every GPS reading.
    const lat = Math.round(p.lat * 1000) / 1000;
    const lng = Math.round(p.lng * 1000) / 1000;
    setPosition((prev) => (prev && prev.lat === lat && prev.lng === lng ? prev : { lat, lng }));
  }, []);

  const chooseCity = useCallback((name: string | null) => {
    setChosen(name);
    try {
      if (name) sessionStorage.setItem(CHOICE_KEY, name);
      else sessionStorage.removeItem(CHOICE_KEY);
    } catch {
      // storage unavailable
    }
  }, []);

  const value = useMemo<CityContextValue>(() => {
    const detected = position ? nearestCity(position, cities) : null;
    const picked = findCity(chosen, cities);
    const home = findCity(profile?.city, cities);
    const city = picked ?? detected ?? home ?? findCity(DEFAULT_CITY, cities) ?? cities[0];
    const source: CitySource = picked ? "chosen" : detected ? "gps" : home ? "profile" : "default";
    return { cities, city, source, detected, position, chooseCity, reportPosition };
  }, [cities, chosen, position, profile?.city, chooseCity, reportPosition]);

  return <CityContext.Provider value={value}>{children}</CityContext.Provider>;
}

export function useCity(): CityContextValue {
  const ctx = useContext(CityContext);
  if (!ctx) throw new Error("useCity must be used inside CityProvider");
  return ctx;
}
