"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import "maplibre-gl/dist/maplibre-gl.css";
import { distanceM } from "@/lib/cities";
import { TILE_ATTRIBUTION, TILE_URL } from "@/lib/map-services";

export type MapMarker = {
  id: string;
  lat: number;
  lng: number;
  color?: string;
  label?: string;
  size?: "sm" | "md";
  /** "vehicle" draws a small vehicle badge instead of a dot. */
  kind?: "dot" | "vehicle";
  vehicle?: string;
};

type LatLng = { lat: number; lng: number };

/** loading → ready, or a problem the user is told about: no WebGL, tiles failing, or tiles too slow. */
export type MapStatus = "loading" | "ready" | "slow" | "failed" | "nogl";

/** After this long without a single map tile, the user is told and pointed to the place list. */
export const MAP_GIVE_UP_MS = 8_000;

/** Cheap phones and some browsers have no WebGL: MapLibre cannot draw at all there. */
function hasWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

interface MapContainerProps {
  center: [number, number];
  zoom: number;
  markers: MapMarker[];
  /** Draggable pickup pin (green). */
  pickup?: LatLng | null;
  /** Destination pin (orange). */
  dropoff?: LatLng | null;
  onPickupDragEnd?: (lat: number, lng: number) => void;
  onDropoffDragEnd?: (lat: number, lng: number) => void;
  /** Tap/click on the map. */
  onMapClick?: (lat: number, lng: number) => void;
  /** Route polyline as [lng, lat] pairs. */
  route?: [number, number][] | null;
  /** Live GPS position of the user. */
  userLocation?: (LatLng & { accuracy?: number; heading?: number | null }) | null;
  /** Keeps the user's position in the centre. */
  follow?: boolean;
  /** The user moved the map by hand. */
  onUserPan?: () => void;
  onMarkerClick?: (id: string) => void;
  /** When this key changes, the view fits all given points. */
  fitKey?: string;
  fitPoints?: LatLng[];
  /** Part of the map hidden by panels, in pixels: points are kept out of it. */
  inset?: Inset;
  onLoad?: () => void;
  /** Told when the map becomes usable or cannot be shown (so the page can adapt its hints). */
  onStatus?: (status: MapStatus) => void;
  className?: string;
}

type Inset = { top?: number; bottom?: number; left?: number; right?: number };

/** Beyond this, sliding would download the map of everything in between: jump instead. */
const MAX_SLIDE_M = 15_000;

const VEHICLE_GLYPH: Record<string, string> = { moto: "🏍️", taxi: "🚕", ride: "🚕", tricycle: "🛺", truck: "🚚", cargo: "🚚", express: "📦", rent: "🔑", logistics: "🚚", travel: "🚌", moving: "📦" };

/** Moves a marker smoothly to its new position (instantly for long jumps or reduced motion). */
function glide(marker: any, to: LatLng, ms = 900) {
  cancelAnimationFrame(marker.__raf ?? 0);
  const from = marker.getLngLat();
  const d = distanceM({ lat: from.lat, lng: from.lng }, to);
  if (d < 1) return;
  if (d > 1500 || document.visibilityState !== "visible" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    marker.setLngLat([to.lng, to.lat]);
    return;
  }
  const t0 = performance.now();
  const frame = (t: number) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = k * (2 - k);
    marker.setLngLat([from.lng + (to.lng - from.lng) * e, from.lat + (to.lat - from.lat) * e]);
    if (k < 1) marker.__raf = requestAnimationFrame(frame);
  };
  marker.__raf = requestAnimationFrame(frame);
}

/** Circle of the GPS precision around the user (hidden when very precise or unknown). */
function accuracyCircle(u: (LatLng & { accuracy?: number }) | null | undefined) {
  const r = u?.accuracy ?? 0;
  if (!u || r < 8 || r > 3000) return { type: "FeatureCollection", features: [] };
  const ring: [number, number][] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    ring.push([u.lng + (r * Math.cos(a)) / (111_320 * Math.cos((u.lat * Math.PI) / 180)), u.lat + (r * Math.sin(a)) / 110_540]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } };
}

function pinEl(color: string, ring: string) {
  const el = document.createElement("div");
  el.style.cssText = `width:30px;height:40px;cursor:grab;filter:drop-shadow(0 3px 4px rgba(0,0,0,.35))`;
  el.innerHTML = `<svg viewBox="0 0 30 40" width="30" height="40"><path d="M15 0C6.7 0 0 6.6 0 14.8 0 26 15 40 15 40s15-14 15-25.2C30 6.6 23.3 0 15 0z" fill="${color}"/><circle cx="15" cy="15" r="6" fill="${ring}"/></svg>`;
  return el;
}

export default function MapContainer({
  center,
  zoom,
  markers,
  pickup,
  dropoff,
  onPickupDragEnd,
  onDropoffDragEnd,
  onMapClick,
  route,
  userLocation,
  follow,
  onUserPan,
  onMarkerClick,
  fitKey,
  fitPoints,
  inset,
  onLoad,
  onStatus,
  className,
}: MapContainerProps) {
  const t = useTranslations("map");
  const [status, setStatus] = useState<MapStatus>("loading");
  const [attempt, setAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const glRef = useRef<any>(null);
  const loadedRef = useRef(false);
  const markerRefs = useRef(new Map<string, { look: string; marker: any }>());
  const pickupRef = useRef<any>(null);
  const dropoffRef = useRef<any>(null);
  const userRef = useRef<any>(null);
  const fitRef = useRef<() => void>(() => undefined);

  const latest = useRef({ markers, pickup, dropoff, route, userLocation, follow, inset, fitPoints, onUserPan, onMarkerClick, onPickupDragEnd, onDropoffDragEnd, onMapClick, onLoad, onStatus });
  latest.current = { markers, pickup, dropoff, route, userLocation, follow, inset, fitPoints, onUserPan, onMarkerClick, onPickupDragEnd, onDropoffDragEnd, onMapClick, onLoad, onStatus };

  /** Centres a point in the visible part of the map; far away, it jumps there at once. */
  const moveTo = useCallback((p: LatLng, duration: number, zoom?: number) => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    const { top = 0, bottom = 0, left = 0, right = 0 } = latest.current.inset ?? {};
    map.easeTo({
      center: [p.lng, p.lat],
      ...(zoom ? { zoom } : {}),
      offset: [(left - right) / 2, (top - bottom) / 2],
      duration: distanceM({ lat: c.lat, lng: c.lng }, p) > MAX_SLIDE_M ? 0 : duration,
    });
  }, []);

  // Markers are kept and moved smoothly, never all recreated.
  const drawMarkers = useCallback(() => {
    const map = mapRef.current;
    const gl = glRef.current;
    if (!map || !gl) return;
    const seen = new Set<string>();
    for (const mk of latest.current.markers) {
      seen.add(mk.id);
      const look = [mk.kind, mk.vehicle, mk.color, mk.size, mk.label].join("|");
      const existing = markerRefs.current.get(mk.id);
      if (existing && existing.look === look) {
        glide(existing.marker, mk);
        continue;
      }
      existing?.marker.remove();
      const el = document.createElement("div");
      if (mk.kind === "vehicle") {
        el.style.cssText = `width:34px;height:34px;border-radius:50%;background:#fff;border:2px solid ${mk.color ?? "#087C55"};display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 2px 6px rgba(0,0,0,.3)`;
        el.textContent = VEHICLE_GLYPH[mk.vehicle ?? ""] ?? "🚗";
      } else {
        const s = mk.size === "sm" ? 10 : 16;
        el.style.cssText = `width:${s}px;height:${s}px;border-radius:50%;background:${mk.color ?? "#087C55"};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)`;
      }
      if (mk.label) el.title = mk.label;
      if (latest.current.onMarkerClick) {
        el.style.cursor = "pointer";
        el.addEventListener("click", (e) => {
          e.stopPropagation(); // not a tap on the map
          latest.current.onMarkerClick?.(mk.id);
        });
      }
      markerRefs.current.set(mk.id, { look, marker: new gl.Marker({ element: el }).setLngLat([mk.lng, mk.lat]).addTo(map) });
    }
    for (const [id, entry] of markerRefs.current) {
      if (seen.has(id)) continue;
      entry.marker.remove();
      markerRefs.current.delete(id);
    }
  }, []);

  const drawPins = useCallback(() => {
    const map = mapRef.current;
    const gl = glRef.current;
    if (!map || !gl) return;
    const { pickup: pu, dropoff: dr } = latest.current;
    if (pu) {
      if (!pickupRef.current) {
        pickupRef.current = new gl.Marker({ element: pinEl("#087C55", "#fff"), anchor: "bottom", draggable: true }).setLngLat([pu.lng, pu.lat]).addTo(map);
        pickupRef.current.on("dragend", () => {
          const ll = pickupRef.current.getLngLat();
          latest.current.onPickupDragEnd?.(ll.lat, ll.lng);
        });
      } else pickupRef.current.setLngLat([pu.lng, pu.lat]);
    } else {
      pickupRef.current?.remove();
      pickupRef.current = null;
    }
    if (dr) {
      if (!dropoffRef.current) {
        dropoffRef.current = new gl.Marker({ element: pinEl("#F28C28", "#fff"), anchor: "bottom", draggable: true }).setLngLat([dr.lng, dr.lat]).addTo(map);
        dropoffRef.current.on("dragend", () => {
          const ll = dropoffRef.current.getLngLat();
          latest.current.onDropoffDragEnd?.(ll.lat, ll.lng);
        });
      } else dropoffRef.current.setLngLat([dr.lng, dr.lat]);
    } else {
      dropoffRef.current?.remove();
      dropoffRef.current = null;
    }
  }, []);

  const drawUser = useCallback(() => {
    const map = mapRef.current;
    const gl = glRef.current;
    if (!map || !gl) return;
    const u = latest.current.userLocation;
    if (loadedRef.current) map.getSource("accuracy")?.setData(accuracyCircle(u));
    if (!u) {
      userRef.current?.remove();
      userRef.current = null;
      return;
    }
    if (!userRef.current) {
      const el = document.createElement("div");
      el.style.cssText = "position:relative;width:20px;height:20px";
      el.innerHTML =
        '<div data-heading style="position:absolute;left:50%;top:50%;width:0;height:0;margin:-27px 0 0 -10px;border-left:10px solid transparent;border-right:10px solid transparent;border-bottom:20px solid rgba(37,99,235,.55);transform-origin:10px 27px;display:none"></div>' +
        '<div style="position:absolute;inset:0;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.4)"></div>';
      el.title = "GPS";
      userRef.current = new gl.Marker({ element: el, rotationAlignment: "map" }).setLngLat([u.lng, u.lat]).addTo(map);
    } else glide(userRef.current, u);
    const arrow = userRef.current.getElement().querySelector("[data-heading]") as HTMLElement | null;
    if (arrow) {
      arrow.style.display = u.heading == null ? "none" : "block";
      if (u.heading != null) arrow.style.transform = `rotate(${u.heading}deg)`;
    }
    if (latest.current.follow) moveTo(u, 800);
  }, [moveTo]);

  const drawRoute = useCallback(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const coords = latest.current.route;
    const data = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords && coords.length > 1 ? coords : [] } };
    const src = map.getSource("route");
    if (src) src.setData(data);
    else {
      map.addSource("route", { type: "geojson", data });
      map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#123D32", "line-width": 8, "line-opacity": 0.35 } });
      map.addLayer({ id: "route-line", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#087C55", "line-width": 5 } });
    }
  }, []);

  useEffect(() => {
    let map: any;
    let cancelled = false;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    let tilesLoaded = 0;
    let tileErrors = 0;
    const shown = markerRefs.current;
    const report = (s: MapStatus) => {
      if (cancelled) return;
      setStatus(s);
      latest.current.onStatus?.(s);
    };
    report("loading");
    (async () => {
      if (!hasWebGL()) return report("nogl");
      let gl: any;
      try {
        gl = (await import("maplibre-gl")) as any;
      } catch {
        return report("failed"); // the map code itself could not be downloaded (bad network)
      }
      if (cancelled || !containerRef.current) return;
      glRef.current = gl;
      if (typeof gl.setWorkerUrl === "function") gl.setWorkerUrl("/maplibre-gl-worker.mjs");
      try {
        map = new gl.Map({
          container: containerRef.current,
          center,
          zoom,
          style: { version: 8, sources: {}, layers: [] },
          attributionControl: { compact: true },
        });
      } catch {
        return report("nogl"); // WebGL present but unusable (old GPU driver, context lost)
      }
      mapRef.current = map;
      giveUp = setTimeout(() => {
        if (!tilesLoaded) report(tileErrors ? "failed" : "slow");
      }, MAP_GIVE_UP_MS);
      // A tile arrived: the map works (also clears an earlier "slow" message).
      map.on("data", (e: any) => {
        if (e.sourceId !== "osm" || !e.tile) return;
        tilesLoaded++;
        if (tilesLoaded === 1) {
          clearTimeout(giveUp);
          report("ready");
        }
      });
      // Blocked tile server, wrong key, no network: counted, reported at the deadline.
      map.on("error", (e: any) => {
        if (e?.tile || e?.sourceId === "osm") tileErrors++;
      });
      map.on("load", () => {
        map.addSource("osm", { type: "raster", tiles: [TILE_URL], tileSize: 256, maxzoom: 19, attribution: TILE_ATTRIBUTION });
        map.addLayer({ id: "osm", type: "raster", source: "osm" });
        map.addSource("accuracy", { type: "geojson", data: accuracyCircle(null) });
        map.addLayer({ id: "accuracy", type: "fill", source: "accuracy", paint: { "fill-color": "#2563eb", "fill-opacity": 0.12 } });
        loadedRef.current = true;
        fitRef.current(); // the points may have been known before the map was ready
        drawRoute();
        drawMarkers();
        drawPins();
        drawUser();
        latest.current.onLoad?.();
      });
      // Only real gestures have an originalEvent; our own animations do not.
      map.on("dragstart", (e: any) => e.originalEvent && latest.current.onUserPan?.());
      map.on("click", (e: any) => latest.current.onMapClick?.(e.lngLat.lat, e.lngLat.lng));
    })();
    return () => {
      cancelled = true;
      clearTimeout(giveUp);
      loadedRef.current = false;
      shown.forEach((m) => {
        cancelAnimationFrame(m.marker.__raf ?? 0);
        m.marker.remove();
      });
      shown.clear();
      cancelAnimationFrame(userRef.current?.__raf ?? 0);
      pickupRef.current = dropoffRef.current = userRef.current = null;
      map?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  useEffect(drawMarkers, [markers, drawMarkers]);
  useEffect(drawPins, [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, drawPins]);
  useEffect(drawUser, [userLocation?.lat, userLocation?.lng, userLocation?.accuracy, userLocation?.heading, follow, drawUser]);
  useEffect(drawRoute, [route, drawRoute]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && !fitKey) moveTo({ lng: center[0], lat: center[1] }, 600, zoom);
    // Compared by value: a new array with the same position must not move the map.
  }, [center[0], center[1], zoom, fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const fit = useCallback(() => {
    const map = mapRef.current;
    const gl = glRef.current;
    const { fitPoints } = latest.current;
    const pts = (fitPoints ?? []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!map || !gl || pts.length === 0) return;
    if (pts.length === 1) return moveTo(pts[0], 600, 15);
    const b = new gl.LngLatBounds([pts[0].lng, pts[0].lat], [pts[0].lng, pts[0].lat]);
    pts.forEach((p) => b.extend([p.lng, p.lat]));
    // Room for the pins around the points, never more than the map can give (it would not move at all).
    const w = containerRef.current?.clientWidth ?? 0;
    const h = containerRef.current?.clientHeight ?? 0;
    const i = { top: 0, bottom: 0, left: 0, right: 0, ...latest.current.inset };
    const room = (size: number, used: number, want: number) => Math.max(4, Math.min(want, (size - used - 40) / 2));
    const py = room(h, i.top + i.bottom, 60);
    const px = room(w, i.left + i.right, 50);
    const c = map.getCenter();
    const far = distanceM({ lat: c.lat, lng: c.lng }, pts[0]) > MAX_SLIDE_M;
    map.fitBounds(b, {
      padding: { top: i.top + py, bottom: i.bottom + py / 2, left: i.left + px, right: i.right + px },
      maxZoom: 16,
      duration: far ? 0 : 700,
    });
  }, [moveTo]);
  fitRef.current = fit;

  useEffect(() => {
    if (fitKey) fit();
  }, [fitKey, fit]);

  const problem = status === "nogl" || status === "failed" || status === "slow";
  return (
    <>
      <div ref={containerRef} className={className} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
      {problem && (
        <div role="status" data-testid="map-problem" className="pointer-events-none absolute inset-x-3 top-3 z-10 flex justify-center">
          <div className="pointer-events-auto flex max-w-md items-start gap-3 rounded-card border border-grey bg-white/95 px-4 py-3 text-sm text-charcoal shadow-md">
            <p className="flex-1">{t(status === "nogl" ? "noWebgl" : status === "slow" ? "slow" : "failed")} {t("useList")}</p>
            {status !== "nogl" && (
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="shrink-0 font-semibold text-green hover:underline">
                {t("retry")}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
