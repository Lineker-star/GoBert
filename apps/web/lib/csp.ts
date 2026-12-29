// Content-Security-Policy with a fresh nonce on every page request (Phase 3).
// Scripts run only if they carry the nonce, or were loaded by a script that does ('strict-dynamic':
// Next.js chunks, MapLibre's worker, Cloudflare Turnstile). No 'unsafe-inline' for scripts in
// browsers that understand nonces; older browsers fall back to the host list.
// Mode: CSP_MODE=enforce blocks; otherwise Content-Security-Policy-Report-Only (nothing is blocked, the
// browser only reports). Default: report-only during the Phase 3 rollout.

const host = (url: string | undefined) => {
  try {
    return new URL(url ?? "").host;
  } catch {
    return "";
  }
};
const origin = (url: string | undefined) => {
  try {
    return new URL(String(url ?? "").replace(/[{}]/g, "")).origin;
  } catch {
    return "";
  }
};

export const CSP_REPORT_PATH = "/api/csp-report";

export function cspMode(): "enforce" | "report-only" {
  // Report-only until production reports are clean (Phase 3 rollout); the Test Lab always enforces.
  return process.env.CSP_MODE === "enforce" ? "enforce" : "report-only";
}

export function cspHeaderName() {
  return cspMode() === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(nonce: string, dev = process.env.NODE_ENV !== "production"): string {
  const supabaseHost = host(process.env.NEXT_PUBLIC_SUPABASE_URL);
  // Plain http only for a database on this machine (the Test Lab); anything else stays https.
  const localDb = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(supabaseHost);
  const sbHttp = supabaseHost ? `${localDb ? "http" : "https"}://${supabaseHost}` : "";
  const sb = supabaseHost ? `${sbHttp} ${localDb ? "ws" : "wss"}://${supabaseHost}` : "";
  // Optional replacements for the public map services (see lib/map-services.ts).
  const mapOrigins = [process.env.NEXT_PUBLIC_TILE_URL, process.env.NEXT_PUBLIC_OSRM_URL, process.env.NEXT_PUBLIC_PHOTON_URL, process.env.NEXT_PUBLIC_NOMINATIM_URL]
    .map(origin)
    .filter(Boolean)
    .join(" ");

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com${dev ? " 'unsafe-eval'" : ""}`,
    "frame-src https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://i.pravatar.cc ${mapOrigins} ${sbHttp}`,
    "font-src 'self' data:",
    `connect-src 'self' ${sb} ${mapOrigins} https://router.project-osrm.org https://nominatim.openstreetmap.org https://photon.komoot.io https://tile.openstreetmap.org https://challenges.cloudflare.com${dev ? " ws: http://localhost:*" : ""}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
  ]
    .map((d) => d.replace(/\s+/g, " ").trim())
    .join("; ");
}
