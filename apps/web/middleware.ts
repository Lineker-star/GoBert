import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import { buildCsp, cspHeaderName, newNonce } from "@/lib/csp";

const intl = createMiddleware({
  locales: ["fr", "en"],
  defaultLocale: "fr",
});

// The demo backend has no authentication. It only exists when mocks are explicitly
// enabled — in production every /api/mock request gets a 404.
const MOCKS_ENABLED = process.env.NEXT_PUBLIC_USE_MOCKS === "true";

export default function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/api/mock")) {
    if (!MOCKS_ENABLED) return new NextResponse("Not found", { status: 404 });
    const origin = req.headers.get("origin") ?? "";
    // Only the local admin console may call the demo API cross-origin.
    const allowed = /^http:\/\/localhost:\d+$/.test(origin) ? origin : "";
    const cors: Record<string, string> = {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      Vary: "Origin",
    };
    if (req.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: cors });
    const res = NextResponse.next();
    for (const [k, v] of Object.entries(cors)) if (v) res.headers.set(k, v);
    return res;
  }
  // Other API routes (CSP reports) are not pages: no locale, no page policy.
  if (pathname.startsWith("/api/")) return NextResponse.next();

  // Pages: a fresh nonce per request. Next.js reads it from the request's policy header and puts
  // it on its own scripts; the browser gets the same policy on the response.
  const nonce = newNonce();
  const csp = buildCsp(nonce);
  const name = cspHeaderName();
  req.headers.set(name, csp);
  req.headers.set("x-nonce", nonce);
  const res = intl(req);
  res.headers.set(name, csp);
  return res;
}

export const config = {
  matcher: ["/((?!_next|_vercel|.*\\..*).*)"],
};
