import { NextRequest, NextResponse } from "next/server";

// Receives Content-Security-Policy violation reports (lib/csp.ts) and writes one short line to the
// server log: the directive and what was blocked, and the page path only when the page is ours
// (never query strings; for other origins, such as the admin console, only the origin).
// Anyone can post here, so the body is capped and nothing is stored.

const MAX_BYTES = 8_000;
const SITE = new Set(["gobert.online", "www.gobert.online", "localhost", "127.0.0.1"]);

const clip = (v: unknown) => String(v ?? "").slice(0, 200);
function where(uri: unknown): string {
  try {
    const u = new URL(String(uri));
    return SITE.has(u.hostname) ? u.pathname.slice(0, 120) : u.origin;
  } catch {
    return clip(uri).split("?")[0];
  }
}
function blocked(uri: unknown): string {
  const s = clip(uri);
  try {
    const u = new URL(s);
    return u.origin + u.pathname.slice(0, 80);
  } catch {
    return s; // "inline", "eval", "self"…
  }
}

export async function POST(req: NextRequest) {
  const text = (await req.text()).slice(0, MAX_BYTES);
  try {
    const body = JSON.parse(text);
    const reports = Array.isArray(body) ? body.map((r) => r?.body ?? r) : [body?.["csp-report"] ?? body];
    for (const r of reports.slice(0, 5)) {
      const directive = clip(r?.["effective-directive"] ?? r?.effectiveDirective ?? r?.["violated-directive"]);
      const uri = r?.["blocked-uri"] ?? r?.blockedURL;
      const page = r?.["document-uri"] ?? r?.documentURL;
      console.warn(`csp-violation directive=${directive} blocked=${blocked(uri)} page=${where(page)}`);
    }
  } catch {
    // Not JSON: ignore.
  }
  return new NextResponse(null, { status: 204 });
}
