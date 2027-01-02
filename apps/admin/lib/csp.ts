// Content-Security-Policy for the admin console, with a fresh nonce on every page request
// (Phase 3; same approach as the web app's lib/csp.ts). Scripts run only with the nonce or when
// loaded by a script that has it ('strict-dynamic': Next.js chunks, Cloudflare Turnstile).
// CSP_MODE=enforce blocks; otherwise report-only (Phase 3 rollout default). Reports go to the public site's
// endpoint, which logs only the origin of admin pages, never their (secret) path.

const host = (url: string | undefined) => {
  try {
    return new URL(url ?? "").host;
  } catch {
    return "";
  }
};

export function cspHeaderName() {
  // Report-only until production reports are clean (Phase 3 rollout); the Test Lab always enforces.
  return process.env.CSP_MODE === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";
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
  const sbWs = supabaseHost ? `${localDb ? "ws" : "wss"}://${supabaseHost}` : "";
  const reportUri = process.env.CSP_REPORT_URI || "https://gobert.online/api/csp-report";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com${dev ? " 'unsafe-eval'" : ""}`,
    // blob: = the watermarked identity document, made in this page from the admin-document answer
    "frame-src https://challenges.cloudflare.com blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${sbHttp ? ` ${sbHttp}` : ""}`,
    "font-src 'self' data:",
    `connect-src 'self' https://challenges.cloudflare.com${sbHttp ? ` ${sbHttp} ${sbWs}` : ""}${dev ? " http://localhost:* ws:" : ""}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    `report-uri ${reportUri}`,
  ].join("; ");
}
