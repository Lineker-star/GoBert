// Map, address-search and routing services. The defaults are free public OpenStreetMap services
// meant for light use. For thousands of users, point these to a paid or self-hosted service
// (also used by the Content-Security-Policy in next.config.mjs) — see docs/GO_LIVE.md.
const trim = (v: string | undefined, fallback: string) => (v || fallback).replace(/\/$/, "");

export const TILE_URL = process.env.NEXT_PUBLIC_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const TILE_ATTRIBUTION = process.env.NEXT_PUBLIC_TILE_ATTRIBUTION || "© OpenStreetMap";
export const OSRM_URL = trim(process.env.NEXT_PUBLIC_OSRM_URL, "https://router.project-osrm.org");
export const PHOTON_URL = trim(process.env.NEXT_PUBLIC_PHOTON_URL, "https://photon.komoot.io");
export const NOMINATIM_URL = trim(process.env.NEXT_PUBLIC_NOMINATIM_URL, "https://nominatim.openstreetmap.org");
